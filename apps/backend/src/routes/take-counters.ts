import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Pool, PoolClient } from 'pg';
import { pool } from '../database.js';
import { authenticateUser } from '../middleware/auth.js';
import {
  validateHouseholdMembership,
  requireHouseholdParent,
} from '../middleware/household-membership.js';
import { takeRotation } from '../services/anyone-can-take.js';
import { computeTakeCounters } from '../services/take-counter.js';

/**
 * «Alle kan ta den» (ST-3957): the +N/-N counter of a chore that anyone in the rotation may do,
 * and the parent's «Nullstill tellerne».
 */

const taskParams = z.object({ householdId: z.string().uuid(), taskId: z.string().uuid() });

export interface TakeCounters {
  taskId: string;
  since: string;
  total: number;
  rows: { childId: string; name: string; done: number; counter: number }[];
}

interface TakeTaskRow {
  id: string;
  rule_type: string;
  rule_config: { takeJoinedAt?: Record<string, string> } | null;
  take_count_since: Date | null;
}

/** The counters of each chore with «Alle kan ta den» among taskIds (others are left out) */
export async function loadTakeCounters(
  db: Pool | PoolClient,
  householdId: string,
  taskIds: string[],
): Promise<Map<string, TakeCounters>> {
  const counters = new Map<string, TakeCounters>();
  if (taskIds.length === 0) return counters;
  const tasks = await db.query<TakeTaskRow>(
    `SELECT id, rule_type, rule_config, take_count_since
     FROM tasks WHERE household_id = $1 AND id = ANY($2::uuid[])`,
    [householdId, taskIds],
  );
  const open = tasks.rows
    .map((task) => ({ task, rotation: takeRotation(task.rule_type, task.rule_config) }))
    .filter(({ rotation }) => rotation.length > 0);
  if (open.length === 0) return counters;

  const [completions, names] = await Promise.all([
    db.query<{ task_id: string; child_id: string; completed_at: Date }>(
      `SELECT ta.task_id, tc.child_id, tc.completed_at
       FROM task_completions tc
       JOIN task_assignments ta ON ta.id = tc.task_assignment_id
       JOIN tasks t ON t.id = ta.task_id
       WHERE ta.task_id = ANY($1::uuid[])
         AND tc.completed_at >= COALESCE(t.take_count_since, '-infinity'::timestamptz)`,
      [open.map(({ task }) => task.id)],
    ),
    db.query<{ id: string; name: string }>(
      'SELECT id, name FROM children WHERE household_id = $1 AND id = ANY($2::uuid[])',
      [householdId, [...new Set(open.flatMap(({ rotation }) => rotation))]],
    ),
  ]);
  const nameOf = new Map(names.rows.map((row) => [row.id, row.name]));

  for (const { task, rotation } of open) {
    const since = task.take_count_since ?? new Date(0);
    const joinedAt = task.rule_config?.takeJoinedAt ?? {};
    const result = computeTakeCounters(
      rotation.map((childId) => {
        const joined = joinedAt[childId] ? new Date(joinedAt[childId]) : since;
        return { childId, joinedAt: joined > since ? joined : since };
      }),
      completions.rows
        .filter((row) => row.task_id === task.id)
        .map((row) => ({ childId: row.child_id, completedAt: new Date(row.completed_at) })),
    );
    counters.set(task.id, {
      taskId: task.id,
      since: since.toISOString(),
      total: result.total,
      rows: result.rows.map((row) => ({ ...row, name: nameOf.get(row.childId) ?? '' })),
    });
  }
  return counters;
}

export default async function takeCounterRoutes(fastify: FastifyInstance) {
  /** Everyone's counter on one chore («Hvem ligger foran?»); children see it too */
  fastify.get<{ Params: { householdId: string; taskId: string } }>(
    '/api/households/:householdId/tasks/:taskId/take-counters',
    { preHandler: [authenticateUser, validateHouseholdMembership] },
    async (request, reply) => {
      const params = taskParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: 'Invalid task id' });
      const { householdId, taskId } = params.data;
      const counters = (await loadTakeCounters(pool, householdId, [taskId])).get(taskId);
      if (!counters) return reply.code(404).send({ error: 'The chore has no «Alle kan ta den»' });
      return reply.send(counters);
    },
  );

  /** «Nullstill tellerne»: everyone starts at 0 again; the turn and the history stay */
  fastify.post<{ Params: { householdId: string; taskId: string } }>(
    '/api/households/:householdId/tasks/:taskId/take-counters/reset',
    { preHandler: [authenticateUser, validateHouseholdMembership, requireHouseholdParent] },
    async (request, reply) => {
      const params = taskParams.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: 'Invalid task id' });
      const { householdId, taskId } = params.data;
      const result = await pool.query(
        `UPDATE tasks
         SET take_count_since = NOW(), rule_config = rule_config - 'takeJoinedAt', updated_at = NOW()
         WHERE id = $1 AND household_id = $2 AND rule_config->>'anyoneCanTake' = 'true'
         RETURNING id`,
        [taskId, householdId],
      );
      if (result.rows.length === 0) {
        return reply.code(404).send({ error: 'The chore has no «Alle kan ta den»' });
      }
      const counters = (await loadTakeCounters(pool, householdId, [taskId])).get(taskId);
      return reply.send(counters);
    },
  );
}
