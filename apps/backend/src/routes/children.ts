import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { db, pool } from '../database.js';
import { authenticateUser } from '../middleware/auth.js';
import {
  validateHouseholdMembership,
  requireHouseholdParent,
  requireHouseholdAdmin,
} from '../middleware/household-membership.js';
import {
  ChildSchema,
  CreateChildRequestSchema,
  UpdateChildRequestSchema,
  CreateChildUserAccountRequestSchema,
  AssignmentSubtaskSchema,
} from '@st44/types';
import { z, zodToOpenAPI, CommonErrors } from '@st44/types/generators';
import {
  handleZodError,
  validateRequest,
  validateParams,
  withTransaction,
} from '../utils/index.js';
import { householdChildParamsSchema } from '../schemas/validation.js';
import { stripResponseValidation } from '../schemas/common.js';
import { withAssignmentSubtasks } from '../services/subtasks.js';
import { WINDOW_DUE_DATE_SQL } from '../services/recurrence.js';
import { mayTakeTurn, takeRotation } from '../services/anyone-can-take.js';
import { loadTakeCounters } from './take-counters.js';
import bcrypt from 'bcrypt';

/**
 * Custom error for transaction validation failures
 * Used to trigger rollback and return specific HTTP responses
 */
class TransactionValidationError extends Error {
  constructor(
    public statusCode: number,
    public error: string,
    message: string,
  ) {
    super(message);
    this.name = 'TransactionValidationError';
  }
}

interface HouseholdParams {
  householdId: string;
}

interface ChildParams extends HouseholdParams {
  childId: string;
}

interface CreateChildRequest {
  Params: HouseholdParams;
  Body: {
    name: string;
    birthYear?: number;
  };
}

interface UpdateChildRequest {
  Params: ChildParams;
  Body: {
    name?: string;
    birthYear?: number | null;
  };
}

interface DeleteChildRequest {
  Params: ChildParams;
}

/**
 * GET /api/households/:householdId/children - List children in household
 * Returns all children ordered by name
 */
async function listChildren(
  request: FastifyRequest<{
    Params: HouseholdParams;
    Querystring: { includeAdults?: boolean | string };
  }>,
  reply: FastifyReply,
) {
  const { householdId } = request.params;
  // ST-3442: adult profiles (parents' own chores) only when asked for
  const includeAdults = String(request.query?.includeAdults) === 'true';

  try {
    const result = await db.query(
      `SELECT id, household_id, user_id, name, birth_year, is_adult, created_at, updated_at
       FROM children
       WHERE household_id = $1 AND ($2::boolean OR is_adult = FALSE)
       ORDER BY is_adult ASC, name ASC`,
      [householdId, includeAdults],
    );

    const children = result.rows.map((row) => ({
      id: row.id,
      householdId: row.household_id,
      userId: row.user_id,
      name: row.name,
      birthYear: row.birth_year,
      avatarUrl: null,
      isAdult: row.is_adult === true,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

    return reply.send({ children });
  } catch (error) {
    request.log.error(error, 'Failed to list children');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to retrieve children',
    });
  }
}

/**
 * POST /api/households/:householdId/children - Add child to household
 * Requires parent or admin role
 */
async function createChild(request: FastifyRequest<CreateChildRequest>, reply: FastifyReply) {
  const { householdId } = request.params;

  try {
    const validatedData = validateRequest(CreateChildRequestSchema, request.body);

    const result = await db.query(
      `INSERT INTO children (household_id, name, birth_year)
       VALUES ($1, $2, $3)
       RETURNING id, household_id, name, birth_year, created_at`,
      [householdId, validatedData.name, validatedData.birthYear],
    );

    const child = result.rows[0];

    return reply.status(201).send({
      id: child.id,
      householdId: child.household_id,
      name: child.name,
      birthYear: child.birth_year,
      avatarUrl: null,
      isAdult: child.is_adult === true,
      createdAt: child.created_at,
      updatedAt: child.created_at,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return handleZodError(error, reply);
    }
    request.log.error(error, 'Failed to create child');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to create child',
    });
  }
}

/**
 * PUT /api/households/:householdId/children/:id - Update child
 * Requires parent or admin role
 */
