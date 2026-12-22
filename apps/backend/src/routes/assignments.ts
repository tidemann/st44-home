import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { authenticateUser } from '../middleware/auth.js';
import { validateHouseholdMembership } from '../middleware/household-membership.js';
import { pool } from '../database.js';
import { generateAssignments } from '../services/assignment-generator.js';
import { pushService } from '../services/push.service.js';
import { dateDoneTurnToday, openTurn, passTurn } from '../services/turns.js';
import { mayTakeTurn, takeRotation } from '../services/anyone-can-take.js';
import {
  UNDO_COMPLETE_SECONDS,
  SetSubtaskStateRequestSchema,
  summarizeSubtasks,
} from '@st44/types';
import { loadAssignmentSubtasks, withAssignmentSubtasks } from '../services/subtasks.js';
import { WINDOW_DUE_DATE_SQL } from '../services/recurrence.js';
import { loadTakeCounters, type TakeCounters } from './take-counters.js';
import { withTransaction, validateBody, validateParams, validateQuery } from '../utils/index.js';
import {
  getChildTasksSchema,
  getHouseholdAssignmentsSchema,
  completeAssignmentSchema,
  postCompleteAssignmentSchema,
  uncompleteAssignmentSchema,
  reassignTaskSchema,
  generateAssignmentsSchema,
  generateHouseholdAssignmentsSchema,
  createManualAssignmentSchema,
} from '../schemas/assignments.js';
import {
  uuidSchema,
  dateSchema,
  generateAssignmentsBodySchema,
  viewAssignmentsQuerySchema,
  createManualAssignmentBodySchema,
  reassignAssignmentBodySchema,
  householdIdParamSchema,
} from '../schemas/validation.js';

/**
 * Custom error for transaction validation failures
 * Used to trigger rollback and return specific HTTP responses
 */
class TransactionValidationError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'TransactionValidationError';
  }
}

interface AlreadyDoneBody {
  error: string;
  code: 'ALREADY_DONE';
  doneByChildId: string;
  doneByName: string;
}

/** «Alle kan ta den» (ST-3957): the turn was taken by someone else first («Allerede gjort av Emma») */
class AlreadyDoneError extends Error {
  constructor(public body: AlreadyDoneBody) {
    super(body.error);
    this.name = 'AlreadyDoneError';
  }
}

/** Who did a completed assignment, when it was not the user asking; null when it was them */
async function alreadyDoneBy(
  assignmentId: string,
  userId: string | undefined,
  db: Pool | PoolClient = pool,
): Promise<AlreadyDoneBody | null> {
  const result = await db.query(
    `SELECT tc.child_id, c.name, c.user_id
     FROM task_completions tc
     JOIN children c ON c.id = tc.child_id
     WHERE tc.task_assignment_id = $1
       -- only someone in the household may learn who did it
       AND EXISTS (SELECT 1 FROM household_members hm
                   WHERE hm.household_id = c.household_id AND hm.user_id = $2)
     ORDER BY tc.completed_at DESC
     LIMIT 1`,
    [assignmentId, userId ?? null],
  );
  const doer = result.rows[0];
  if (!doer || doer.user_id === userId) return null;
  return {
    error: `Already done by ${doer.name}`,
    code: 'ALREADY_DONE',
    doneByChildId: doer.child_id,
    doneByName: doer.name,
  };
}

// Schema for assignment ID param
const assignmentIdParamSchema = z.object({
  assignmentId: uuidSchema,
});

// Schema for child ID param
const childIdParamSchema = z.object({
  childId: uuidSchema,
});

// Schema for child tasks query
const childTasksQuerySchema = z.object({
  date: dateSchema.optional(),
  status: z.enum(['pending', 'completed', 'overdue']).optional(),
});

// Schema for household assignments query
const householdAssignmentsQuerySchema = z.object({
  date: dateSchema.optional(),
  days: z.coerce.number().int().positive().max(30).optional(),
  childId: uuidSchema.optional(),
  status: z.enum(['pending', 'completed', 'overdue']).optional(),
});

// Schema for generate household assignments body
const generateHouseholdAssignmentsBodySchema = z.object({
  date: dateSchema.optional(),
  taskId: uuidSchema.optional(),
});

// Type interfaces (validation is done via Zod schemas)
interface GenerateAssignmentsBody {
  householdId: string;
  startDate: string;
  days: number;
}

interface Assignment {
  id: string;
  task_id: string;
  task_name: string;
  child_id: string | null;
  child_name: string | null;
  date: string;
  status: string;
  created_at: string;
}

const subtaskParamSchema = z.object({
  assignmentId: uuidSchema,
  subtaskId: uuidSchema,
});

const uuidSchemaJson = { type: 'string', format: 'uuid' } as const;

interface SubtaskChoreRow {
  id: string;
  status: string;
  submitted_at: Date | null;
  role: string | null;
  child_user_id: string | null;
  subtask_count: number;
}

/**
 * The open chore with sub-tasks that this user may work on (ST-2074): the child it belongs to,
 * or a parent of its household. Open = not done and, unless allowSubmitted, not yet sent to a
 * parent. Returns the row, or the HTTP error to send.
 */
async function loadOpenSubtaskChore(
  assignmentId: string,
  userId: string | undefined,
  { allowSubmitted = false }: { allowSubmitted?: boolean } = {},
): Promise<{ assignment: SubtaskChoreRow } | { code: number; error: string }> {
  const result = await pool.query<SubtaskChoreRow>(
    `SELECT ta.id, ta.status, ta.submitted_at, hm.role, c.user_id AS child_user_id,
            (SELECT COUNT(*)::int FROM task_subtasks s WHERE s.task_id = ta.task_id) AS subtask_count
     FROM task_assignments ta
     LEFT JOIN household_members hm ON hm.household_id = ta.household_id AND hm.user_id = $2
     LEFT JOIN children c ON c.id = ta.child_id
     WHERE ta.id = $1`,
    [assignmentId, userId ?? null],
  );
  const row = result.rows[0];
  if (!row) return { code: 404, error: 'Assignment not found' };
  if (!row.role) return { code: 403, error: 'You are not a member of this household' };
  if (row.role === 'child' && row.child_user_id !== userId) {
    return { code: 403, error: 'You can only work on chores assigned to you' };
  }
  if (row.subtask_count === 0) return { code: 400, error: 'This chore has no sub-tasks' };
  if (row.status !== 'pending') return { code: 400, error: 'This chore is already done' };
  if (row.submitted_at && !allowSubmitted) {
    return { code: 400, error: 'This chore is waiting for a parent' };
  }
  return { assignment: row };
}

/**
 * Tells the household's parents a chore is done (web push, ST-623). Runs after
 * the response is decided and never fails the request.
 */
function notifyParentsDone(
  fastify: FastifyInstance,
  assignmentId: string,
  completedByUserId: string | undefined,
): void {
  pushService
    .notifyAssignmentDone(assignmentId, completedByUserId)
    .catch((err) => fastify.log.error({ err, assignmentId }, 'Done notification failed'));
}

