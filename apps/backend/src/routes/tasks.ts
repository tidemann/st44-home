import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import {
  TaskSchema,
  CreateTaskRequestSchema,
  UpdateTaskRequestSchema,
  PaginationQuerySchema,
  PaginationMetaSchema,
  calculatePaginationMeta,
  calculateOffset,
  type Task,
  type PaginationQuery,
  type Subtask,
} from '@st44/types';
import { z, zodToOpenAPI, generateAPISchemas, CommonErrors } from '@st44/types/generators';
import { db } from '../database.js';
import { authenticateUser } from '../middleware/auth.js';
import {
  validateHouseholdMembership,
  requireHouseholdParent,
} from '../middleware/household-membership.js';
import { validateRequest, validateParams, handleZodError } from '../utils/validation.js';
import { householdTaskParamsSchema, householdIdParamSchema } from '../schemas/validation.js';
import { stripResponseValidation } from '../schemas/common.js';
import type { TaskRow } from '../types/database.js';
import { todayInTimeZone, DAYS_AHEAD } from '../services/assignment-scheduler.js';
import { generateAssignments } from '../services/assignment-generator.js';
import { addWeeks, mondayOf, toIsoDate } from '../services/rotation.js';
import { giveTurnTo, syncTurn, withNewScanCode } from '../services/turns.js';
import { monthlyDay } from '../services/recurrence.js';
import type { PoolClient } from 'pg';
import { loadTaskSubtasks, saveSubtasks } from '../services/subtasks.js';
import { withTakeCount } from '../services/anyone-can-take.js';
import { withTransaction } from '../utils/index.js';

interface HouseholdParams {
  householdId: string;
}

interface TaskParams extends HouseholdParams {
  taskId: string;
}

interface CreateTaskRequest {
  Params: HouseholdParams;
  Body: {
    name: string;
    description?: string;
    points?: number;
    ruleType: 'weekly_rotation' | 'repeating' | 'daily' | 'next_in_line' | 'monthly';
    ruleConfig?: {
      rotationType?: 'odd_even_week' | 'alternating';
      repeatDays?: number[];
      assignedChildren?: string[];
    };
  };
}

interface UpdateTaskRequest {
  Params: TaskParams;
  Body: {
    name?: string;
    description?: string;
    points?: number;
    ruleType?: string;
    ruleConfig?: {
      rotationType?: string;
      repeatDays?: number[];
      assignedChildren?: string[];
    };
    active?: boolean;
  };
}

interface ListTasksRequest {
  Params: HouseholdParams;
  Querystring: {
    active?: string;
    page?: string;
    pageSize?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
  };
}

/**
 * Validates task data based on rule type
 * Returns array of error messages (empty if valid)
 * Zod handles basic validation (types, min/max), this handles business logic
 */
type NormalizedRuleConfig = {
  rotationType?: 'odd_even_week' | 'alternating';
  repeatDays?: number[];
  assignedChildren?: string[];
  rotationStart?: string;
  dueDay?: number;
  deadline?: string;
  intervalWeeks?: number;
  startWeek?: string;
  dayOfMonth?: number;
  startMonth?: string;
  anyoneCanTake?: boolean;
  takeJoinedAt?: Record<string, string>;
} | null;

function normalizeRuleConfig(ruleConfig: unknown): NormalizedRuleConfig | undefined {
  if (ruleConfig === undefined) return undefined;
  if (ruleConfig === null) return null;

  let value: unknown = ruleConfig;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }

  if (typeof value !== 'object' || value === null) return undefined;

  const obj = value as Record<string, unknown>;
  const rotationType = (obj.rotationType ?? obj['rotation_type']) as unknown;
  const repeatDays = (obj.repeatDays ?? obj['repeat_days']) as unknown;
  const assignedChildren = (obj.assignedChildren ?? obj['assigned_children']) as unknown;
  const deadline = obj.deadline as unknown;

  const normalized: Exclude<NormalizedRuleConfig, null> = {};
  if (typeof rotationType === 'string') {
    normalized.rotationType = rotationType as 'odd_even_week' | 'alternating';
  }
  if (Array.isArray(repeatDays)) {
    normalized.repeatDays = repeatDays as number[];
  }
  if (Array.isArray(assignedChildren)) {
    normalized.assignedChildren = assignedChildren as string[];
  }
  if (typeof deadline === 'string') {
    normalized.deadline = deadline;
  }
  if (typeof obj.rotationStart === 'string') {
    normalized.rotationStart = obj.rotationStart;
  }
  if (typeof obj.dueDay === 'number') {
    normalized.dueDay = obj.dueDay;
  }
  if (typeof obj.intervalWeeks === 'number') {
    normalized.intervalWeeks = obj.intervalWeeks;
  }
  if (typeof obj.startWeek === 'string') {
    normalized.startWeek = obj.startWeek;
  }
  if (typeof obj.dayOfMonth === 'number') {
    normalized.dayOfMonth = obj.dayOfMonth;
  }
  if (typeof obj.startMonth === 'string') {
    normalized.startMonth = obj.startMonth;
  }
  if (typeof obj.anyoneCanTake === 'boolean') {
    normalized.anyoneCanTake = obj.anyoneCanTake;
  }
  if (typeof obj.takeJoinedAt === 'object' && obj.takeJoinedAt !== null) {
    normalized.takeJoinedAt = obj.takeJoinedAt as Record<string, string>;
  }

  return normalized;
}

/** Monday (YYYY-MM-DD) of this week, or of a later week, in the household time zone */
function osloMonday(weeksAhead: number = 0): string {
  return toIsoDate(addWeeks(mondayOf(todayInTimeZone(new Date())), weeksAhead));
}