async function updateChild(request: FastifyRequest<UpdateChildRequest>, reply: FastifyReply) {
  const { householdId, childId: id } = request.params;

  try {
    const validatedData = validateRequest(UpdateChildRequestSchema, request.body);

    // Use COALESCE to preserve existing values when fields are not provided
    // This prevents data corruption from partial updates
    // birthYear: absent keeps the year, null clears it (age is optional, ST-1624)
    const result = await db.query(
      `UPDATE children
       SET
         name = COALESCE($1, name),
         birth_year = CASE WHEN $5::boolean THEN $2::integer ELSE birth_year END,
         updated_at = NOW()
       WHERE id = $3 AND household_id = $4 AND is_adult = FALSE
       RETURNING id, household_id, user_id, name, birth_year, is_adult, created_at, updated_at`,
      [
        validatedData.name ?? null,
        validatedData.birthYear ?? null,
        id,
        householdId,
        validatedData.birthYear !== undefined,
      ],
    );

    if (result.rows.length === 0) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: 'Child not found in this household',
      });
    }

    const child = result.rows[0];

    return reply.send({
      id: child.id,
      householdId: child.household_id,
      userId: child.user_id,
      name: child.name,
      birthYear: child.birth_year,
      avatarUrl: null,
      isAdult: child.is_adult === true,
      createdAt: child.created_at,
      updatedAt: child.updated_at,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return handleZodError(error, reply);
    }
    request.log.error(error, 'Failed to update child');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to update child',
    });
  }
}

/**
 * GET /api/households/:householdId/children/:childId - Get single child
 * Returns child details including userId
 */
async function getChild(request: FastifyRequest<{ Params: ChildParams }>, reply: FastifyReply) {
  const { householdId, childId } = request.params;

  try {
    const result = await db.query(
      `SELECT id, household_id, user_id, name, birth_year, is_adult, created_at, updated_at
       FROM children
       WHERE id = $1 AND household_id = $2`,
      [childId, householdId],
    );

    if (result.rows.length === 0) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: 'Child not found in this household',
      });
    }

    const child = result.rows[0];

    return reply.send({
      id: child.id,
      householdId: child.household_id,
      userId: child.user_id,
      name: child.name,
      birthYear: child.birth_year,
      avatarUrl: null,
      isAdult: child.is_adult === true,
      createdAt: child.created_at,
      updatedAt: child.updated_at,
    });
  } catch (error) {
    request.log.error(error, 'Failed to get child');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to retrieve child',
    });
  }
}

/**
 * DELETE /api/households/:householdId/children/:id - Remove child
 * Requires admin role
 */
async function deleteChild(request: FastifyRequest<DeleteChildRequest>, reply: FastifyReply) {
  try {
    // Validate params with Zod schema
    const { householdId, childId } = validateParams(householdChildParamsSchema, request);

    const result = await db.query(
      `DELETE FROM children
       WHERE id = $1 AND household_id = $2 AND is_adult = FALSE
       RETURNING id`,
      [childId, householdId],
    );

    if (result.rows.length === 0) {
      return reply.status(404).send({
        statusCode: 404,
        error: 'Not Found',
        message: 'Child not found in this household',
      });
    }

    return reply.status(204).send();
  } catch (error) {
    if (error instanceof z.ZodError) {
      return handleZodError(error, reply);
    }
    request.log.error(error, 'Failed to delete child');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to delete child',
    });
  }
}

interface CreateChildUserAccountRequest {
  Params: ChildParams;
  Body: {
    email: string;
    password: string;
  };
}

/**
 * POST /api/households/:householdId/children/:childId/create-account - Create user account for child
 * Requires parent or admin role
 * Creates user with hashed password and links to child profile
 */