/** Tells the child who has the «Etter tur» chore now that it is their turn (ST-3396); never fails the request */
function notifyNextTurn(fastify: FastifyInstance, assignmentId: string): void {
  pushService
    .notifyNextTurn(assignmentId)
    .catch((err) => fastify.log.error({ err, assignmentId }, 'Next turn notification failed'));
}

interface SkipRow {
  household_id: string;
  task_id: string;
  child_id: string | null;
  date: string;
  status: string;
  rule_type: string;
}

/**
 * The assignment locked for «Fjern» / «Hent tilbake» (ST-4043), when the user is a parent in
 * its household; otherwise throws the HTTP error.
 */
async function loadForSkip(
  client: PoolClient,
  assignmentId: string,
  userId: string | undefined,
): Promise<SkipRow> {
  const result = await client.query<SkipRow & { role: string | null }>(
    `SELECT ta.household_id, ta.task_id, ta.child_id, ta.date::text AS date, ta.status,
            t.rule_type, hm.role
     FROM task_assignments ta
     JOIN tasks t ON t.id = ta.task_id
     LEFT JOIN household_members hm ON hm.household_id = ta.household_id AND hm.user_id = $2
     WHERE ta.id = $1
     FOR UPDATE OF ta`,
    [assignmentId, userId ?? null],
  );
  const row = result.rows[0];
  if (!row) throw new TransactionValidationError(404, 'Assignment not found');
  if (row.role !== 'admin' && row.role !== 'parent') {
    throw new TransactionValidationError(403, 'Only parents can remove or bring back a chore');
  }
  return row;
}

function sendSkipError(
  fastify: FastifyInstance,
  reply: FastifyReply,
  error: unknown,
  message: string,
) {
  if (error instanceof z.ZodError) {
    return reply.code(400).send({ error: 'Validation failed' });
  }
  if (error instanceof TransactionValidationError) {
    return reply.code(error.statusCode).send({ error: error.message });
  }
  fastify.log.error(error, message);
  return reply.code(500).send({ error: message });
}