/**
 * A new alternating rotation starts this week with the first child in the list (ST-2030)
 */
function withRotationStartForCreate(ruleType: string, config: NormalizedRuleConfig | undefined) {
  if (ruleType !== 'weekly_rotation') return config;
  // A weekly chore is due on Sunday unless the parent chose another day (ST-2143)
  const withDueDay = { ...config, dueDay: config?.dueDay ?? 0 };
  if (withDueDay.rotationType !== 'alternating') return withDueDay;
  return { ...withDueDay, rotationStart: withDueDay.rotationStart ?? osloMonday() };
}

/** The month (YYYY-MM) of a monthly chore's first day on or after today (ST-3467) */
function firstMonth(dayOfMonth: number): string {
  const today = todayInTimeZone(new Date());
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const passed = today.getUTCDate() > monthlyDay(year, month, dayOfMonth);
  return toIsoDate(new Date(Date.UTC(year, month + (passed ? 1 : 0), 1))).slice(0, 7);
}

/**
 * The rhythm fields the server owns (ST-3467): a monthly chore's turns count from the month of
 * its first day, kept while the date stays the same; an every-week chore has no start week.
 */
function withRhythm(
  ruleType: string,
  config: NormalizedRuleConfig | undefined,
  stored?: NormalizedRuleConfig,
): NormalizedRuleConfig | undefined {
  if (!config) return config;
  const rest = { ...config };
  delete rest.startMonth;
  if (ruleType === 'monthly' && rest.dayOfMonth !== undefined) {
    const startMonth =
      stored?.dayOfMonth === rest.dayOfMonth && stored.startMonth
        ? stored.startMonth
        : firstMonth(rest.dayOfMonth);
    return { ...rest, startMonth };
  }
  if (ruleType === 'repeating' && (rest.intervalWeeks ?? 1) === 1) {
    delete rest.startWeek;
    delete rest.intervalWeeks;
  }
  return rest;
}

/** Whether a repeating or monthly chore's days or people changed, so its open rows are made again */
function rhythmChanged(
  storedType: string,
  stored: NormalizedRuleConfig | undefined,
  ruleType: string,
  sent: NormalizedRuleConfig | undefined,
) {
  const key = (type: string, c: NormalizedRuleConfig | undefined) =>
    JSON.stringify([
      type,
      [...(c?.repeatDays ?? [])].sort(),
      c?.intervalWeeks ?? 1,
      c?.startWeek ?? null,
      c?.dayOfMonth ?? null,
      c?.assignedChildren ?? [],
    ]);
  return key(storedType, stored) !== key(ruleType, sent);
}

/** A chore with a 7-day window (ST-3467): every other week or every month */
function isWindowChore(ruleType: string, config: NormalizedRuleConfig | undefined) {
  return ruleType === 'monthly' || (ruleType === 'repeating' && config?.intervalWeeks === 2);
}

/**
 * Makes one repeating or monthly chore's rows. Every other week starting «Denne uken» also makes
 * this week's passed days, so the chore shows at once (decision 7, ST-3467).
 */
async function generateRhythm(
  householdId: string,
  taskId: string,
  ruleType: string,
  config: NormalizedRuleConfig | undefined,
) {
  const today = todayInTimeZone(new Date());
  const monday = mondayOf(today);
  const fromMonday =
    ruleType === 'repeating' &&
    config?.intervalWeeks === 2 &&
    config.startWeek === toIsoDate(monday);
  const start = fromMonday ? monday : today;
  const passedDays = Math.round((today.getTime() - start.getTime()) / (24 * 60 * 60 * 1000));
  const result = await generateAssignments(householdId, start, DAYS_AHEAD + passedDays, taskId);
  if (result.errors.length > 0) {
    throw new Error(`Generating the chore failed: ${result.errors.join('; ')}`);
  }
}

/**
 * A changed rhythm (ST-3467): the chore's open rows from today are made again. Done and sent
 * rows, and rows with ticked sub-tasks, are not touched.
 */
async function regenerateRhythm(
  householdId: string,
  taskId: string,
  ruleType: string,
  config: NormalizedRuleConfig | undefined,
) {
  await db.query(
    `DELETE FROM task_assignments ta
     WHERE ta.household_id = $1 AND ta.task_id = $2 AND ta.date >= $3 AND ta.status = 'pending'
       AND ta.submitted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM assignment_subtask_states s WHERE s.assignment_id = ta.id)
       AND NOT EXISTS (SELECT 1 FROM task_completions c WHERE c.task_assignment_id = ta.id)`,
    [householdId, taskId, toIsoDate(todayInTimeZone(new Date()))],
  );
  await generateRhythm(householdId, taskId, ruleType, config);
}

/**
 * A weekly chore's deadline day changed (ST-2143): this week's open row moves to the new day
 * when that day is still ahead, even if its old day has passed, so the week keeps one row.
 * Later weeks are made again. Done and sent rows, and rows with ticked sub-tasks, are not touched.
 */
async function moveWeeklyDueDay(householdId: string, taskId: string, dueDay: number) {
  const today = todayInTimeZone(new Date());
  const newDue = new Date(mondayOf(today).getTime() + ((dueDay + 6) % 7) * 24 * 60 * 60 * 1000);
  if (newDue >= today) {
    await db.query(
      `UPDATE task_assignments SET date = $3
       WHERE household_id = $1 AND task_id = $2 AND status = 'pending' AND submitted_at IS NULL
         AND date >= $4 AND date < $5`,
      [householdId, taskId, toIsoDate(newDue), osloMonday(), osloMonday(1)],
    );
  }
  await db.query(
    `DELETE FROM task_assignments ta
     WHERE ta.household_id = $1 AND ta.task_id = $2 AND ta.date >= $3 AND ta.status = 'pending'
       AND ta.submitted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM assignment_subtask_states s WHERE s.assignment_id = ta.id)
       AND NOT EXISTS (SELECT 1 FROM task_completions c WHERE c.task_assignment_id = ta.id)`,
    [householdId, taskId, osloMonday(1)],
  );
  const result = await generateAssignments(householdId, today, DAYS_AHEAD);
  if (result.errors.length > 0) {
    throw new Error(`Moving the deadline day failed: ${result.errors.join('; ')}`);
  }
}