async function createChildUserAccount(
  request: FastifyRequest<CreateChildUserAccountRequest>,
  reply: FastifyReply,
) {
  const { householdId, childId } = request.params;
  const { email, password } = request.body;

  // Validate request body
  try {
    CreateChildUserAccountRequestSchema.parse({ childId, email, password });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return handleZodError(error, reply);
    }
  }

  try {
    const userId = await withTransaction(pool, async (client) => {
      // 1. Check child exists and doesn't already have a user account
      const childResult = await client.query(
        `SELECT id, user_id, household_id, name
         FROM children
         WHERE id = $1 AND household_id = $2`,
        [childId, householdId],
      );

      if (childResult.rows.length === 0) {
        throw new TransactionValidationError(404, 'Not Found', 'Child not found in this household');
      }

      const child = childResult.rows[0];

      if (child.user_id) {
        throw new TransactionValidationError(
          400,
          'Bad Request',
          'Child already has a user account',
        );
      }

      // 2. Check email isn't already in use
      const emailCheckResult = await client.query('SELECT id FROM users WHERE email = $1', [email]);

      if (emailCheckResult.rows.length > 0) {
        throw new TransactionValidationError(400, 'Bad Request', 'Email already in use');
      }

      // 3. Hash password with bcrypt (10 rounds)
      const passwordHash = await bcrypt.hash(password, 10);

      // 4. Create user in users table
      const userResult = await client.query(
        'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
        [email, passwordHash],
      );

      const newUserId = userResult.rows[0].id;

      // 5. Add household_members entry with role='child' FIRST
      // (trigger requires this before linking user_id to children)
      await client.query(
        `INSERT INTO household_members (household_id, user_id, role)
         VALUES ($1, $2, 'child')`,
        [householdId, newUserId],
      );

      // 6. Link child to user by setting children.user_id
      await client.query('UPDATE children SET user_id = $1, updated_at = NOW() WHERE id = $2', [
        newUserId,
        childId,
      ]);

      return newUserId;
    });

    request.log.info({ childId, userId, email }, 'Child user account created successfully');

    return reply.status(201).send({
      success: true,
      userId,
      message: 'User account created successfully',
    });
  } catch (error) {
    if (error instanceof TransactionValidationError) {
      return reply.status(error.statusCode).send({
        statusCode: error.statusCode,
        error: error.error,
        message: error.message,
      });
    }
    request.log.error(error, 'Failed to create child user account');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to create user account',
    });
  }
}

interface MyTasksQuerystring {
  householdId?: string;
  date?: string;
  week?: boolean;
}

/**
 * GET /api/children/me/tasks - Get tasks for authenticated child user
 * Returns tasks for the child user (today's tasks by default)
 * Security: Only returns tasks for child linked to authenticated user
 */
