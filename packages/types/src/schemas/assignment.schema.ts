/**
 * Assignment Schema - Task assignments to children
 */
import { z } from '../generators/openapi.generator.js';
import { TaskRuleTypeSchema } from './task.schema.js';
import { AssignmentSubtaskSchema } from './subtask.schema.js';

/**
 * Assignment Status
 */
// ST-4043: 'skipped' = a parent removed this occurrence («Fjern»); the lists leave it out
export const AssignmentStatusSchema = z.enum(['pending', 'completed', 'skipped']);

export type AssignmentStatus = z.infer<typeof AssignmentStatusSchema>;

/**
 * Base Assignment Schema
 * Represents a task assignment to a child on a specific date
 */
export const AssignmentSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string().uuid(),
  title: z.string().min(1).max(255),
  description: z.string().nullable(),
  ruleType: TaskRuleTypeSchema,
  childId: z.string().uuid().nullable(),
  childName: z.string().nullable(),
  // ST-3442: the chore belongs to a parent's adult profile (no points)
  childIsAdult: z.boolean().optional(),
  date: z.string().date(),
  // ST-3467: last day of an every-other-week or monthly chore's 7 days («Frist»); null for others
  dueDate: z.string().date().nullable().optional(),
  status: AssignmentStatusSchema,
  completedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  // Points the chore is worth (tasks.points), shown on the chore card (ST-777)
  points: z.number().int().nonnegative().optional(),
  // Sub-tasks in order, with what the child did (ST-2074); absent or [] = a normal chore
  subtasks: z.array(AssignmentSubtaskSchema).optional(),
  // When the child sent the chore to a parent with sub-tasks not all done (ST-2074)
  submittedAt: z.string().datetime().nullable().optional(),
  // ST-3957 «Alle kan ta den»: who did it when not the one whose turn it was
  doneByName: z.string().nullable().optional(),
  // ST-3957: the viewing adult's own +N/-N on the chore, when they are in its rotation
  takeCounter: z.number().int().nullable().optional(),
});

/**
 * Assignment type inferred from schema
 */
export type Assignment = z.infer<typeof AssignmentSchema>;

/** POST /api/assignments/:id/skip (ST-4043) */
export const SkipAssignmentResponseSchema = z.object({
  id: z.string().uuid(),
  status: z.literal('skipped'),
  skippedBy: z.string().uuid().nullable(),
  skippedAt: z.string().datetime(),
});

export type SkipAssignmentResponse = z.infer<typeof SkipAssignmentResponseSchema>;

/** POST /api/assignments/:id/unskip (ST-4043): open again; a past date reads «Forfalt» */
export const UnskipAssignmentResponseSchema = z.object({
  id: z.string().uuid(),
  status: z.literal('pending'),
  date: z.string().date(),
});

export type UnskipAssignmentResponse = z.infer<typeof UnskipAssignmentResponseSchema>;

/** One row of «Fjernet denne uken» (ST-4043) */
export const SkippedAssignmentSchema = z.object({
  id: z.string().uuid(),
  taskId: z.string().uuid(),
  title: z.string(),
  childId: z.string().uuid().nullable(),
  childName: z.string().nullable(),
  date: z.string().date(),
  skippedAt: z.string().datetime(),
  skippedBy: z.string().uuid().nullable(),
  skippedByName: z.string().nullable(),
});

export type SkippedAssignment = z.infer<typeof SkippedAssignmentSchema>;

/** GET /api/households/:householdId/assignments/skipped: removed in the last 7 days, newest first */
export const SkippedAssignmentsResponseSchema = z.object({
  skipped: z.array(SkippedAssignmentSchema),
});

export type SkippedAssignmentsResponse = z.infer<typeof SkippedAssignmentsResponseSchema>;

/**
 * Assignment Filters Schema
 * Query parameters for filtering assignments
 */
export const AssignmentFiltersSchema = z.object({
  date: z.string().date().optional(),
  childId: z.string().uuid().optional(),
  status: AssignmentStatusSchema.optional(),
  startDate: z.string().date().optional(),
  endDate: z.string().date().optional(),
  // How many days from `date` the list covers; the API defaults to 7 (ST-777)
  days: z.number().int().positive().max(30).optional(),
});

export type AssignmentFilters = z.infer<typeof AssignmentFiltersSchema>;

/**
 * Request Schemas
 */

/**
 * Complete Assignment Request
 * Used when marking an assignment as complete
 */
export const CompleteAssignmentRequestSchema = z.object({
  completedAt: z.string().datetime().optional(),
});

export type CompleteAssignmentRequest = z.infer<typeof CompleteAssignmentRequestSchema>;

/**
 * Reassign Task Request
 * Used when reassigning a task to a different child
 */
export const ReassignTaskRequestSchema = z.object({
  childId: z.string().uuid(),
});

export type ReassignTaskRequest = z.infer<typeof ReassignTaskRequestSchema>;

/**
 * Create Manual Assignment Request
 * Used when manually assigning a task to a child for a specific date
 */
export const CreateManualAssignmentRequestSchema = z.object({
  taskId: z.string().uuid(),
  childId: z.string().uuid().nullable(),
  date: z.string().date(),
});

export type CreateManualAssignmentRequest = z.infer<typeof CreateManualAssignmentRequestSchema>;

/**
 * Assignment with Points Response
 * Extended assignment info including points earned
 */
export const AssignmentWithPointsSchema = AssignmentSchema.extend({
  points: z.number().int().nonnegative().optional(),
});

export type AssignmentWithPoints = z.infer<typeof AssignmentWithPointsSchema>;

/**
 * How long a child (or parent) can take back a "done" tap, in seconds (ST-777)
 */
export const UNDO_COMPLETE_SECONDS = 300;

/**
 * Uncomplete Assignment Response
 * POST /api/assignments/:assignmentId/uncomplete puts a completed chore back to pending
 */
export const UncompleteAssignmentResponseSchema = z.object({
  taskAssignment: z.object({
    id: z.string().uuid(),
    status: z.literal('pending'),
    completedAt: z.null(),
  }),
  pointsRemoved: z.number().int().nonnegative(),
});

export type UncompleteAssignmentResponse = z.infer<typeof UncompleteAssignmentResponseSchema>;