/**
 * Whether a saved rotation changes, so the weeks from next Monday must be made again.
 * The form sends the order as it runs from next week, so a changed order or set of
 * children starts next week; the child who has this week keeps it (rules 1 and 2, ST-2030).
 */
function rotationChanged(stored: NormalizedRuleConfig | undefined, sent: NormalizedRuleConfig) {
  const before = stored ?? {};
  const after = sent ?? {};
  return (
    before.rotationType !== after.rotationType ||
    JSON.stringify(before.assignedChildren ?? []) !== JSON.stringify(after.assignedChildren ?? [])
  );
}

/**
 * Takes the not-done chores of a rotation off the list from next Monday and makes them again
 * from the saved order. This week is left alone, done chores and points are never touched.
 */
async function regenerateRotationFromNextWeek(householdId: string, taskId: string) {
  await db.query(
    `DELETE FROM task_assignments
     WHERE household_id = $1 AND task_id = $2 AND date >= $3 AND status = 'pending'`,
    [householdId, taskId, osloMonday(1)],
  );
  const result = await generateAssignments(householdId, todayInTimeZone(new Date()), DAYS_AHEAD);
  if (result.errors.length > 0) {
    throw new Error(`Regenerating rotation failed: ${result.errors.join('; ')}`);
  }
}

function toDateTimeString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return new Date(String(value)).toISOString();
}

function mapTaskRowToTask(row: TaskRow, subtasks: Subtask[] = []): Task {
  const normalizedRuleConfig = normalizeRuleConfig(row.rule_config);

  return {
    id: row.id,
    householdId: row.household_id,
    name: row.name,
    description: row.description,
    points: row.points,
    ruleType: row.rule_type,
    ruleConfig: normalizedRuleConfig === undefined ? null : normalizedRuleConfig,
    deadline: row.deadline ? toDateTimeString(row.deadline) : null,
    scanCode: row.scan_code ?? null,
    active: row.active !== false,
    createdAt: toDateTimeString(row.created_at),
    updatedAt: toDateTimeString(row.updated_at),
    subtasks,
  };
}

function validateTaskData(
  data: {
    name?: string;
    description?: string | null;
    points?: number;
    ruleType?: string;
    ruleConfig?: unknown;
  },
  isUpdate: boolean = false,
): string[] {
  const errors: string[] = [];

  // Basic Zod validation is already done, this is business logic validation

  // Rule-specific validation
  if (data.ruleType) {
    const config = normalizeRuleConfig(data.ruleConfig) || {};

    if (data.ruleType === 'weekly_rotation') {
      // Rotation type required
      if (!config.rotationType) {
        errors.push('rotationType required for weekly_rotation (odd_even_week or alternating)');
      } else if (!['odd_even_week', 'alternating'].includes(config.rotationType)) {
        errors.push('rotationType must be odd_even_week or alternating');
      }

      // Assigned children optional for now (TODO: make required when child assignment is implemented)
      // NOTE: Will need at least 2 children for rotation to work properly
    }

    if (data.ruleType === 'repeating') {
      // Repeat days required
      if (!config.repeatDays || config.repeatDays.length < 1) {
        errors.push('repeatDays required for repeating tasks (array of 0-6)');
      }

      // Assigned children optional for now (TODO: make required when child assignment is implemented)

      // Every other week counts from the Monday of its first week (ST-3467)
      if (config.intervalWeeks !== undefined && ![1, 2].includes(config.intervalWeeks)) {
        errors.push('intervalWeeks must be 1 or 2');
      }
      if (
        config.intervalWeeks === 2 &&
        (!config.startWeek ||
          !/^\d{4}-\d{2}-\d{2}$/.test(config.startWeek) ||
          new Date(`${config.startWeek}T00:00:00Z`).getUTCDay() !== 1 ||
          new Date(`${config.startWeek}T00:00:00Z`).toISOString().slice(0, 10) !== config.startWeek)
      ) {
        errors.push(
          'startWeek (the Monday of the first week, YYYY-MM-DD) required every other week',
        );
      }
    }

    if (data.ruleType === 'monthly') {
      if (
        config.dayOfMonth === undefined ||
        !Number.isInteger(config.dayOfMonth) ||
        config.dayOfMonth < 1 ||
        config.dayOfMonth > 31
      ) {
        errors.push('dayOfMonth (1-31) required for monthly tasks');
      }
    }

    if (data.ruleType === 'daily') {
      // Assigned children optional for daily tasks
      // No specific validation needed
    }

    if (data.ruleType === 'next_in_line') {
      // The turn goes round the children in this order (ST-2075)
      if (!config.assignedChildren || config.assignedChildren.length < 2) {
        errors.push('At least two children are required for next_in_line tasks');
      }
    }

    if (data.ruleType === 'single') {
      // At least one candidate child is required for single tasks
      if (!config.assignedChildren || config.assignedChildren.length < 1) {
        errors.push('At least one candidate child is required for single tasks');
      }
    }
  }

  return errors;
}

/**
 * Validates that all child IDs belong to the household
 */