async function getMyTasks(
  request: FastifyRequest<{ Querystring: MyTasksQuerystring }>,
  reply: FastifyReply,
) {
  const userId = request.user?.userId;
  if (!userId) {
    return reply.status(401).send({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Authentication required',
    });
  }

  // week: also this week's weekly chores due later than the date (ST-2143)
  const { householdId: householdIdParam, date, week = false } = request.query;
  const taskDate = date || new Date().toISOString().split('T')[0];

  try {
    // Step 1: Find child profile linked to authenticated user
    let householdId = householdIdParam;

    if (!householdId) {
      // Get the user's current household (first one with 'child' role)
      const membershipResult = await db.query(
        `SELECT household_id
         FROM household_members
         WHERE user_id = $1 AND role = 'child'
         LIMIT 1`,
        [userId],
      );

      if (membershipResult.rows.length === 0) {
        return reply.status(403).send({
          error: 'Forbidden',
          message: 'User is not a child in any household',
        });
      }

      householdId = membershipResult.rows[0].household_id;
    } else {
      // Verify user has 'child' role in specified household
      const membershipResult = await db.query(
        `SELECT id
         FROM household_members
         WHERE user_id = $1 AND household_id = $2 AND role = 'child'`,
        [userId, householdId],
      );

      if (membershipResult.rows.length === 0) {
        return reply.status(403).send({
          error: 'Forbidden',
          message: 'User is not a child in this household',
        });
      }
    }

    // Step 2: Get child profile using user_id column (added in migration 022)
    // SECURITY: This ensures child can only access their own tasks
    const childResult = await db.query(
      `SELECT id, name, household_id
       FROM children
       WHERE user_id = $1 AND household_id = $2 AND is_adult = FALSE`,
      [userId, householdId],
    );

    if (childResult.rows.length === 0) {
      return reply.status(404).send({
        error: 'Not Found',
        message: 'Child profile not found',
      });
    }

    const child = childResult.rows[0];
    const childId = child.id;
    const childName = child.name;

    // Step 3: Query task assignments for this child and date
    // SECURITY: the child's own rows, and (ST-3957) the open turns of chores with «Alle kan ta
    // den» where the child is in the rotation
    const tasksResult = await db.query(
      `SELECT
        ta.id,
        ta.task_id,
        ta.child_id,
        c.name AS turn_child_name,
        COALESCE(ta.completed_by, ta.child_id) AS done_by,
        cb.name AS done_by_name,
        t.name as task_name,
        t.description as task_description,
        t.points,
        t.rule_type,
        t.rule_config,
        ta.date::text as date,
        ${WINDOW_DUE_DATE_SQL} AS due_date,
        ta.status,
        ta.submitted_at,
        tc.completed_at,
        (SELECT SUM(e.points_earned) FROM task_completions e WHERE e.task_assignment_id = ta.id)::int AS points_earned
       FROM task_assignments ta
       JOIN tasks t ON ta.task_id = t.id
       JOIN children c ON c.id = ta.child_id
       LEFT JOIN children cb ON cb.id = COALESCE(ta.completed_by, ta.child_id)
       LEFT JOIN task_completions tc ON ta.id = tc.task_assignment_id
       WHERE (
           ta.child_id = $1
           OR (t.rule_config->>'anyoneCanTake' = 'true'
               AND t.rule_config->'assignedChildren' ? $1::text)
         )
         AND ta.household_id = $2
         AND (
           ta.date = $3
           OR ($4 AND t.rule_type = 'weekly_rotation' AND ta.date > $3
               AND ta.date <= $3::date + (7 - EXTRACT(ISODOW FROM $3::date))::int)
           -- ST-3467: an every-other-week or monthly chore stays open for 7 days
           OR ($4 AND ta.date < $3 AND ta.date >= $3::date - 6 AND ${WINDOW_DUE_DATE_SQL} IS NOT NULL
               AND (ta.status = 'pending' OR tc.completed_at::date = $3::date))
         )
         AND NOT (t.rule_type = 'next_in_line' AND ta.status = 'pending') AND ta.status <> 'skipped'
       ORDER BY t.name ASC`,
      [childId, householdId, taskDate, week],
    );
    // Someone else's turn only when the chore really lets the child take it
    const rows = tasksResult.rows.filter(
      (row) =>
        row.child_id === childId ||
        mayTakeTurn(row.rule_type, row.rule_config, row.child_id, childId),
    );
    const takeTaskIds = [
      ...new Set(
        rows
          .filter((row) => takeRotation(row.rule_type, row.rule_config).length > 0)
          .map((row) => row.task_id),
      ),
    ];
    const takeCounters = await loadTakeCounters(db, child.household_id, takeTaskIds);

    const tasks = rows.map((row) => {
      const counters = takeCounters.get(row.task_id);
      const doneByOther = row.status === 'completed' && row.done_by !== childId;
      return {
        id: row.id,
        // ST-3957: the chore, so «Hvem ligger foran?» can load everyone's counter
        taskId: row.task_id,
        taskName: row.task_name,
        taskDescription: row.task_description,
        points: row.points,
        ruleType: row.rule_type,
        date: row.date,
        dueDate: row.due_date ?? null,
        status: row.status,
        completedAt: row.completed_at ? row.completed_at.toISOString() : null,
        submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
        // ST-3957 «Alle kan ta den»: someone else's turn the child may take, whose turn it is,
        // who did it when not the child, and the child's own +N/-N on the chore
        takeOpen: row.child_id !== childId,
        turnChildName: row.child_id !== childId ? row.turn_child_name : null,
        doneByName: doneByOther ? (row.done_by_name ?? null) : null,
        takeCounter: counters
          ? (counters.rows.find((counter) => counter.childId === childId)?.counter ?? 0)
          : null,
      };
    });

    // Step 4: Calculate points: a chore counts for the one who did it, else for whose turn it is (ST-3971)
    const totalPoints = rows
      .filter((row) => row.done_by === childId)
      .reduce((sum, row) => sum + row.points, 0);
    // The points the child really got: a part-approved chore earns less than its full points (ST-2104)
    const completedPoints = rows
      .filter((row) => row.status === 'completed' && row.done_by === childId)
      .reduce((sum, row) => sum + (row.points_earned ?? row.points), 0);

    // ST-3442: the household's adults' chores for the same day, read-only for the child
    const adultTasksResult = await db.query(
      `SELECT ta.id, t.name AS title, c.name AS child_name, ta.date::text AS date, ta.status
       FROM task_assignments ta
       JOIN tasks t ON ta.task_id = t.id
       JOIN children c ON c.id = ta.child_id
       WHERE ta.household_id = $1
         AND c.is_adult = TRUE
         AND ta.date = $2
         AND NOT (t.rule_type = 'next_in_line' AND ta.status = 'pending') AND ta.status <> 'skipped'
       ORDER BY c.name ASC, t.name ASC`,
      [householdId, taskDate],
    );
    const adultTasks = adultTasksResult.rows.map((row) => ({
      id: row.id,
      title: row.title,
      childName: row.child_name,
      date: row.date,
      status: row.status,
    }));

    return reply.send({
      tasks: await withAssignmentSubtasks(db, tasks),
      totalPointsToday: totalPoints,
      completedPoints,
      childName,
      adultTasks,
    });
  } catch (error) {
    request.log.error(error, 'Failed to get my tasks');
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Failed to retrieve tasks',
    });
  }
}

