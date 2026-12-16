/**
 * Task Schema - Task templates and rules
 */
import { z } from '../generators/openapi.generator.js';
import { MAX_SUBTASKS, SubtaskInputSchema, SubtaskSchema } from './subtask.schema.js';

/**
 * Task Rule Types
 * Defines how tasks are assigned to children
 */
export const TaskRuleTypeSchema = z.enum([
  'daily',
  'repeating',
  'weekly_rotation',
  'single',
  'next_in_line',
  'monthly',
]);

export type TaskRuleType = z.infer<typeof TaskRuleTypeSchema>;

/**
 * Task Rule Configuration
 * Additional configuration for task rules
 */
export const TaskRuleConfigSchema = z
  .object({
    // For weekly_rotation: odd_even_week or alternating
    rotationType: z.enum(['odd_even_week', 'alternating']).optional(),

    // For repeating: days of week (0=Sunday, 6=Saturday)
    repeatDays: z.array(z.number().int().min(0).max(6)).optional(),

    // For weekly_rotation, single and next_in_line: children assigned to the task
    // (for next_in_line in turn order)
    assignedChildren: z.array(z.string().uuid()).optional(),

    // For alternating weekly_rotation: Monday (YYYY-MM-DD) of the week assignedChildren[0]
    // has the chore. Set by the server; the order runs round the list from there.
    rotationStart: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),

    // For weekly_rotation: the day of the week the chore is due (0=Sunday, 6=Saturday).
    // Missing means Sunday (ST-2143).
    dueDay: z.number().int().min(0).max(6).optional(),

    // For repeating: 1 = every week (also when missing), 2 = every other week (ST-3467)
    intervalWeeks: z.number().int().min(1).max(2).optional(),

    // For repeating every other week: Monday (YYYY-MM-DD) of the first week with the chore
    startWeek: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
      .optional(),

    // For monthly: the date (1-31); a shorter month uses its last day (ST-3467)
    dayOfMonth: z.number().int().min(1).max(31).optional(),

    // For monthly: the month (YYYY-MM) the first in assignedChildren has the chore. Set by the server.
    startMonth: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .optional(),

    // «Alle kan ta den» (ST-3957): anyone in assignedChildren may do the open turn.
    // Only for chores that go round (weekly_rotation, next_in_line, repeating/monthly with
    // several children). Missing means off.
    anyoneCanTake: z.boolean().optional(),

    // «Alle kan ta den»: when each child entered the +N/-N count (ISO time). Set by the server
    // when a child is added while the switch is on; a child without one counts from
    // tasks.takeCountSince.
    takeJoinedAt: z.record(z.string().uuid(), z.string().datetime()).optional(),

    // For single tasks: optional deadline
    deadline: z.string().datetime().optional(),
  })
  .nullable();

export type TaskRuleConfig = z.infer<typeof TaskRuleConfigSchema>;

/**
 * Base Task Schema
 * Represents a task template in a household
 */
export const TaskSchema = z.object({
  id: z.string().uuid(),
  householdId: z.string().uuid(),
  name: z.string().min(1).max(255),
  description: z.string().nullable(),
  points: z.number().int().min(0).max(20000), // up to 1000 each, or the sum of up to 20 sub-tasks
  ruleType: TaskRuleTypeSchema,
  ruleConfig: TaskRuleConfigSchema,
  deadline: z.string().datetime().nullable().optional(),
  // For next_in_line: code in the chore's QR/NFC link https://home.st44.no/s/<code>
  scanCode: z.string().nullable().optional(),
  subtasks: z.array(SubtaskSchema).optional(),
  active: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

/**
 * Task type inferred from schema
 */
export type Task = z.infer<typeof TaskSchema>;

/**
 * Request Schemas
 */

/**
 * Create Task Request
 * Used when creating a new task template
 */
export const CreateTaskRequestSchema = z.object({
  name: z.string().min(1).max(255).trim(),
  description: z.string().optional(),
  points: z.number().int().min(0).max(1000).default(10),
  ruleType: TaskRuleTypeSchema,
  ruleConfig: TaskRuleConfigSchema.optional(),
  subtasks: z.array(SubtaskInputSchema).max(MAX_SUBTASKS).optional(),
});

export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;

/**
 * Update Task Request
 * Used for updating task template (partial update)
 */
export const UpdateTaskRequestSchema = z.object({
  name: z.string().min(1).max(255).trim().optional(),
  description: z.string().nullable().optional(),
  points: z.number().int().min(0).max(1000).optional(),
  ruleType: TaskRuleTypeSchema.optional(),
  ruleConfig: TaskRuleConfigSchema.optional(),
  active: z.boolean().optional(),
  subtasks: z.array(SubtaskInputSchema).max(MAX_SUBTASKS).optional(),
});

export type UpdateTaskRequest = z.infer<typeof UpdateTaskRequestSchema>;

/**
 * Generate Assignments Request
 * Used when triggering assignment generation
 */
export const GenerateAssignmentsRequestSchema = z.object({
  startDate: z.string().date().optional(),
  endDate: z.string().date().optional(),
});

export type GenerateAssignmentsRequest = z.infer<typeof GenerateAssignmentsRequestSchema>;

/**
 * Task Candidate Schema
 * Represents a child who is eligible to accept a single task
 */
export const TaskCandidateSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string().uuid(),
  childId: z.string().uuid(),
  householdId: z.string().uuid(),
  createdAt: z.string().datetime(),
});

export type TaskCandidate = z.infer<typeof TaskCandidateSchema>;

/**
 * Task Response Schema
 * Represents a child's response to a single task (accept/decline)
 */
export const TaskResponseSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string().uuid(),
  childId: z.string().uuid(),
  householdId: z.string().uuid(),
  response: z.enum(['accepted', 'declined']),
  respondedAt: z.string().datetime(),
});

export type TaskResponse = z.infer<typeof TaskResponseSchema>;

/**
 * Available Single Task Schema
 * Enriched task data showing availability status to a child
 */
export const AvailableSingleTaskSchema = TaskSchema.extend({
  candidateCount: z.number().int().min(0),
  declineCount: z.number().int().min(0),
  hasDeadline: z.boolean(),
  daysUntilDeadline: z.number().int().nullable(),
});

export type AvailableSingleTask = z.infer<typeof AvailableSingleTaskSchema>;