async function validateChildrenBelongToHousehold(
  childIds: string[],
  householdId: string,
): Promise<boolean> {
  if (childIds.length === 0) return true;

  const result = await db.query(
    'SELECT COUNT(*) as count FROM children WHERE id = ANY($1) AND household_id = $2',
    [childIds, householdId],
  );

  const count = parseInt(result.rows[0].count, 10);
  return count === childIds.length;
}

/**
 * POST /api/households/:householdId/tasks - Create task template
 * Requires parent or admin role
 */
async function createTask(request: FastifyRequest<CreateTaskRequest>, reply: FastifyReply) {
  const { householdId } = request.params;

  try {
    // Validate request body with Zod schema
    const validatedData = validateRequest(CreateTaskRequestSchema, request.body);
    const { name, description, ruleType, ruleConfig, subtasks = [] } = validatedData;
    // A chore with sub-tasks is worth their sum (ST-2074)
    const points =
      subtasks.length > 0 ? subtasks.reduce((sum, s) => sum + s.points, 0) : validatedData.points;
    const normalizedRuleConfig = withRhythm(
      ruleType,
      withRotationStartForCreate(ruleType, normalizeRuleConfig(ruleConfig)),
    );

    // Validate task data based on rule type
    const validationErrors = validateTaskData({
      name,
      description,
      points,
      ruleType,
      ruleConfig: normalizedRuleConfig,
    });
    if (validationErrors.length > 0) {
      return reply.status(400).send({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Validation failed',
        details: validationErrors,
      });
    }

    // Validate assigned children belong to household
    if (
      normalizedRuleConfig?.assignedChildren &&
      normalizedRuleConfig.assignedChildren.length > 0
    ) {
      const childrenValid = await validateChildrenBelongToHousehold(
        normalizedRuleConfig.assignedChildren,
        householdId,
      );
      if (!childrenValid) {
        return reply.status(400).send({
          statusCode: 400,
          error: 'Bad Request',
          message: 'One or more assigned children do not belong to this household',
        });
      }
    }

    // Extract deadline from ruleConfig for single tasks
    const deadline =
      ruleType === 'single' && normalizedRuleConfig?.deadline
        ? normalizedRuleConfig.deadline
        : null;

    // Create a copy of ruleConfig without the deadline (it's stored separately)
    const ruleConfigForStorage = normalizedRuleConfig
      ? {
          ...(normalizedRuleConfig.rotationType && {
            rotationType: normalizedRuleConfig.rotationType,
          }),
          ...(normalizedRuleConfig.repeatDays && { repeatDays: normalizedRuleConfig.repeatDays }),
          ...(normalizedRuleConfig.assignedChildren && {
            assignedChildren: normalizedRuleConfig.assignedChildren,
          }),
          ...(normalizedRuleConfig.rotationStart && {
            rotationStart: normalizedRuleConfig.rotationStart,
          }),
          ...(normalizedRuleConfig.dueDay !== undefined && {
            dueDay: normalizedRuleConfig.dueDay,
          }),
          ...(normalizedRuleConfig.intervalWeeks !== undefined && {
            intervalWeeks: normalizedRuleConfig.intervalWeeks,
          }),
          ...(normalizedRuleConfig.startWeek && { startWeek: normalizedRuleConfig.startWeek }),
          ...(normalizedRuleConfig.dayOfMonth !== undefined && {
            dayOfMonth: normalizedRuleConfig.dayOfMonth,
          }),
          ...(normalizedRuleConfig.startMonth && { startMonth: normalizedRuleConfig.startMonth }),
          // «Alle kan ta den» (ST-3957): the count starts now; takeJoinedAt is the server's
          ...(normalizedRuleConfig.anyoneCanTake === true && { anyoneCanTake: true }),
        }
      : null;

    // The chore and its sub-tasks are saved together, or not at all
    const save = (scanCode: string | null) =>
      withTransaction(db, async (client) => {
        const result = await client.query(
          `INSERT INTO tasks (household_id, name, description, points, rule_type, rule_config, deadline, scan_code, take_count_since)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $9::boolean THEN NOW() END)
         RETURNING id, household_id, name, description, points, rule_type, rule_config, deadline, scan_code, active, created_at, updated_at`,
          [
            householdId,
            name.trim(),
            description || null,
            points,
            ruleType,
            ruleConfigForStorage === null || Object.keys(ruleConfigForStorage).length === 0
              ? null
              : JSON.stringify(ruleConfigForStorage),
            deadline,
            scanCode,
            ruleConfigForStorage?.anyoneCanTake === true,
          ],
        );
        if (subtasks.length > 0) {
          await saveSubtasks(client, householdId, result.rows[0].id, subtasks);
        }
        return result.rows[0];
      });
    const createdTask =
      ruleType === 'next_in_line' ? await withNewScanCode(db, save) : await save(null);

    // «Etter tur» (ST-2075): the first child in the order has the turn
    if (ruleType === 'next_in_line') {
      await syncTurn(db, householdId, createdTask.id);
    }

    // For single tasks, insert candidates into task_candidates table
    if (
      ruleType === 'single' &&
      normalizedRuleConfig?.assignedChildren &&
      normalizedRuleConfig.assignedChildren.length > 0
    ) {
      const candidateValues = normalizedRuleConfig.assignedChildren
        .map(
          (_, index) =>
            `($1, $${index + 2}, $${normalizedRuleConfig.assignedChildren!.length + 2})`,
        )
        .join(', ');

      await db.query(
        `INSERT INTO task_candidates (task_id, child_id, household_id)
         VALUES ${candidateValues}
         ON CONFLICT (task_id, child_id) DO NOTHING`,
        [createdTask.id, ...normalizedRuleConfig.assignedChildren, householdId],
      );
    }

    // A new recurring chore gets its chores at once, so today's child sees it today (ST-2036)
    if (ruleType === 'repeating' || ruleType === 'monthly') {
      try {
        await generateRhythm(householdId, createdTask.id, ruleType, normalizedRuleConfig);
      } catch (error) {
        request.log.error(error, 'Generating chores for new task failed');
      }
    } else if (ruleType !== 'single' && ruleType !== 'next_in_line') {
      const generated = await generateAssignments(
        householdId,
        todayInTimeZone(new Date()),
        DAYS_AHEAD,
      );
      if (generated.errors.length > 0) {
        request.log.error({ errors: generated.errors }, 'Generating chores for new task failed');
      }
    }

    const created = await loadTaskSubtasks(db, [createdTask.id]);
    return reply.status(201).send(mapTaskRowToTask(createdTask, created.get(createdTask.id)));
  } catch (error) {
    // Handle Zod validation errors
    if (error instanceof z.ZodError) {
      return handleZodError(error, reply);
    }

    request.log.error(error, 'Failed to create task');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to create task',
    });
  }
}