/**
 * Register children routes
 */
export default async function childrenRoutes(server: FastifyInstance) {
  // Get my tasks (child access)
  // Define local param schemas
  const HouseholdParamsSchema = z.object({
    householdId: z.string().uuid(),
  });

  const ChildParamsSchema = z.object({
    householdId: z.string().uuid(),
    childId: z.string().uuid(),
  });

  const TaskQuerySchema = z.object({
    householdId: z.string().uuid().optional(),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    status: z.enum(['pending', 'completed']).optional(),
    week: z.boolean().optional(),
  });

  // Schema for child's task assignment response
  const ChildTaskAssignmentSchema = z.object({
    id: z.string().uuid(),
    taskId: z.string().uuid(),
    taskName: z.string(),
    taskDescription: z.string().nullable(),
    points: z.number(),
    ruleType: z.string(),
    date: z.string(),
    dueDate: z.string().nullable(),
    status: z.enum(['pending', 'completed', 'overdue']),
    completedAt: z.string().nullable(),
    // Chores with sub-tasks (ST-2074)
    subtasks: z.array(AssignmentSubtaskSchema),
    submittedAt: z.string().nullable(),
    // ST-3957 «Alle kan ta den»
    takeOpen: z.boolean(),
    turnChildName: z.string().nullable(),
    doneByName: z.string().nullable(),
    takeCounter: z.number().nullable(),
  });

  const MyTasksResponseSchema = z.object({
    tasks: z.array(ChildTaskAssignmentSchema),
    totalPointsToday: z.number(),
    completedPoints: z.number(),
    childName: z.string(),
    // ST-3442: the household's adults' chores today, read-only
    adultTasks: z.array(
      z.object({
        id: z.string().uuid(),
        title: z.string(),
        childName: z.string(),
        date: z.string(),
        status: z.string(),
      }),
    ),
  });

  const ListChildrenQuerySchema = z.object({
    includeAdults: z.boolean().optional(),
  });

  // Get my tasks (for logged-in children)
  // Primary endpoint: /api/children/me/tasks (used by frontend)
  server.get('/api/children/me/tasks', {
    schema: stripResponseValidation({
      summary: 'Get tasks for logged-in child',
      description: 'Returns tasks assigned to the authenticated child user',
      tags: ['children'],
      security: [{ bearerAuth: [] }],
      querystring: zodToOpenAPI(TaskQuerySchema),
      response: {
        200: zodToOpenAPI(MyTasksResponseSchema),
        ...CommonErrors.Unauthorized,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser],
    handler: getMyTasks,
  });

  // Legacy alias: /api/children/my-tasks (for backward compatibility)
  server.get('/api/children/my-tasks', {
    schema: stripResponseValidation({
      summary: 'Get tasks for logged-in child (legacy)',
      description: 'Legacy endpoint - use /api/children/me/tasks instead',
      tags: ['children'],
      security: [{ bearerAuth: [] }],
      querystring: zodToOpenAPI(TaskQuerySchema),
      response: {
        200: zodToOpenAPI(MyTasksResponseSchema),
        ...CommonErrors.Unauthorized,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser],
    handler: getMyTasks,
  });

  // List children (member access)
  server.get('/api/households/:householdId/children', {
    schema: stripResponseValidation({
      summary: 'List children in household',
      description: 'Returns all children in the specified household',
      tags: ['children'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(HouseholdParamsSchema),
      querystring: zodToOpenAPI(ListChildrenQuerySchema),
      response: {
        200: zodToOpenAPI(
          z.object({
            children: z.array(ChildSchema),
          }),
        ),
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.NotFound,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership],
    handler: listChildren,
  });

  // Get single child (member access)
  server.get('/api/households/:householdId/children/:childId', {
    schema: stripResponseValidation({
      summary: 'Get child details',
      description: 'Returns details for a specific child',
      tags: ['children'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(ChildParamsSchema),
      response: {
        200: zodToOpenAPI(ChildSchema),
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.NotFound,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership],
    handler: getChild,
  });

  // Create child (parent/admin access)
  server.post('/api/households/:householdId/children', {
    schema: stripResponseValidation({
      summary: 'Create new child',
      description: 'Creates a new child in the household (parent/admin only)',
      tags: ['children'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(HouseholdParamsSchema),
      body: zodToOpenAPI(CreateChildRequestSchema),
      response: {
        201: zodToOpenAPI(ChildSchema),
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.NotFound,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership, requireHouseholdParent],
    handler: createChild,
  });

  // Update child (parent/admin access)
  // Authorization Rationale: Parents can edit child profiles because:
  // - Fixing typos in name/birthYear is a low-risk, reversible operation
  // - Common operation in family apps (parent manages their children's profiles)
  // - No destructive side effects (unlike deletion which cascades to tasks/rewards)
  server.put('/api/households/:householdId/children/:childId', {
    schema: stripResponseValidation({
      summary: 'Update child details',
      description: 'Updates child information (parent/admin only)',
      tags: ['children'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(ChildParamsSchema),
      body: zodToOpenAPI(UpdateChildRequestSchema),
      response: {
        200: zodToOpenAPI(ChildSchema),
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.NotFound,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership, requireHouseholdParent],
    handler: updateChild,
  });

  // Create child user account (parent/admin access)
  server.post('/api/households/:householdId/children/:childId/create-account', {
    schema: stripResponseValidation({
      summary: 'Create user account for child',
      description: 'Creates a user account for an existing child profile (parent/admin only)',
      tags: ['children'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(ChildParamsSchema),
      body: zodToOpenAPI(
        z.object({
          email: z.string().email(),
          password: z.string().min(8).max(128),
        }),
      ),
      response: {
        201: zodToOpenAPI(
          z.object({
            success: z.boolean(),
            userId: z.string().uuid(),
            message: z.string(),
          }),
        ),
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.NotFound,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership, requireHouseholdParent],
    handler: createChildUserAccount,
  });

  // Delete child (admin only)
  // Authorization Rationale: Only admins can delete children because:
  // - Deletion is permanent and irreversible
  // - Cascades to related data: task assignments, task completions, rewards, etc.
  // - High-risk operation that could lose historical data
  // - Protects against accidental deletions by non-admin parents
  // Note: Parents can edit children (see updateChild) but not delete them
  server.delete('/api/households/:householdId/children/:childId', {
    schema: stripResponseValidation({
      summary: 'Delete child',
      description: 'Permanently deletes a child from the household (admin only)',
      tags: ['children'],
      security: [{ bearerAuth: [] }],
      params: zodToOpenAPI(ChildParamsSchema),
      response: {
        204: {
          type: 'object',
          properties: {},
          required: [],
          description: 'Child deleted successfully',
        },
        ...CommonErrors.BadRequest,
        ...CommonErrors.Unauthorized,
        ...CommonErrors.Forbidden,
        ...CommonErrors.NotFound,
        ...CommonErrors.InternalServerError,
      },
    }),
    preHandler: [authenticateUser, validateHouseholdMembership, requireHouseholdAdmin],
    handler: deleteChild,
  });
}