export default async function assignmentRoutes(fastify: FastifyInstance) {
  /**
   * POST /api/admin/tasks/generate-assignments
   * Manually trigger assignment generation for a household
   */
  fastify.post<{ Body: GenerateAssignmentsBody }>(
    '/api/admin/tasks/generate-assignments',
    {
      schema: generateAssignmentsSchema,
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        // Validate body with Zod schema
        const { householdId, startDate, days } = validateBody(
          generateAssignmentsBodySchema,
          request,
        );

        // Authorization: Check household membership
        const membershipResult = await pool.query(
          'SELECT role FROM household_members WHERE household_id = $1 AND user_id = $2',
          [householdId, request.user?.userId],
        );

        if (membershipResult.rows.length === 0) {
          return reply.code(403).send({
            error: 'You are not a member of this household',
          });
        }

        const role = membershipResult.rows[0].role;

        // Must be admin or parent role
        if (role !== 'admin' && role !== 'parent') {
          return reply.code(403).send({
            error: 'Admin or parent role required for this action',
          });
        }

        // Call assignment generator service
        const startDateObj = new Date(startDate);
        const result = await generateAssignments(householdId, startDateObj, days);

        return reply.code(200).send({
          success: true,
          result: {
            created: result.created,
            skipped: result.skipped,
            errors: result.errors,
          },
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        fastify.log.error(error, 'Failed to generate assignments');
        return reply.code(500).send({
          error: 'Failed to generate assignments',
        });
      }
    },
  );

  /**
   * POST /api/households/:householdId/assignments/generate
   * Generate assignments for a household for a specific date (defaults to today)
   */
  fastify.post<{
    Params: { householdId: string };
    Body: { date?: string; taskId?: string };
  }>(
    '/api/households/:householdId/assignments/generate',
    {
      schema: generateHouseholdAssignmentsSchema,
      preHandler: [authenticateUser, validateHouseholdMembership],
    },
    async (request, reply) => {
      try {
        // Validate params with Zod schema
        const { householdId } = validateParams(householdIdParamSchema, request);

        // Validate body with Zod schema (optional fields)
        const { date, taskId } = validateBody(generateHouseholdAssignmentsBodySchema, request);

        // Default date to today if not provided
        const targetDate = date || new Date().toISOString().split('T')[0];

        // Authorization already handled by validateHouseholdMembership middleware
        // Additional check: Must be admin or parent role
        const membershipResult = await pool.query(
          'SELECT role FROM household_members WHERE household_id = $1 AND user_id = $2',
          [householdId, request.user?.userId],
        );

        if (membershipResult.rows.length === 0) {
          return reply.code(403).send({
            error: 'You are not a member of this household',
          });
        }

        const role = membershipResult.rows[0].role;

        // Must be admin or parent role
        if (role !== 'admin' && role !== 'parent') {
          return reply.code(403).send({
            error: 'Admin or parent role required for this action',
          });
        }

        // Call assignment generator service
        const startDateObj = new Date(targetDate);
        const result = await generateAssignments(householdId, startDateObj, 1);

        // Fetch generated assignments to return in response
        const assignmentsResult = await pool.query<{
          id: string;
          task_id: string;
          child_id: string | null;
          date: string;
          status: string;
        }>(
          `SELECT id, task_id, child_id, date::text as date, status
           FROM task_assignments
           WHERE household_id = $1 AND date = $2
           ${taskId ? 'AND task_id = $3' : ''}
           ORDER BY created_at DESC`,
          taskId ? [householdId, targetDate, taskId] : [householdId, targetDate],
        );

        // Transform to camelCase for response
        const assignments = assignmentsResult.rows.map((row) => ({
          id: row.id,
          taskId: row.task_id,
          childId: row.child_id,
          date: row.date,
          status: row.status,
        }));

        return reply.code(200).send({
          generated: result.created,
          assignments,
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        fastify.log.error(error, 'Failed to generate assignments');
        return reply.code(500).send({
          error: 'Failed to generate assignments',
        });
      }
    },
  );

  /**
   * POST /api/assignments/manual
   * Manually create a task assignment for a specific task, child, and date
   */
  fastify.post<{
    Body: { taskId: string; childId?: string | null; date: string };
  }>(
    '/api/assignments/manual',
    {
      schema: createManualAssignmentSchema,
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        // Validate body with Zod schema
        const { taskId, childId, date } = validateBody(createManualAssignmentBodySchema, request);
        // Fetch task to verify it exists and get household_id
        const taskResult = await pool.query(
          'SELECT id, household_id, name, active FROM tasks WHERE id = $1',
          [taskId],
        );

        if (taskResult.rows.length === 0) {
          return reply.code(404).send({
            error: 'Task not found',
          });
        }

        const task = taskResult.rows[0];

        // Check if task is active
        if (!task.active) {
          return reply.code(400).send({
            error: 'Cannot assign inactive task',
          });
        }

        // Authorization: Check if user is member of task's household with parent/admin role
        const membershipResult = await pool.query(
          'SELECT role FROM household_members WHERE household_id = $1 AND user_id = $2',
          [task.household_id, request.user?.userId],
        );

        if (membershipResult.rows.length === 0) {
          return reply.code(403).send({
            error: 'You are not a member of this household',
          });
        }

        const role = membershipResult.rows[0].role;

        // Must be admin or parent role
        if (role !== 'admin' && role !== 'parent') {
          return reply.code(403).send({
            error: 'Admin or parent role required for manual assignment',
          });
        }

        // If childId is provided, verify child exists and belongs to same household
        if (childId) {
          const childResult = await pool.query(
            'SELECT id FROM children WHERE id = $1 AND household_id = $2',
            [childId, task.household_id],
          );

          if (childResult.rows.length === 0) {
            return reply.code(404).send({
              error: 'Child not found in this household',
            });
          }
        }

        // Create the assignment (ON CONFLICT handles idempotency)
        const insertResult = await pool.query<{
          id: string;
          task_id: string;
          child_id: string | null;
          date: string;
          status: string;
          created_at: string;
        }>(
          `INSERT INTO task_assignments (household_id, task_id, child_id, date, status)
           VALUES ($1, $2, $3, $4, 'pending')
           ON CONFLICT (task_id, child_id, date) WHERE child_id IS NOT NULL DO NOTHING
           RETURNING id, task_id, child_id, date::text as date, status, created_at::text as created_at`,
          [task.household_id, taskId, childId || null, date],
        );

        // Handle duplicate (conflict)
        if (insertResult.rows.length === 0) {
          // Check for household-wide conflict if childId is null
          if (!childId) {
            const conflictCheck = await pool.query(
              'SELECT id FROM task_assignments WHERE task_id = $1 AND date = $2 AND child_id IS NULL',
              [taskId, date],
            );

            if (conflictCheck.rows.length > 0) {
              return reply.code(409).send({
                error: 'Assignment already exists for this task and date',
              });
            }
          }

          return reply.code(409).send({
            error: 'Assignment already exists for this task, child, and date',
          });
        }

        const assignment = insertResult.rows[0];

        return reply.code(201).send({
          assignment: {
            id: assignment.id,
            taskId: assignment.task_id,
            childId: assignment.child_id,
            date: assignment.date,
            status: assignment.status,
            createdAt: assignment.created_at,
          },
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        fastify.log.error(error, 'Failed to create manual assignment');
        return reply.code(500).send({
          error: 'Failed to create assignment',
        });
      }
    },
  );

  /**
   * GET /api/children/:childId/tasks
   * Query tasks for a specific child
   */
  fastify.get<{
    Params: { childId: string };
    Querystring: { date?: string; status?: string };
  }>(
    '/api/children/:childId/tasks',
    {
      schema: getChildTasksSchema,
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        // Validate params with Zod schema
        const { childId } = validateParams(childIdParamSchema, request);

        // Validate query with Zod schema
        const queryData = validateQuery(childTasksQuerySchema, request);
        let { date, status } = queryData;

        // Check if child exists and get household_id
        const childResult = await pool.query('SELECT household_id FROM children WHERE id = $1', [
          childId,
        ]);

        if (childResult.rows.length === 0) {
          return reply.code(404).send({
            error: 'Child not found',
          });
        }

        const childHouseholdId = childResult.rows[0].household_id;

        // Authorization: Check if user is member of child's household
        const membershipResult = await pool.query(
          'SELECT role FROM household_members WHERE household_id = $1 AND user_id = $2',
          [childHouseholdId, request.user?.userId],
        );

        if (membershipResult.rows.length === 0) {
          return reply.code(403).send({
            error: "You are not authorized to view this child's tasks",
          });
        }

        // Default date to today if not provided
        if (!date) {
          const today = new Date();
          date = today.toISOString().split('T')[0]; // YYYY-MM-DD
        }

        // Build query with optional status filter
        let query = `
          SELECT
            ta.id,
            ta.task_id,
            t.name as title,
            t.description,
            t.rule_type,
            t.points,
            ta.date::text as date,
            ta.status,
            ta.submitted_at,
            tc.completed_at::text as completed_at
          FROM task_assignments ta
          JOIN tasks t ON ta.task_id = t.id
          LEFT JOIN task_completions tc ON ta.id = tc.task_assignment_id
          WHERE ta.child_id = $1 AND ta.date = $2 AND NOT (t.rule_type = 'next_in_line' AND ta.status = 'pending') AND ta.status <> 'skipped'
        `;

        const queryParams: (string | undefined)[] = [childId, date];

        if (status) {
          query += ' AND ta.status = $3';
          queryParams.push(status);
        }

        query += ' ORDER BY t.name';

        const result = await pool.query(query, queryParams);

        // Transform to expected response format (camelCase to match @st44/types Assignment schema)
        const assignments = result.rows.map((row) => ({
          id: row.id,
          taskId: row.task_id,
          childId: childId, // From request params
          title: row.title,
          description: row.description,
          ruleType: row.rule_type,
          date: row.date,
          status: row.status,
          completedAt: row.completed_at || null,
          points: row.points ?? 0,
          submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
        }));

        return reply.code(200).send({
          assignments: await withAssignmentSubtasks(pool, assignments),
          total: assignments.length,
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        fastify.log.error(error, 'Failed to fetch child tasks');
        return reply.code(500).send({
          error: 'Failed to fetch tasks',
        });
      }
    },
  );

  /**
   * GET /api/households/:householdId/assignments
   * View assignments for a household (updated to support new query params)
   */
  fastify.get<{
    Params: { householdId: string };
    Querystring: { date?: string; days?: string; childId?: string; status?: string };
  }>(
    '/api/households/:householdId/assignments',
    {
      schema: getHouseholdAssignmentsSchema,
      preHandler: [authenticateUser, validateHouseholdMembership],
    },
    async (request, reply) => {
      try {
        // Validate params and query with Zod schemas
        const { householdId } = validateParams(householdIdParamSchema, request);
        const queryData = validateQuery(householdAssignmentsQuerySchema, request);
        let { date, days, childId, status } = queryData;

        // Default date to today
        if (!date) {
          const today = new Date();
          date = today.toISOString().split('T')[0]; // YYYY-MM-DD
        }

        // Default to 7 days if not provided
        const daysNum = days ?? 7;

        // Calculate end date
        const startDate = new Date(date);
        const endDate = new Date(startDate);
        endDate.setDate(endDate.getDate() + daysNum - 1);
        const endDateStr = endDate.toISOString().split('T')[0];

        // Build dynamic query with optional filters
        let query = `
          SELECT
            ta.id,
            ta.task_id,
            t.name as title,
            t.description,
            t.rule_type,
            t.points,
            t.rule_config,
            ta.child_id,
            c.name as child_name,
            cb.name as done_by_name,
            COALESCE(c.is_adult, FALSE) as child_is_adult,
            ta.date::text as date,
            ta.status,
            ta.submitted_at,
            tc.completed_at::text as completed_at,
            ta.created_at::text as created_at,
            ${WINDOW_DUE_DATE_SQL} AS due_date
          FROM task_assignments ta
          JOIN tasks t ON ta.task_id = t.id
          LEFT JOIN children c ON ta.child_id = c.id
          LEFT JOIN children cb ON ta.completed_by = cb.id
          LEFT JOIN task_completions tc ON ta.id = tc.task_assignment_id
          WHERE t.household_id = $1 AND NOT (t.rule_type = 'next_in_line' AND ta.status = 'pending') AND ta.status <> 'skipped'
        `;

        const queryParams: (string | undefined)[] = [householdId];
        let paramIndex = 2;

        // Add date range filter (always present now with default of 7 days)
        query += ` AND ta.date >= $${paramIndex} AND ta.date <= $${paramIndex + 1}`;
        queryParams.push(date, endDateStr);
        paramIndex += 2;

        // Add optional childId filter
        if (childId) {
          query += ` AND ta.child_id = $${paramIndex}`;
          queryParams.push(childId);
          paramIndex += 1;
        }

        // Add optional status filter
        if (status) {
          query += ` AND ta.status = $${paramIndex}`;
          queryParams.push(status);
          paramIndex += 1;
        }

        query += ' ORDER BY ta.date ASC, c.name ASC, t.name ASC';

        const result = await pool.query(query, queryParams);

        // ST-3957: the viewing adult's own counter, only on chores whose rotation they are in
        const adult = await pool.query<{ id: string }>(
          'SELECT id FROM children WHERE user_id = $1 AND household_id = $2 AND is_adult = TRUE',
          [request.user?.userId, householdId],
        );
        const adultId = adult.rows[0]?.id;
        const takeCounters = adultId
          ? await loadTakeCounters(pool, householdId, [
              ...new Set(
                result.rows
                  .filter((row) => takeRotation(row.rule_type, row.rule_config).includes(adultId))
                  .map((row) => row.task_id as string),
              ),
            ])
          : new Map<string, TakeCounters>();

        // Transform to expected response format (camelCase to match @st44/types Assignment schema)
        const assignments = result.rows.map((row) => ({
          id: row.id,
          taskId: row.task_id,
          title: row.title,
          description: row.description,
          ruleType: row.rule_type,
          childId: row.child_id,
          childName: row.child_name,
          // ST-3442: the chore belongs to a parent's adult profile (no points)
          childIsAdult: row.child_is_adult === true,
          date: row.date,
          status: row.status,
          completedAt: row.completed_at || null,
          createdAt: row.created_at,
          // ST-3467: last day of an every-other-week or monthly chore's 7 days; null for others
          dueDate: row.due_date ?? null,
          points: row.points ?? 0,
          submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
          doneByName: row.done_by_name ?? null,
          takeCounter:
            takeCounters.get(row.task_id)?.rows.find((counter) => counter.childId === adultId)
              ?.counter ?? null,
        }));

        return reply.code(200).send({
          assignments: await withAssignmentSubtasks(pool, assignments),
          total: assignments.length,
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        fastify.log.error(error, 'Failed to fetch assignments');
        return reply.code(500).send({
          error: 'Failed to fetch assignments',
        });
      }
    },
  );

  /**
   * PUT /api/assignments/:assignmentId/complete
   * Mark a task assignment as complete
   */
  fastify.put<{
    Params: { assignmentId: string };
    Body?: { note?: string };
  }>(
    '/api/assignments/:assignmentId/complete',
    {
      schema: completeAssignmentSchema,
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        // Validate params with Zod schema
        const { assignmentId } = validateParams(assignmentIdParamSchema, request);
        // Fetch assignment with household_id for authorization
        const assignmentResult = await pool.query(
          `SELECT ta.id, ta.household_id, ta.child_id, ta.status, ta.task_id
           FROM task_assignments ta
           WHERE ta.id = $1`,
          [assignmentId],
        );

        if (assignmentResult.rows.length === 0) {
          return reply.code(404).send({
            error: 'Assignment not found',
          });
        }

        const assignment = assignmentResult.rows[0];

        // Check if already completed
        if (assignment.status === 'completed') {
          return reply.code(400).send({
            error: 'Assignment is already completed',
          });
        }

        // Check if status is pending
        if (assignment.status !== 'pending') {
          return reply.code(400).send({
            error: 'Only pending assignments can be completed',
          });
        }

        // Authorization: Check if user is parent in household OR the assigned child
        const membershipResult = await pool.query(
          'SELECT role FROM household_members WHERE household_id = $1 AND user_id = $2',
          [assignment.household_id, request.user?.userId],
        );

        if (membershipResult.rows.length === 0) {
          return reply.code(403).send({
            error: 'You are not authorized to complete this assignment',
          });
        }

        const userRole = membershipResult.rows[0].role;
        const isParent = userRole === 'admin' || userRole === 'parent';

        // For child role, verify they are the assigned child
        // SECURITY: Child can only complete tasks assigned to their child profile
        if (!isParent && userRole === 'child') {
          if (!assignment.child_id) {
            return reply.code(403).send({
              error: 'Only parents can complete household-wide tasks',
            });
          }

          // Verify the assignment belongs to the child linked to this user
          const childResult = await pool.query(
            'SELECT id FROM children WHERE user_id = $1 AND household_id = $2 AND is_adult = FALSE',
            [request.user?.userId, assignment.household_id],
          );

          if (childResult.rows.length === 0) {
            return reply.code(403).send({
              error: 'Child profile not found for this user',
            });
          }

          const childId = childResult.rows[0].id;

          // SECURITY: Verify assignment is for this child
          if (assignment.child_id !== childId) {
            return reply.code(403).send({
              error: 'You can only complete tasks assigned to you',
            });
          }
        }

        // Mark assignment as complete
        const updateResult = await pool.query(
          `UPDATE task_assignments
           SET status = 'completed'
           WHERE id = $1 AND status = 'pending'
           RETURNING id, status, child_id, task_id`,
          [assignmentId],
        );

        if (updateResult.rows.length === 0) {
          // This shouldn't happen if we checked status above, but handle it
          return reply.code(400).send({
            error: 'Failed to complete assignment - status may have changed',
          });
        }

        const completedAssignment = updateResult.rows[0];
        notifyParentsDone(fastify, assignmentId, request.user?.userId);

        return reply.code(200).send({
          id: completedAssignment.id,
          status: completedAssignment.status,
          completedAt: new Date().toISOString(),
          childId: completedAssignment.child_id,
          taskId: completedAssignment.task_id,
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        fastify.log.error(error, 'Failed to complete assignment');
        return reply.code(500).send({
          error: 'Failed to complete assignment',
        });
      }
    },
  );

  /**
   * POST /api/assignments/:assignmentId/complete
   * Complete a task assignment (creates task_completion record with points)
   */
  fastify.post<{
    Params: { assignmentId: string };
  }>(
    '/api/assignments/:assignmentId/complete',
    {
      schema: postCompleteAssignmentSchema,
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        // Validate params with Zod schema
        const { assignmentId } = validateParams(assignmentIdParamSchema, request);
        // Fetch assignment with task details for points and authorization
        const assignmentResult = await pool.query(
          `SELECT ta.id, ta.household_id, ta.child_id, ta.status, ta.task_id, t.points, t.rule_type,
                  t.rule_config, COALESCE(c.is_adult, FALSE) AS child_is_adult
           FROM task_assignments ta
           JOIN tasks t ON ta.task_id = t.id
           LEFT JOIN children c ON c.id = ta.child_id
           WHERE ta.id = $1`,
          [assignmentId],
        );

        if (assignmentResult.rows.length === 0) {
          return reply.code(404).send({
            error: 'Assignment not found',
          });
        }

        const assignment = assignmentResult.rows[0];
        const anyoneCanTake = takeRotation(assignment.rule_type, assignment.rule_config).length > 0;

        // Authorization: Check if user is member of household
        const membershipResult = await pool.query(
          'SELECT role FROM household_members WHERE household_id = $1 AND user_id = $2',
          [assignment.household_id, request.user?.userId],
        );

        if (membershipResult.rows.length === 0) {
          return reply.code(403).send({
            error: 'You are not authorized to complete this assignment',
          });
        }

        const userRole = membershipResult.rows[0].role;
        // Who did it: the assigned child, or (with «Alle kan ta den») the child who took the turn
        let doerChildId: string | null = assignment.child_id;

        // If user is a child, verify they own this assignment
        if (userRole === 'child') {
          if (!assignment.child_id) {
            return reply.code(403).send({
              error: 'Only parents can complete household-wide tasks',
            });
          }

          // Verify the assignment belongs to the child linked to this user
          const childResult = await pool.query(
            'SELECT id FROM children WHERE user_id = $1 AND household_id = $2 AND is_adult = FALSE',
            [request.user?.userId, assignment.household_id],
          );

          if (childResult.rows.length === 0) {
            return reply.code(403).send({
              error: 'Child profile not found for this user',
            });
          }

          const childId = childResult.rows[0].id;

          // SECURITY: Verify assignment is for this child, or (ST-3957) that the chore has
          // «Alle kan ta den» and both are in its rotation
          if (
            !mayTakeTurn(assignment.rule_type, assignment.rule_config, assignment.child_id, childId)
          ) {
            return reply.code(403).send({
              error: 'You can only complete tasks assigned to you',
            });
          }
          doerChildId = childId;
        }

        // «Alle kan ta den» (ST-3957): someone else in the rotation got there first
        if (assignment.status === 'completed' && anyoneCanTake) {
          const doneBy = await alreadyDoneBy(assignmentId, request.user?.userId);
          if (doneBy) return reply.code(409).send(doneBy);
        }

        // Check if already completed (idempotent - return existing completion)
        if (assignment.status === 'completed') {
          const existingCompletion = await pool.query(
            `SELECT id, points_earned, completed_at
             FROM task_completions
             WHERE task_assignment_id = $1`,
            [assignmentId],
          );

          if (existingCompletion.rows.length > 0) {
            const completion = existingCompletion.rows[0];
            return reply.code(200).send({
              taskAssignment: {
                id: assignment.id,
                status: 'completed',
                completedAt: completion.completed_at,
              },
              completion: {
                id: completion.id,
                pointsEarned: completion.points_earned,
                completedAt: completion.completed_at,
              },
            });
          }
        }

        // Check if status is pending
        if (assignment.status !== 'pending') {
          return reply.code(400).send({
            error: 'Only pending assignments can be completed',
          });
        }

        // Use transaction to ensure atomicity
        const result = await withTransaction(pool, async (client) => {
          // «Etter tur» and «Alle kan ta den»: lock the task first, as a scan does, so a tick and
          // a scan (or two children's ticks) cannot both pass the turn
          if (assignment.rule_type === 'next_in_line' || anyoneCanTake) {
            await client.query('SELECT id FROM tasks WHERE id = $1 FOR UPDATE', [
              assignment.task_id,
            ]);
          }
          // Lock the assignment so a sub-task change cannot land between reading and paying
          await client.query('SELECT id FROM task_assignments WHERE id = $1 FOR UPDATE', [
            assignmentId,
          ]);

          // A chore with sub-tasks (ST-2074): the child finishes it only with every sub-task done;
          // a parent's approval gives the points of the done ones ("not possible" and not done: 0)
          const subtasks =
            (await loadAssignmentSubtasks(client, [assignmentId])).get(assignmentId) ?? [];
          let pointsEarned: number = assignment.points;
          if (subtasks.length > 0) {
            const summary = summarizeSubtasks(subtasks);
            if (userRole === 'child' && !summary.allDone) {
              throw new TransactionValidationError(
                400,
                'Every sub-task must be done; send the chore for approval instead',
              );
            }
            pointsEarned = summary.earned;
          }
          // ST-3442: a parent's own chore (adult profile) earns no points; a child who took the turn does (ST-3971)
          if (assignment.child_is_adult === true && doerChildId === assignment.child_id) {
            pointsEarned = 0;
          }

          // Update assignment status; completed_by only when someone else took the turn (ST-3957)
          const updateResult = await client.query(
            `UPDATE task_assignments
             SET status = 'completed',
                 completed_by = CASE WHEN $2::uuid IS DISTINCT FROM child_id THEN $2::uuid END
             WHERE id = $1 AND status = 'pending'
             RETURNING id, status, child_id, task_id`,
            [assignmentId, doerChildId],
          );

          if (updateResult.rows.length === 0) {
            if (anyoneCanTake) {
              const doneBy = await alreadyDoneBy(assignmentId, request.user?.userId, client);
              if (doneBy) throw new AlreadyDoneError(doneBy);
            }
            throw new TransactionValidationError(
              400,
              'Failed to complete assignment - status may have changed',
            );
          }

          const completedAssignment = updateResult.rows[0];
          const completedAt = new Date();

          // Insert task completion record with points
          const completionResult = await client.query(
            `INSERT INTO task_completions (household_id, task_assignment_id, child_id, completed_at, points_earned, completed_via)
             VALUES ($1, $2, $3, $4, $5, 'app')
             RETURNING id, points_earned, completed_at`,
            [assignment.household_id, assignmentId, doerChildId, completedAt, pointsEarned],
          );

          const completion = completionResult.rows[0];

          // «Etter tur» (ST-2075): the tick does what a scan does, the turn moves on
          let turn: { nextChildName: string | null } | undefined;
          if (assignment.rule_type === 'next_in_line' && completedAssignment.child_id) {
            await dateDoneTurnToday(client, assignmentId);
            const next = await passTurn(
              client,
              assignment.household_id,
              completedAssignment.task_id,
              completedAssignment.child_id,
            );
            turn = { nextChildName: next?.name ?? null };
          }

          return {
            ...(turn && { turn }),
            taskAssignment: {
              id: completedAssignment.id,
              status: 'completed' as const,
              completedAt: completion.completed_at,
            },
            completion: {
              id: completion.id,
              pointsEarned: completion.points_earned,
              completedAt: completion.completed_at,
            },
          };
        });

        notifyParentsDone(fastify, assignmentId, request.user?.userId);
        if ('turn' in result) notifyNextTurn(fastify, assignmentId);
        return reply.code(200).send(result);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        if (error instanceof AlreadyDoneError) {
          return reply.code(409).send(error.body);
        }
        if (error instanceof TransactionValidationError) {
          return reply.code(error.statusCode).send({
            error: error.message,
          });
        }
        fastify.log.error(error, 'Failed to complete assignment');
        return reply.code(500).send({
          error: 'Failed to complete assignment',
        });
      }
    },
  );

  /**
   * POST /api/assignments/:assignmentId/uncomplete
   * Undo a "done" tap (ST-777): puts a completed assignment back to pending and
   * removes the points it earned. Only within UNDO_COMPLETE_SECONDS of completion,
   * and only if the child has not already spent those points.
   */
  fastify.post<{
    Params: { assignmentId: string };
  }>(
    '/api/assignments/:assignmentId/uncomplete',
    {
      schema: uncompleteAssignmentSchema,
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        const { assignmentId } = validateParams(assignmentIdParamSchema, request);

        const assignmentResult = await pool.query(
          `SELECT ta.id, ta.household_id, ta.child_id, ta.completed_by, ta.status
           FROM task_assignments ta
           WHERE ta.id = $1`,
          [assignmentId],
        );

        if (assignmentResult.rows.length === 0) {
          return reply.code(404).send({
            error: 'Assignment not found',
          });
        }

        const assignment = assignmentResult.rows[0];

        // Authorization: outsiders get 404 so they cannot probe for assignment ids
        const membershipResult = await pool.query(
          'SELECT role FROM household_members WHERE household_id = $1 AND user_id = $2',
          [assignment.household_id, request.user?.userId],
        );

        if (membershipResult.rows.length === 0) {
          return reply.code(404).send({
            error: 'Assignment not found',
          });
        }

        const userRole = membershipResult.rows[0].role;
        const isParent = userRole === 'admin' || userRole === 'parent';

        // SECURITY: a child can only undo their own chores
        if (!isParent) {
          if (!assignment.child_id) {
            return reply.code(403).send({
              error: 'Only parents can undo household-wide tasks',
            });
          }

          const childResult = await pool.query(
            'SELECT id FROM children WHERE user_id = $1 AND household_id = $2 AND is_adult = FALSE',
            [request.user?.userId, assignment.household_id],
          );

          if (childResult.rows.length === 0) {
            return reply.code(403).send({
              error: 'Child profile not found for this user',
            });
          }

          // «Alle kan ta den» (ST-3971): a taken turn is undone by the one who took it, not the turn's owner
          if ((assignment.completed_by ?? assignment.child_id) !== childResult.rows[0].id) {
            return reply.code(403).send({
              error: 'You can only undo tasks assigned to you',
            });
          }
        }

        const result = await withTransaction(pool, async (client) => {
          // «Etter tur»: lock the task first, as a scan does, so the turn cannot move during the undo
          await client.query(
            `SELECT t.id FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id
             WHERE ta.id = $1 AND t.rule_type = 'next_in_line'
             FOR UPDATE OF t`,
            [assignmentId],
          );
          // Lock the assignment so a double tap cannot undo twice
          const lockedResult = await client.query(
            `SELECT status FROM task_assignments WHERE id = $1 FOR UPDATE`,
            [assignmentId],
          );

          if (lockedResult.rows[0]?.status !== 'completed') {
            throw new TransactionValidationError(409, 'Only completed tasks can be undone');
          }

          // Time is compared in the database so app and DB clocks cannot disagree
          const completionsResult = await client.query<{
            child_id: string;
            points_earned: number;
            within_window: boolean;
          }>(
            `SELECT child_id, points_earned,
                    completed_at > NOW() - make_interval(secs => $2) AS within_window
             FROM task_completions
             WHERE task_assignment_id = $1`,
            [assignmentId, UNDO_COMPLETE_SECONDS],
          );

          const completions = completionsResult.rows;
          if (completions.length === 0 || completions.some((c) => !c.within_window)) {
            throw new TransactionValidationError(
              409,
              `Too late to undo - a task can only be undone within ${UNDO_COMPLETE_SECONDS / 60} minutes of completing it`,
            );
          }

          // Points removed per child (normally exactly one completion for one child)
          const pointsByChild = new Map<string, number>();
          for (const c of completions) {
            pointsByChild.set(c.child_id, (pointsByChild.get(c.child_id) ?? 0) + c.points_earned);
          }

          for (const [childId, points] of pointsByChild) {
            // Lock the child so a reward cannot spend these points between check and delete
            await client.query('SELECT id FROM children WHERE id = $1 FOR UPDATE', [childId]);
            const balanceResult = await client.query<{ points_balance: string | number }>(
              'SELECT points_balance FROM child_points_balance WHERE child_id = $1',
              [childId],
            );
            const balance = Number(balanceResult.rows[0]?.points_balance ?? 0);
            if (balance - points < 0) {
              throw new TransactionValidationError(
                409,
                'Cannot undo - the points for this task have already been spent',
              );
            }
          }

          await client.query('DELETE FROM task_completions WHERE task_assignment_id = $1', [
            assignmentId,
          ]);

          // «Etter tur» (ST-2075): undoing takes the turn back, so the next child's open turn goes
          await client.query(
            `DELETE FROM task_assignments
             WHERE status = 'pending' AND id <> $1
               AND task_id = (SELECT t.id FROM tasks t JOIN task_assignments ta ON ta.task_id = t.id
                              WHERE ta.id = $1 AND t.rule_type = 'next_in_line')`,
            [assignmentId],
          );

          await client.query(
            `UPDATE task_assignments
             SET status = 'pending', completed_by = NULL
             WHERE id = $1 AND status = 'completed'`,
            [assignmentId],
          );

          const pointsRemoved = completions.reduce((sum, c) => sum + c.points_earned, 0);

          return {
            taskAssignment: {
              id: assignmentId,
              status: 'pending' as const,
              completedAt: null,
            },
            pointsRemoved,
          };
        });

        return reply.code(200).send(result);
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        if (error instanceof TransactionValidationError) {
          return reply.code(error.statusCode).send({
            error: error.message,
          });
        }
        fastify.log.error(error, 'Failed to undo assignment completion');
        return reply.code(500).send({
          error: 'Failed to undo assignment completion',
        });
      }
    },
  );

  /**
   * PUT /api/assignments/:assignmentId/reassign
   * Reassign task to a different child
   */
  fastify.put<{
    Params: { assignmentId: string };
    Body: { childId: string };
  }>(
    '/api/assignments/:assignmentId/reassign',
    {
      schema: reassignTaskSchema,
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        // Validate params and body with Zod schemas
        const { assignmentId } = validateParams(assignmentIdParamSchema, request);
        const { childId } = validateBody(reassignAssignmentBodySchema, request);
        // Fetch assignment with household_id
        const assignmentResult = await pool.query(
          `SELECT ta.id, ta.household_id, ta.child_id, ta.status
           FROM task_assignments ta
           WHERE ta.id = $1`,
          [assignmentId],
        );

        if (assignmentResult.rows.length === 0) {
          return reply.code(404).send({
            error: 'Assignment not found',
          });
        }

        const assignment = assignmentResult.rows[0];

        // Check if already completed
        if (assignment.status === 'completed') {
          return reply.code(400).send({
            error: 'Cannot reassign completed assignment',
          });
        }

        // Check if status is pending
        if (assignment.status !== 'pending') {
          return reply.code(400).send({
            error: 'Only pending assignments can be reassigned',
          });
        }

        // Authorization: Must be parent (admin or parent role)
        const membershipResult = await pool.query(
          'SELECT role FROM household_members WHERE household_id = $1 AND user_id = $2',
          [assignment.household_id, request.user?.userId],
        );

        if (membershipResult.rows.length === 0) {
          return reply.code(403).send({
            error: 'You are not authorized to reassign this assignment',
          });
        }

        const userRole = membershipResult.rows[0].role;
        const isParent = userRole === 'admin' || userRole === 'parent';

        if (!isParent) {
          return reply.code(403).send({
            error: 'Only parents can reassign tasks',
          });
        }

        // Verify new child exists and belongs to same household
        const childResult = await pool.query(
          'SELECT id, name FROM children WHERE id = $1 AND household_id = $2',
          [childId, assignment.household_id],
        );

        if (childResult.rows.length === 0) {
          return reply.code(404).send({
            error: 'Child not found in this household',
          });
        }

        const newChild = childResult.rows[0];

        // Reassign to new child
        const updateResult = await pool.query(
          `UPDATE task_assignments
           SET child_id = $2
           WHERE id = $1 AND status = 'pending'
           RETURNING id, child_id`,
          [assignmentId, childId],
        );

        if (updateResult.rows.length === 0) {
          return reply.code(400).send({
            error: 'Failed to reassign - assignment may have been completed',
          });
        }

        return reply.code(200).send({
          id: updateResult.rows[0].id,
          childId: updateResult.rows[0].child_id,
          childName: newChild.name,
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        fastify.log.error(error, 'Failed to reassign assignment');
        return reply.code(500).send({
          error: 'Failed to reassign assignment',
        });
      }
    },
  );

  /**
   * PUT /api/assignments/:assignmentId/subtasks/:subtaskId
   * The child ticks a sub-task, marks it "not possible", or clears it (state null) (ST-2074).
   * Only while the chore is open: not done and not sent to a parent.
   */
  fastify.put<{
    Params: { assignmentId: string; subtaskId: string };
    Body: { state: 'done' | 'not_possible' | null };
  }>(
    '/api/assignments/:assignmentId/subtasks/:subtaskId',
    {
      schema: {
        summary: 'Set what the child did with one sub-task',
        tags: ['assignments'],
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { assignmentId: uuidSchemaJson, subtaskId: uuidSchemaJson },
          required: ['assignmentId', 'subtaskId'],
        },
        body: {
          type: 'object',
          properties: {
            state: { type: ['string', 'null'], enum: ['done', 'not_possible', null] },
          },
          required: ['state'],
        },
      },
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        const { assignmentId, subtaskId } = validateParams(subtaskParamSchema, request);
        const { state } = validateBody(SetSubtaskStateRequestSchema, request);

        const access = await loadOpenSubtaskChore(assignmentId, request.user?.userId);
        if ('code' in access) {
          return reply.code(access.code).send({ error: access.error });
        }

        const subtask = await pool.query(
          `SELECT s.id FROM task_subtasks s
           JOIN task_assignments ta ON ta.task_id = s.task_id
           WHERE ta.id = $1 AND s.id = $2`,
          [assignmentId, subtaskId],
        );
        if (subtask.rows.length === 0) {
          return reply.code(404).send({ error: 'Sub-task not found on this chore' });
        }

        const subtasks = await withTransaction(pool, async (client) => {
          // Same lock as /complete, so a tick cannot land while a parent approves
          const locked = await client.query<{ status: string; submitted_at: Date | null }>(
            'SELECT status, submitted_at FROM task_assignments WHERE id = $1 FOR UPDATE',
            [assignmentId],
          );
          if (locked.rows[0]?.status !== 'pending' || locked.rows[0]?.submitted_at) {
            throw new TransactionValidationError(400, 'This chore is no longer open');
          }

          if (state === null) {
            await client.query(
              'DELETE FROM assignment_subtask_states WHERE assignment_id = $1 AND subtask_id = $2',
              [assignmentId, subtaskId],
            );
          } else {
            await client.query(
              `INSERT INTO assignment_subtask_states (assignment_id, subtask_id, state, updated_at)
               VALUES ($1, $2, $3, NOW())
               ON CONFLICT (assignment_id, subtask_id)
               DO UPDATE SET state = EXCLUDED.state, updated_at = NOW()`,
              [assignmentId, subtaskId, state],
            );
          }
          return (await loadAssignmentSubtasks(client, [assignmentId])).get(assignmentId);
        });

        return reply.code(200).send({ subtasks: subtasks ?? [] });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        if (error instanceof TransactionValidationError) {
          return reply.code(error.statusCode).send({ error: error.message });
        }
        fastify.log.error(error, 'Failed to set sub-task state');
        return reply.code(500).send({ error: 'Failed to set sub-task state' });
      }
    },
  );

  /**
   * POST /api/assignments/:assignmentId/submit
   * The child sends a chore with sub-tasks to a parent ("Ferdig" with some not done) (ST-2074).
   * No points yet: a parent approves it with POST /complete. Sending twice is harmless.
   */
  fastify.post<{ Params: { assignmentId: string } }>(
    '/api/assignments/:assignmentId/submit',
    {
      schema: {
        summary: 'Send a chore with sub-tasks to a parent for approval',
        tags: ['assignments'],
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { assignmentId: uuidSchemaJson },
          required: ['assignmentId'],
        },
      },
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        const { assignmentId } = validateParams(assignmentIdParamSchema, request);

        const access = await loadOpenSubtaskChore(assignmentId, request.user?.userId, {
          allowSubmitted: true,
        });
        if ('code' in access) {
          return reply.code(access.code).send({ error: access.error });
        }
        // Only the child sends; a parent approves with /complete
        if (access.assignment.role !== 'child') {
          return reply.code(403).send({ error: 'Only the child can send a chore for approval' });
        }

        const result = await pool.query<{ submitted_at: Date }>(
          `UPDATE task_assignments
           SET submitted_at = COALESCE(submitted_at, NOW())
           WHERE id = $1 AND status = 'pending'
           RETURNING submitted_at`,
          [assignmentId],
        );
        // A parent approved it between the check and here
        if (result.rows.length === 0) {
          return reply.code(400).send({ error: 'This chore is already done' });
        }

        if (!access.assignment.submitted_at) {
          notifyParentsDone(fastify, assignmentId, request.user?.userId);
        }
        return reply.code(200).send({
          id: assignmentId,
          submittedAt: result.rows[0].submitted_at.toISOString(),
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({
            error: 'Validation failed',
            details: error.issues.map((e) => ({ path: e.path.join('.'), message: e.message })),
          });
        }
        fastify.log.error(error, 'Failed to submit assignment');
        return reply.code(500).send({ error: 'Failed to submit assignment' });
      }
    },
  );
  /**
   * POST /api/assignments/:assignmentId/skip
   * «Fjern denne gangen» (ST-4043): a parent removes this one occurrence. It gives no points,
   * is not overdue and is left out of the lists, stats and streaks. An «Etter tur» turn stays
   * with the same child: they get a new open turn.
   */
  fastify.post<{ Params: { assignmentId: string } }>(
    '/api/assignments/:assignmentId/skip',
    {
      schema: {
        summary: 'Remove one occurrence of a chore (parents only)',
        tags: ['assignments'],
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { assignmentId: uuidSchemaJson },
          required: ['assignmentId'],
        },
      },
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        const { assignmentId } = validateParams(assignmentIdParamSchema, request);
        const userId = request.user?.userId;
        const skipped = await withTransaction(pool, async (client) => {
          const row = await loadForSkip(client, assignmentId, userId);
          if (row.status !== 'pending') {
            throw new TransactionValidationError(400, 'Only an open chore can be removed');
          }
          const result = await client.query<{ skipped_at: Date }>(
            `UPDATE task_assignments SET status = 'skipped', skipped_by = $2, skipped_at = NOW()
             WHERE id = $1 RETURNING skipped_at`,
            [assignmentId, userId],
          );
          if (row.rule_type === 'next_in_line' && row.child_id) {
            await openTurn(client, row.household_id, row.task_id, row.child_id);
          }
          return result.rows[0].skipped_at;
        });
        return reply.code(200).send({
          id: assignmentId,
          status: 'skipped',
          skippedBy: userId ?? null,
          skippedAt: skipped.toISOString(),
        });
      } catch (error) {
        return sendSkipError(fastify, reply, error, 'Failed to remove the chore');
      }
    },
  );

  /**
   * POST /api/assignments/:assignmentId/unskip
   * «Hent tilbake» (ST-4043): the occurrence is open again; a past day then reads «Forfalt».
   * An «Etter tur» turn comes back only while the same child still has the turn.
   */
  fastify.post<{ Params: { assignmentId: string } }>(
    '/api/assignments/:assignmentId/unskip',
    {
      schema: {
        summary: 'Bring back a removed occurrence of a chore (parents only)',
        tags: ['assignments'],
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { assignmentId: uuidSchemaJson },
          required: ['assignmentId'],
        },
      },
      preHandler: [authenticateUser],
    },
    async (request, reply) => {
      try {
        const { assignmentId } = validateParams(assignmentIdParamSchema, request);
        const date = await withTransaction(pool, async (client) => {
          const row = await loadForSkip(client, assignmentId, request.user?.userId);
          if (row.status !== 'skipped') {
            throw new TransactionValidationError(400, 'This chore was not removed');
          }
          if (row.rule_type === 'next_in_line') {
            // One open turn per chore: the one skip gave the same child is dropped again
            const open = await client.query<{
              id: string;
              child_id: string | null;
              submitted_at: Date | null;
            }>(
              `SELECT id, child_id, submitted_at FROM task_assignments
               WHERE task_id = $1 AND status = 'pending' FOR UPDATE`,
              [row.task_id],
            );
            if (open.rows.some((o) => o.child_id !== row.child_id)) {
              throw new TransactionValidationError(409, 'The turn has moved to someone else');
            }
            // Never drop a turn the child has already handed in to a parent
            if (open.rows.some((o) => o.submitted_at)) {
              throw new TransactionValidationError(409, 'The new turn is waiting for a parent');
            }
            await client.query('DELETE FROM task_assignments WHERE id = ANY($1::uuid[])', [
              open.rows.map((o) => o.id),
            ]);
          }
          await client.query(
            `UPDATE task_assignments SET status = 'pending', skipped_by = NULL, skipped_at = NULL
             WHERE id = $1`,
            [assignmentId],
          );
          return row.date;
        });
        return reply.code(200).send({ id: assignmentId, status: 'pending', date });
      } catch (error) {
        return sendSkipError(fastify, reply, error, 'Failed to bring back the chore');
      }
    },
  );

  /**
   * GET /api/households/:householdId/assignments/skipped
   * «Fjernet denne uken» (ST-4043): occurrences removed in the last 7 days, newest first.
   * Parents only.
   */
  fastify.get<{ Params: { householdId: string } }>(
    '/api/households/:householdId/assignments/skipped',
    {
      schema: {
        summary: 'Occurrences a parent removed in the last 7 days',
        tags: ['assignments'],
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          properties: { householdId: uuidSchemaJson },
          required: ['householdId'],
        },
      },
      preHandler: [authenticateUser, validateHouseholdMembership],
    },
    async (request, reply) => {
      try {
        const { householdId } = validateParams(householdIdParamSchema, request);
        const role = request.household?.role;
        if (role !== 'admin' && role !== 'parent') {
          return reply.code(403).send({ error: 'Only parents can see removed chores' });
        }
        const result = await pool.query(
          `SELECT ta.id, ta.task_id, t.name AS title, ta.child_id, c.name AS child_name,
                  ta.date::text AS date, ta.skipped_at, ta.skipped_by,
                  COALESCE(NULLIF(u.first_name, ''), u.name, u.email) AS skipped_by_name
           FROM task_assignments ta
           JOIN tasks t ON t.id = ta.task_id
           LEFT JOIN children c ON c.id = ta.child_id
           LEFT JOIN users u ON u.id = ta.skipped_by
           WHERE ta.household_id = $1 AND ta.status = 'skipped'
             AND ta.skipped_at >= NOW() - INTERVAL '7 days'
           ORDER BY ta.skipped_at DESC`,
          [householdId],
        );
        return reply.code(200).send({
          skipped: result.rows.map((row) => ({
            id: row.id,
            taskId: row.task_id,
            title: row.title,
            childId: row.child_id,
            childName: row.child_name,
            date: row.date,
            skippedAt: row.skipped_at.toISOString(),
            skippedBy: row.skipped_by,
            skippedByName: row.skipped_by_name ?? null,
          })),
        });
      } catch (error) {
        if (error instanceof z.ZodError) {
          return reply.code(400).send({ error: 'Validation failed' });
        }
        fastify.log.error(error, 'Failed to fetch removed chores');
        return reply.code(500).send({ error: 'Failed to fetch removed chores' });
      }
    },
  );
}