/**
 * GET /api/households/:householdId/tasks - List all household tasks
 * Supports ?active=true/false filter and pagination
 */
async function listTasks(request: FastifyRequest<ListTasksRequest>, reply: FastifyReply) {
  const { householdId } = request.params;
  const { active, page: pageStr, pageSize: pageSizeStr, sortBy, sortOrder } = request.query;

  // Parse pagination with defaults
  const page = pageStr ? parseInt(pageStr, 10) : 1;
  const pageSize = pageSizeStr ? Math.min(parseInt(pageSizeStr, 10), 100) : 20;
  const validPage = Math.max(1, page);
  const validPageSize = Math.max(1, pageSize);

  // Validate sort field to prevent SQL injection
  const allowedSortFields = ['name', 'points', 'createdAt', 'updatedAt'];
  const sortField =
    sortBy && allowedSortFields.includes(sortBy)
      ? sortBy === 'createdAt'
        ? 'created_at'
        : sortBy === 'updatedAt'
          ? 'updated_at'
          : sortBy
      : 'created_at';
  const order = sortOrder === 'asc' ? 'ASC' : 'DESC';

  try {
    let countQuery = 'SELECT COUNT(*) FROM tasks WHERE household_id = $1';
    let dataQuery = 'SELECT * FROM tasks WHERE household_id = $1';
    const params: (string | boolean)[] = [householdId];

    // Add active filter if provided
    if (active !== undefined) {
      const activeBoolean = active === 'true';
      countQuery += ' AND active = $2';
      dataQuery += ' AND active = $2';
      params.push(activeBoolean);
    }

    // Get total count for pagination
    const countResult = await db.query(countQuery, params);
    const total = parseInt(countResult.rows[0].count, 10);

    // Add sorting and pagination
    dataQuery += ` ORDER BY ${sortField} ${order}`;
    dataQuery += ` LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;

    const offset = calculateOffset(validPage, validPageSize);
    const dataResult = await db.query(dataQuery, [...params, validPageSize, offset]);

    const pagination = calculatePaginationMeta(validPage, validPageSize, total);

    const subtasksByTask = await loadTaskSubtasks(
      db,
      dataResult.rows.map((row) => row.id),
    );
    return reply.send({
      tasks: dataResult.rows.map((row) => mapTaskRowToTask(row, subtasksByTask.get(row.id))),
      pagination,
    });
  } catch (error) {
    request.log.error(error, 'Failed to list tasks');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to retrieve tasks',
    });
  }
}

/**
 * GET /api/households/:householdId/tasks/:taskId - Get task details
 */
async function getTask(request: FastifyRequest<{ Params: TaskParams }>, reply: FastifyReply) {
  try {
    // Validate params with Zod schema
    const { householdId, taskId } = validateParams(householdTaskParamsSchema, request);

    const result = await db.query('SELECT * FROM tasks WHERE id = $1 AND household_id = $2', [
      taskId,
      householdId,
    ]);

    if (result.rows.length === 0) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: 'Task not found',
      });
    }

    const task = result.rows[0];
    const subtasksByTask = await loadTaskSubtasks(db, [task.id]);

    return reply.send(mapTaskRowToTask(task, subtasksByTask.get(task.id)));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return handleZodError(error, reply);
    }
    request.log.error(error, 'Failed to get task');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to retrieve task',
    });
  }
}

/**
 * PUT /api/households/:householdId/tasks/:taskId - Update task template
 * Requires parent or admin role
 */
async function updateTask(request: FastifyRequest<UpdateTaskRequest>, reply: FastifyReply) {
  try {
    // Validate params with Zod schema
    const { householdId, taskId } = validateParams(householdTaskParamsSchema, request);
    // Validate request body with Zod schema
    const validatedData = validateRequest(UpdateTaskRequestSchema, request.body);
    const { name, description, ruleType, ruleConfig, active, subtasks } = validatedData;
    // A chore with sub-tasks is worth their sum (ST-2074)
    const points =
      subtasks && subtasks.length > 0
        ? subtasks.reduce((sum, s) => sum + s.points, 0)
        : validatedData.points;
    let normalizedRuleConfig = normalizeRuleConfig(ruleConfig);

    // Validate update data if rule_type is being changed
    if (ruleType) {
      // If ruleType is provided but ruleConfig is not, fetch existing config from database
      if (ruleConfig === undefined) {
        const existingTask = await db.query(
          'SELECT rule_config FROM tasks WHERE id = $1 AND household_id = $2',
          [taskId, householdId],
        );
        if (existingTask.rows.length > 0) {
          normalizedRuleConfig = normalizeRuleConfig(existingTask.rows[0].rule_config);
        }
      }

      const validationErrors = validateTaskData(
        {
          ...validatedData,
          ruleType,
          ruleConfig: normalizedRuleConfig,
        },
        true,
      );
      if (validationErrors.length > 0) {
        return reply.status(400).send({
          statusCode: 400,
          error: 'Bad Request',
          message: 'Validation failed',
          details: validationErrors,
        });
      }
    }

    const before = await db.query<{
      rule_type: string;
      rule_config: unknown;
      scan_code: string | null;
    }>('SELECT rule_type, rule_config, scan_code FROM tasks WHERE id = $1 AND household_id = $2', [
      taskId,
      householdId,
    ]);

    // A rotation's start week is the server's to set: a changed order starts next Monday
    let rotationNeedsRegenerating = false;
    let dueDayChanged = false;
    if (normalizedRuleConfig) {
      const storedRow = before.rows[0];
      if (storedRow && (ruleType ?? storedRow.rule_type) === 'weekly_rotation') {
        const storedConfig = normalizeRuleConfig(storedRow.rule_config);
        const changed =
          storedRow.rule_type !== 'weekly_rotation' ||
          rotationChanged(storedConfig, normalizedRuleConfig);
        const rest = { ...normalizedRuleConfig };
        delete rest.rotationStart;
        const rotationStart =
          normalizedRuleConfig.rotationType !== 'alternating'
            ? undefined
            : changed
              ? osloMonday(1)
              : storedConfig?.rotationStart;
        // The deadline day: kept when the form leaves it out, Sunday when never set (ST-2143)
        const dueDay = rest.dueDay ?? storedConfig?.dueDay ?? 0;
        dueDayChanged =
          storedRow.rule_type === 'weekly_rotation' && dueDay !== (storedConfig?.dueDay ?? 0);
        normalizedRuleConfig = { ...rest, dueDay, ...(rotationStart && { rotationStart }) };
        rotationNeedsRegenerating = changed;
      }
    }

    // Every other week and every month (ST-3467): a changed rhythm makes the open rows again
    let rhythmNeedsRegenerating = false;
    const beforeRow = before.rows[0];
    if (normalizedRuleConfig && beforeRow) {
      const newRuleType = ruleType ?? beforeRow.rule_type;
      const storedConfig = normalizeRuleConfig(beforeRow.rule_config) ?? undefined;
      normalizedRuleConfig = withRhythm(newRuleType, normalizedRuleConfig, storedConfig);
      // Every-week chores keep today's behaviour; only a window chore, before or after, is made again
      rhythmNeedsRegenerating =
        (newRuleType === 'repeating' || newRuleType === 'monthly') &&
        (isWindowChore(newRuleType, normalizedRuleConfig) ||
          isWindowChore(beforeRow.rule_type, storedConfig)) &&
        rhythmChanged(beforeRow.rule_type, storedConfig, newRuleType, normalizedRuleConfig);
    }

    // Validate assigned children if provided
    if (
      normalizedRuleConfig?.assignedChildren &&
      normalizedRuleConfig.assignedChildren.length > 0
    ) {
      const childrenValid = await validateChildrenBelongToHousehold(
        normalizedRuleConfig.assignedChildren,
        householdId,
      );
      if (!childrenValid) {
        return reply.status(400).send({
          statusCode: 400,
          error: 'Bad Request',
          message: 'One or more assigned children do not belong to this household',
        });
      }
    }

    // Build dynamic update query
    const updates: string[] = [];
    const values: (string | number | boolean | null)[] = [];
    let paramIndex = 1;

    // A chore that becomes «Etter tur» gets its code for the QR card (ST-2075)
    let scanCodeAt = -1;
    if (ruleType === 'next_in_line' && before.rows[0] && !before.rows[0].scan_code) {
      updates.push(`scan_code = $${paramIndex++}`);
      scanCodeAt = values.push(null) - 1;
    }

    if (name !== undefined) {
      updates.push(`name = $${paramIndex++}`);
      values.push(name.trim());
    }
    if (description !== undefined) {
      updates.push(`description = $${paramIndex++}`);
      values.push(description || null);
    }
    if (points !== undefined) {
      updates.push(`points = $${paramIndex++}`);
      values.push(points);
    }
    if (ruleType !== undefined) {
      updates.push(`rule_type = $${paramIndex++}`);
      values.push(ruleType);
    }
    if (ruleConfig !== undefined && normalizedRuleConfig) {
      // «Alle kan ta den» (ST-3957): turning it on starts the count; joins and leaves are kept
      const take = withTakeCount(
        normalizeRuleConfig(before.rows[0]?.rule_config),
        normalizedRuleConfig,
      );
      normalizedRuleConfig = take.config;
      if (take.startCount) updates.push('take_count_since = NOW()');
    }
    if (ruleConfig !== undefined) {
      updates.push(`rule_config = $${paramIndex++}`);
      values.push(
        normalizedRuleConfig === undefined || normalizedRuleConfig === null
          ? null
          : JSON.stringify(normalizedRuleConfig),
      );
    }
    if (active !== undefined) {
      updates.push(`active = $${paramIndex++}`);
      values.push(active);
    }

    if (updates.length === 0 && subtasks === undefined) {
      return reply.status(400).send({
        statusCode: 400,
        error: 'Bad Request',
        message: 'No fields to update',
      });
    }

    updates.push(`updated_at = NOW()`);

    // Add WHERE clause parameters
    values.push(taskId, householdId);

    const query = `
      UPDATE tasks 
      SET ${updates.join(', ')}
      WHERE id = $${paramIndex++} AND household_id = $${paramIndex++}
      RETURNING id, household_id, name, description, points, rule_type, rule_config, scan_code, created_at, updated_at
    `;

    // The chore and its sub-tasks are saved together, or not at all
    const save = (scanCode?: string) => {
      if (scanCode !== undefined) values[scanCodeAt] = scanCode;
      return withTransaction(db, async (client) => {
        const result = await client.query(query, values);
        if (result.rows.length > 0 && subtasks !== undefined) {
          await saveSubtasks(client, householdId, taskId, subtasks);
        }
        return result.rows[0];
      });
    };
    const task = scanCodeAt >= 0 ? await withNewScanCode(db, save) : await save();

    if (!task) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: 'Task not found in this household',
      });
    }

    // «Etter tur» (ST-2075): one open turn, on a child still in the order. A chore that
    // becomes or stops being «Etter tur» drops the open rows of its old kind first.
    const wasTurns = before.rows[0]?.rule_type === 'next_in_line';
    const isTurns = task.rule_type === 'next_in_line';
    if (wasTurns !== isTurns) {
      await db.query(
        `DELETE FROM task_assignments WHERE task_id = $1 AND status = 'pending' AND date >= $2`,
        [taskId, wasTurns ? '-infinity' : todayIso()],
      );
    }
    if (isTurns) {
      // The form says «Den øverste har turen nå»: a saved order gives the turn to the top child
      const top = normalizedRuleConfig?.assignedChildren?.[0];
      if (wasTurns && top) {
        await giveTurnTo(db, householdId, taskId, top, request.user?.userId);
      } else {
        await syncTurn(db, householdId, taskId);
      }
    } else if (wasTurns) {
      await generateAssignments(householdId, todayInTimeZone(new Date()), DAYS_AHEAD);
    }

    // If assignedChildren was updated, update or create today's pending assignment
    // Not for weekly chores: their one row a week sits on the deadline day (ST-2143)
    // Nor for every other week and every month: today may not be one of their days (ST-3467)
    if (
      !isTurns &&
      task.rule_type !== 'weekly_rotation' &&
      !isWindowChore(task.rule_type, normalizedRuleConfig ?? undefined) &&
      !rhythmNeedsRegenerating &&
      normalizedRuleConfig?.assignedChildren !== undefined
    ) {
      const today = new Date().toISOString().split('T')[0];
      const newAssignedChildren = normalizedRuleConfig.assignedChildren || [];

      if (newAssignedChildren.length === 1) {
        // Single child assignment - update or create today's pending assignment
        const updateResult = await db.query(
          `UPDATE task_assignments
           SET child_id = $1
           WHERE task_id = $2
             AND date = $3
             AND status = 'pending'
           RETURNING id`,
          [newAssignedChildren[0], taskId, today],
        );

        // If no assignment exists for today, create one
        if (updateResult.rowCount === 0) {
          await db.query(
            `INSERT INTO task_assignments (household_id, task_id, child_id, date, status)
             VALUES ($1, $2, $3, $4, 'pending')
             ON CONFLICT (task_id, child_id, date) WHERE child_id IS NOT NULL DO NOTHING`,
            [householdId, taskId, newAssignedChildren[0], today],
          );
        }
      } else if (newAssignedChildren.length === 0) {
        // No children assigned - set child_id to null for today's pending assignment
        await db.query(
          `UPDATE task_assignments
           SET child_id = NULL
           WHERE task_id = $1
             AND date = $2
             AND status = 'pending'`,
          [taskId, today],
        );
      }
      // For multiple children (rotation), leave existing assignments unchanged
      // as the rotation logic is handled by the assignment generator
    }

    if (dueDayChanged) {
      // Also makes later weeks again, so a changed rotation is covered too
      await moveWeeklyDueDay(householdId, taskId, normalizedRuleConfig?.dueDay ?? 0);
    } else if (rotationNeedsRegenerating) {
      await regenerateRotationFromNextWeek(householdId, taskId);
    } else if (rhythmNeedsRegenerating) {
      await regenerateRhythm(
        householdId,
        taskId,
        task.rule_type,
        normalizedRuleConfig ?? undefined,
      );
    }

    const saved = await loadTaskSubtasks(db, [taskId]);
    return reply.send(mapTaskRowToTask(task, saved.get(taskId)));
  } catch (error) {
    // Handle Zod validation errors
    if (error instanceof z.ZodError) {
      return handleZodError(error, reply);
    }

    request.log.error(error, 'Failed to update task');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to update task',
    });
  }
}

const bulkDeleteBodySchema = z.object({
  taskIds: z.array(z.string().uuid()).min(1).max(200),
});

/** Today's date (YYYY-MM-DD) in the household time zone, as the scheduler counts it */
function todayIso(): string {
  return todayInTimeZone(new Date()).toISOString().slice(0, 10);
}

/**
 * Soft delete templates of one household and take their not-done chores off the list, today's
 * and earlier days', in one transaction, so «forsvinner for hele familien» is true and «Forfalt»
 * agrees. Done rows stay: points and history do not change. Repeating it is harmless: a task that
 * is already switched off counts as deleted, so a retry, or a second parent deleting at the same
 * time, never reports it as a failure. Returns the ids that are deleted.
 */
async function softDeleteTasks(householdId: string, taskIds: string[]): Promise<string[]> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<{ id: string }>(
      `UPDATE tasks SET active = false, updated_at = NOW()
       WHERE household_id = $1 AND id = ANY($2::uuid[])
       RETURNING id`,
      [householdId, taskIds],
    );
    const deleted = result.rows.map((r) => r.id);
    if (deleted.length > 0) await clearOpenRows(client, householdId, deleted);
    await client.query('COMMIT');
    return deleted;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function clearOpenRows(
  client: PoolClient,
  householdId: string,
  taskIds: string[],
): Promise<void> {
  await client.query(
    `DELETE FROM task_assignments
     WHERE household_id = $1 AND task_id = ANY($2::uuid[])
       AND date <= $3 AND status <> 'completed'`,
    [householdId, taskIds, todayIso()],
  );
}

async function bulkDeleteTasks(
  request: FastifyRequest<{ Params: { householdId: string }; Body: { taskIds: string[] } }>,
  reply: FastifyReply,
) {
  try {
    const { householdId } = validateParams(householdIdParamSchema, request);
    const { taskIds } = validateRequest(bulkDeleteBodySchema, request.body);
    const unique = [...new Set(taskIds)];

    const deleted = await softDeleteTasks(householdId, unique);
    const failed = unique
      .filter((id) => !deleted.includes(id))
      .map((taskId) => ({ taskId, reason: 'not_found' as const }));
    return reply.send({ deleted, failed });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return handleZodError(error, reply);
    }
    request.log.error(error, 'Failed to bulk delete tasks');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to delete tasks',
    });
  }
}

/**
 * DELETE /api/households/:householdId/tasks/:taskId - Soft delete task
 * Requires parent or admin role
 * Sets active=false instead of deleting record
 */
async function deleteTask(request: FastifyRequest<{ Params: TaskParams }>, reply: FastifyReply) {
  try {
    // Validate params with Zod schema
    const { householdId, taskId } = validateParams(householdTaskParamsSchema, request);

    const deleted = await softDeleteTasks(householdId, [taskId]);

    if (deleted.length === 0) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: 'Task not found in this household',
      });
    }

    return reply.send({
      success: true,
      message: 'Task deleted successfully',
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return handleZodError(error, reply);
    }
    request.log.error(error, 'Failed to delete task');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to delete task',
    });
  }
}

/**
 * Register task routes
 */
export default async function taskRoutes(server: FastifyInstance) {
  // OpenAPI schemas from Zod
  const ParamsSchema = z.object({ householdId: z.string().uuid() });
  const TaskParamsSchema = z.object({
    householdId: z.string().uuid(),
    taskId: z.string().uuid(),
  });
  const QuerySchema = z.object({
    active: z.enum(['true', 'false']).optional(),
    page: z.string().optional().describe('Page number (1-indexed, default: 1)'),
    pageSize: z.string().optional().describe('Items per page (max 100, default: 20)'),
    sortBy: z
      .enum(['name', 'points', 'createdAt', 'updatedAt'])
      .optional()
      .describe('Field to sort by'),
    sortOrder: z.enum(['asc', 'desc']).optional().describe('Sort direction (default: desc)'),
  });

  // List tasks (member access)
  server.get('/api/households/:householdId/tasks', {
    schema: stripResponseValidation({
      summary: 'List all task templates for household',
      description: 'Get all task templates with pagination, optionally filtered by active status',
      tags: ['tasks'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(ParamsSchema),
      querystring: zodToOpenAPI(QuerySchema),
      response: {
        200: zodToOpenAPI(
          z.object({
            tasks: z.array(TaskSchema),
            pagination: PaginationMetaSchema,
          }),
          {
            description: 'Paginated list of task templates',
          },
        ),
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership],
    handler: listTasks,
  });

  // Get task details (member access)
  server.get('/api/households/:householdId/tasks/:taskId', {
    schema: stripResponseValidation({
      summary: 'Get task template details',
      description: 'Get a single task template by ID',
      tags: ['tasks'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(TaskParamsSchema),
      response: {
        200: zodToOpenAPI(TaskSchema),
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.NotFound,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership],
    handler: getTask,
  });

  // Create task (parent/admin access)
  server.post('/api/households/:householdId/tasks', {
    schema: stripResponseValidation({
      summary: 'Create new task template',
      description: 'Create a task template with assignment rules',
      tags: ['tasks'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(ParamsSchema),
      body: zodToOpenAPI(CreateTaskRequestSchema),
      response: {
        201: zodToOpenAPI(TaskSchema, { description: 'Task created successfully' }),
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership, requireHouseholdParent],
    handler: createTask,
  });

  // Update task (parent/admin access)
  server.put('/api/households/:householdId/tasks/:taskId', {
    schema: stripResponseValidation({
      summary: 'Update task template',
      description: 'Update task template properties',
      tags: ['tasks'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(TaskParamsSchema),
      body: zodToOpenAPI(UpdateTaskRequestSchema),
      response: {
        200: zodToOpenAPI(TaskSchema, { description: 'Task updated successfully' }),
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.NotFound,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership, requireHouseholdParent],
    handler: updateTask,
  });

  // Delete task (parent/admin access)
  server.delete('/api/households/:householdId/tasks/:taskId', {
    schema: stripResponseValidation({
      summary: 'Delete task template',
      description: 'Soft delete a task template (sets active to false)',
      tags: ['tasks'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(TaskParamsSchema),
      response: {
        200: {
          description: 'Task deleted successfully',
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
          },
        },
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.NotFound,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership, requireHouseholdParent],
    handler: deleteTask,
  });

  // Delete several tasks at once (parent/admin access, ST-1402)
  server.post('/api/households/:householdId/tasks/bulk-delete', {
    schema: stripResponseValidation({
      summary: 'Delete several task templates',
      description:
        "Soft delete task templates in one transaction; also removes today's not-done chores of them",
      tags: ['tasks'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(ParamsSchema),
      body: zodToOpenAPI(bulkDeleteBodySchema),
      response: {
        200: zodToOpenAPI(
          z.object({
            deleted: z.array(z.string().uuid()),
            failed: z.array(z.object({ taskId: z.string(), reason: z.literal('not_found') })),
          }),
        ),
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership, requireHouseholdParent],
    handler: bulkDeleteTasks,
  });
}
