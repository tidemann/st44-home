import { Injectable, signal, computed, inject } from '@angular/core';
import { Observable, from, map, tap, catchError, throwError } from 'rxjs';
import { ApiService } from './api.service';

// Import shared types from @st44/types
import type {
  Task,
  CreateTaskRequest,
  UpdateTaskRequest,
  Assignment,
  AssignmentFilters,
  PaginationMeta,
  AssignmentSubtask,
  SubtaskState,
  SkipAssignmentResponse,
  UnskipAssignmentResponse,
  SkippedAssignment,
  SkippedAssignmentsResponse,
} from '@st44/types';
import { summarizeSubtasks } from '@st44/types';

/**
 * Pagination options for list queries
 */
export interface PaginationOptions {
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

/**
 * Paginated response with items and pagination metadata
 */
export interface PaginatedTasksResponse {
  tasks: Task[];
  pagination: PaginationMeta;
}

export interface BulkDeleteResult {
  deleted: string[];
  failed: { taskId: string; reason: string }[];
}

/**
 * My task assignment response from /children/me/tasks endpoint
 */
export interface MyTaskAssignment {
  id: string;
  /** The chore (ST-3957): «Hvem ligger foran?» loads its counters */
  taskId?: string;
  taskName: string;
  taskDescription: string | null;
  points: number;
  /** Weekly chores read «Frist søndag» (ST-2143) */
  ruleType?: string;
  date: string;
  /** Last day of an every-other-week or monthly chore's 7 days (ST-3467); null for others */
  dueDate?: string | null;
  status: 'pending' | 'completed' | 'overdue';
  completedAt: string | null;
  // Sub-tasks with what the child did (ST-2074); [] for a normal chore
  subtasks?: AssignmentSubtask[];
  // Set when the child sent the chore to a parent with sub-tasks not all done
  submittedAt?: string | null;
  // «Alle kan ta den» (ST-3957): someone else's turn this child may take, and whose it is
  takeOpen?: boolean;
  turnChildName?: string | null;
  // Done by someone other than this child; null when the child did it or it is open
  doneByName?: string | null;
  // The child's own +N / −N; null when the chore has no «Alle kan ta den»
  takeCounter?: number | null;
}

/**
 * Response from /children/me/tasks endpoint
 */
export interface MyTasksResponse {
  tasks: MyTaskAssignment[];
  totalPointsToday: number;
  completedPoints: number;
  childName: string;
  /** The household's adults' chores today, read-only for the child (ST-3442) */
  adultTasks?: AdultTask[];
}

/** A parent's chore as a child sees it (ST-3442 drawing 3b) */
export interface AdultTask {
  id: string;
  title: string;
  childName: string;
  date: string;
  status: string;
}

/**
 * Service for managing task templates with signals-based state management
 *
 * This service provides:
 * - CRUD operations for task templates
 * - Reactive state management using signals
 * - Loading and error state tracking
 * - Computed signals for filtered task lists
 */
@Injectable({
  providedIn: 'root',
})
export class TaskService {
  private apiService = inject(ApiService);

  // Task templates state signals (private writable)
  private tasksSignal = signal<Task[]>([]);
  private loadingSignal = signal<boolean>(false);
  private errorSignal = signal<string | null>(null);
  private paginationSignal = signal<PaginationMeta | null>(null);

  // Task assignments state signals (private writable)
  private assignmentsSignal = signal<Assignment[]>([]);
  private assignmentsLoadingSignal = signal<boolean>(false);
  private assignmentsErrorSignal = signal<string | null>(null);

  // My tasks state signals (for /children/me/tasks endpoint)
  private myTasksResponseSignal = signal<MyTasksResponse | null>(null);
  private myTasksLoadingSignal = signal<boolean>(false);
  private myTasksErrorSignal = signal<string | null>(null);

  // Public readonly signals for templates
  public readonly tasks = this.tasksSignal.asReadonly();
  public readonly loading = this.loadingSignal.asReadonly();
  public readonly error = this.errorSignal.asReadonly();
  public readonly pagination = this.paginationSignal.asReadonly();

  // Public readonly signals for assignments
  public readonly assignments = this.assignmentsSignal.asReadonly();
  public readonly assignmentsLoading = this.assignmentsLoadingSignal.asReadonly();
  public readonly assignmentsError = this.assignmentsErrorSignal.asReadonly();

  // Public readonly signals for my tasks
  public readonly myTasksResponse = this.myTasksResponseSignal.asReadonly();
  public readonly myTasks = computed(() => this.myTasksResponseSignal()?.tasks ?? []);
  public readonly myTasksChildName = computed(() => this.myTasksResponseSignal()?.childName ?? '');
  public readonly myTasksTotalPoints = computed(
    () => this.myTasksResponseSignal()?.totalPointsToday ?? 0,
  );
  public readonly myTasksCompletedPoints = computed(
    () => this.myTasksResponseSignal()?.completedPoints ?? 0,
  );
  public readonly myTasksLoading = this.myTasksLoadingSignal.asReadonly();
  public readonly myTasksError = this.myTasksErrorSignal.asReadonly();

  // Computed signals for filtered template lists
  public readonly activeTasks = computed(() => this.tasksSignal().filter((t) => t.active));

  public readonly inactiveTasks = computed(() => this.tasksSignal().filter((t) => !t.active));

  // Computed signals for filtered assignment lists
  public readonly pendingAssignments = computed(() =>
    this.assignmentsSignal().filter((a) => a.status === 'pending'),
  );

  public readonly completedAssignments = computed(() =>
    this.assignmentsSignal().filter((a) => a.status === 'completed'),
  );

  public readonly overdueAssignments = computed(() =>
    this.assignmentsSignal().filter(
      (a) => a.status === 'pending' && new Date(a.date) < new Date(new Date().toDateString()),
    ),
  );

  /**
   * Create a new task template
   *
   * @param householdId - ID of the household
   * @param data - Task template data
   * @returns Observable of the created task template
   */
  createTask(householdId: string, data: CreateTaskRequest): Observable<Task> {
    this.loadingSignal.set(true);
    this.errorSignal.set(null);

    return from(this.apiService.post<Task>(`/households/${householdId}/tasks`, data)).pipe(
      tap((task) => {
        // Add to state
        this.tasksSignal.update((tasks) => [...tasks, task]);
        this.loadingSignal.set(false);
      }),
      catchError((err) => {
        this.errorSignal.set('Failed to create task template');
        this.loadingSignal.set(false);
        return throwError(() => err);
      }),
    );
  }

  /**
   * Get all task templates for a household with pagination
   *
   * @param householdId - ID of the household
   * @param activeOnly - Filter for active tasks only (default: true)
   * @param options - Pagination options (page, pageSize, sortBy, sortOrder)
   * @returns Observable of paginated tasks response
   */
  getTasks(
    householdId: string,
    activeOnly = true,
    options?: PaginationOptions,
  ): Observable<PaginatedTasksResponse> {
    this.loadingSignal.set(true);
    this.errorSignal.set(null);

    const params: string[] = [];
    if (activeOnly) params.push('active=true');
    if (options?.page) params.push(`page=${options.page}`);
    if (options?.pageSize) params.push(`pageSize=${options.pageSize}`);
    if (options?.sortBy) params.push(`sortBy=${options.sortBy}`);
    if (options?.sortOrder) params.push(`sortOrder=${options.sortOrder}`);

    const endpoint =
      params.length > 0
        ? `/households/${householdId}/tasks?${params.join('&')}`
        : `/households/${householdId}/tasks`;

    return from(this.apiService.get<PaginatedTasksResponse>(endpoint)).pipe(
      tap((response) => {
        this.tasksSignal.set(response.tasks);
        this.paginationSignal.set(response.pagination);
        this.loadingSignal.set(false);
      }),
      catchError((err) => {
        this.errorSignal.set('Failed to load task templates');
        this.loadingSignal.set(false);
        return throwError(() => err);
      }),
    );
  }

  /**
   * Get a single task template
   *
   * @param householdId - ID of the household
   * @param taskId - ID of the task template
   * @returns Observable of the task template
   */
  getTask(householdId: string, taskId: string): Observable<Task> {
    this.loadingSignal.set(true);
    this.errorSignal.set(null);

    return from(this.apiService.get<Task>(`/households/${householdId}/tasks/${taskId}`)).pipe(
      tap(() => {
        this.loadingSignal.set(false);
      }),
      catchError((err) => {
        this.errorSignal.set('Failed to load task template');
        this.loadingSignal.set(false);
        return throwError(() => err);
      }),
    );
  }

  /**
   * Update an existing task template
   *
   * @param householdId - ID of the household
   * @param taskId - ID of the task template
   * @param data - Updated task template data
   * @returns Observable of the updated task template
   */
  updateTask(householdId: string, taskId: string, data: UpdateTaskRequest): Observable<Task> {
    this.loadingSignal.set(true);
    this.errorSignal.set(null);

    return from(this.apiService.put<Task>(`/households/${householdId}/tasks/${taskId}`, data)).pipe(
      tap((updatedTask) => {
        // Update in state
        this.tasksSignal.update((tasks) => tasks.map((t) => (t.id === taskId ? updatedTask : t)));
        this.loadingSignal.set(false);
      }),
      catchError((err) => {
        this.errorSignal.set('Failed to update task template');
        this.loadingSignal.set(false);
        return throwError(() => err);
      }),
    );
  }

  /**
   * Delete a task template (soft delete - marks as inactive)
   *
   * @param householdId - ID of the household
   * @param taskId - ID of the task template
   * @returns Observable of void
   */
  deleteTask(householdId: string, taskId: string): Observable<void> {
    this.loadingSignal.set(true);
    this.errorSignal.set(null);

    return from(this.apiService.delete<void>(`/households/${householdId}/tasks/${taskId}`)).pipe(
      tap(() => {
        // Mark as inactive in state (soft delete)
        this.tasksSignal.update((tasks) =>
          tasks.map((t) => (t.id === taskId ? { ...t, active: false } : t)),
        );
        this.loadingSignal.set(false);
      }),
      catchError((err) => {
        this.errorSignal.set('Failed to delete task template');
        this.loadingSignal.set(false);
        return throwError(() => err);
      }),
    );
  }

  /**
   * Delete several task templates in one call (ST-1402)
   * @returns the ids that went and the ones that did not
   */
  bulkDeleteTasks(householdId: string, taskIds: string[]): Observable<BulkDeleteResult> {
    this.loadingSignal.set(true);
    this.errorSignal.set(null);

    return from(
      this.apiService.post<BulkDeleteResult>(`/households/${householdId}/tasks/bulk-delete`, {
        taskIds,
      }),
    ).pipe(
      tap((result) => {
        this.tasksSignal.update((tasks) =>
          tasks.map((t) => (result.deleted.includes(t.id) ? { ...t, active: false } : t)),
        );
        this.loadingSignal.set(false);
      }),
      catchError((err) => {
        this.errorSignal.set('Failed to delete task template');
        this.loadingSignal.set(false);
        return throwError(() => err);
      }),
    );
  }

  /**
   * Get task assignments for a child
   *
   * @param childId - ID of the child
   * @param date - Optional date filter (ISO format YYYY-MM-DD)
   * @param status - Optional status filter ('pending' | 'completed')
   * @returns Observable of task assignment array
   */
  getChildTasks(childId: string, date?: string, status?: string): Observable<Assignment[]> {
    this.assignmentsLoadingSignal.set(true);
    this.assignmentsErrorSignal.set(null);

    let endpoint = `/children/${childId}/tasks`;
    const params: string[] = [];
    if (date) params.push(`date=${date}`);
    if (status) params.push(`status=${status}`);
    if (params.length > 0) endpoint += `?${params.join('&')}`;

    return from(this.apiService.get<{ assignments: Assignment[] }>(endpoint)).pipe(
      map((response) => response.assignments),
      tap((assignments) => {
        this.assignmentsSignal.set(assignments);
        this.assignmentsLoadingSignal.set(false);
      }),
      catchError((err) => {
        this.assignmentsErrorSignal.set('Failed to load child tasks');
        this.assignmentsLoadingSignal.set(false);
        return throwError(() => err);
      }),
    );
  }

  /**
   * Get task assignments for a household with optional filters
   *
   * @param householdId - ID of the household
   * @param filters - Optional filters (date, childId, status)
   * @returns Observable of task assignment array
   */
  getHouseholdAssignments(
    householdId: string,
    filters?: AssignmentFilters,
  ): Observable<Assignment[]> {
    this.assignmentsLoadingSignal.set(true);
    this.assignmentsErrorSignal.set(null);

    let endpoint = `/households/${householdId}/assignments`;
    const params: string[] = [];
    if (filters?.date) params.push(`date=${filters.date}`);
    if (filters?.days) params.push(`days=${filters.days}`);
    if (filters?.childId) params.push(`childId=${filters.childId}`);
    if (filters?.status) params.push(`status=${filters.status}`);
    if (params.length > 0) endpoint += `?${params.join('&')}`;

    return from(this.apiService.get<{ assignments: Assignment[] }>(endpoint)).pipe(
      map((response) => response.assignments),
      tap((assignments) => {
        this.assignmentsSignal.set(assignments);
        this.assignmentsLoadingSignal.set(false);
      }),
      catchError((err) => {
        this.assignmentsErrorSignal.set('Failed to load household assignments');
        this.assignmentsLoadingSignal.set(false);
        return throwError(() => err);
      }),
    );
  }

  /**
   * Get tasks for the currently authenticated child user
   * Uses /children/me/tasks endpoint which resolves Child ID from User ID
   *
   * @param householdId - Optional household ID filter
   * @param date - Optional date filter (ISO format YYYY-MM-DD)
   * @param status - Optional status filter ('pending' | 'completed')
   * @returns Observable of my tasks response
   */
  getMyTasks(
    householdId?: string,
    date?: string,
    status?: string,
    week = false,
  ): Observable<MyTasksResponse> {
    this.myTasksLoadingSignal.set(true);
    this.myTasksErrorSignal.set(null);

    let endpoint = '/children/me/tasks';
    const params: string[] = [];
    if (householdId) params.push(`householdId=${householdId}`);
    if (date) params.push(`date=${date}`);
    if (status) params.push(`status=${status}`);
    // Also this week's weekly chores, due on a later day (ST-2143)
    if (week) params.push('week=true');
    if (params.length > 0) endpoint += `?${params.join('&')}`;

    return from(this.apiService.get<MyTasksResponse>(endpoint)).pipe(
      tap((response) => {
        this.myTasksResponseSignal.set(response);
        this.myTasksLoadingSignal.set(false);
      }),
      catchError((err) => {
        this.myTasksErrorSignal.set('Failed to load my tasks');
        this.myTasksLoadingSignal.set(false);
        return throwError(() => err);
      }),
    );
  }

  /**
   * Mark a task assignment as complete (with optimistic update)
   *
   * Updates both assignmentsSignal and myTasksResponseSignal for immediate UI feedback.
   *
   * @param assignmentId - ID of the task assignment
   * @returns Promise of the completion response (taskAssignment + completion)
   */
  async completeTask(assignmentId: string): Promise<{
    taskAssignment: { id: string; status: string; completedAt: string };
    completion: { id: string; pointsEarned: number; completedAt: string };
    /** «Etter tur» chores (ST-2075): who has the turn now */
    turn?: { nextChildName: string | null };
  }> {
    // Store previous state for rollback
    const previousAssignments = this.assignmentsSignal();
    const previousMyTasks = this.myTasksResponseSignal();
    const now = new Date().toISOString();

    // Optimistic update on assignmentsSignal
    this.assignmentsSignal.update((assignments) =>
      assignments.map((a) =>
        a.id === assignmentId ? { ...a, status: 'completed' as const, completedAt: now } : a,
      ),
    );

    // Optimistic update on myTasksResponseSignal
    this.myTasksResponseSignal.update((response) => {
      if (!response) return response;
      const task = response.tasks.find((t) => t.id === assignmentId);
      // A chore with sub-tasks earns the points of the done ones (ST-2074)
      const pointsEarned = task?.subtasks?.length
        ? summarizeSubtasks(task.subtasks).earned
        : (task?.points ?? 0);
      return {
        ...response,
        tasks: response.tasks.map((t) =>
          t.id === assignmentId ? { ...t, status: 'completed' as const, completedAt: now } : t,
        ),
        completedPoints: response.completedPoints + pointsEarned,
      };
    });

    try {
      // Make API call
      const result = await this.apiService.post<{
        taskAssignment: { id: string; status: string; completedAt: string };
        completion: { id: string; pointsEarned: number; completedAt: string };
      }>(`/assignments/${assignmentId}/complete`, {});

      // Update with server response timestamp
      this.assignmentsSignal.update((assignments) =>
        assignments.map((a) =>
          a.id === assignmentId
            ? { ...a, status: 'completed' as const, completedAt: result.taskAssignment.completedAt }
            : a,
        ),
      );

      this.myTasksResponseSignal.update((response) => {
        if (!response) return response;
        return {
          ...response,
          tasks: response.tasks.map((t) =>
            t.id === assignmentId ? { ...t, completedAt: result.taskAssignment.completedAt } : t,
          ),
        };
      });

      return result;
    } catch (err) {
      // Rollback on error
      this.assignmentsSignal.set(previousAssignments);
      this.myTasksResponseSignal.set(previousMyTasks);
      this.assignmentsErrorSignal.set('Failed to complete task');
      throw err;
    }
  }

  /**
   * Tick, mark "not possible" or clear (null) one sub-task of a chore (ST-2074).
   * Not optimistic: the list shows what the server saved.
   */
  async setSubtaskState(
    assignmentId: string,
    subtaskId: string,
    state: SubtaskState | null,
  ): Promise<AssignmentSubtask[]> {
    const { subtasks } = await this.apiService.put<{ subtasks: AssignmentSubtask[] }>(
      `/assignments/${assignmentId}/subtasks/${subtaskId}`,
      { state },
    );
    this.patchAssignment(assignmentId, { subtasks });
    return subtasks;
  }

  /** Send a chore with sub-tasks to a parent: «Ferdig» with some not done (ST-2074) */
  async submitTask(assignmentId: string): Promise<string> {
    const { submittedAt } = await this.apiService.post<{ id: string; submittedAt: string }>(
      `/assignments/${assignmentId}/submit`,
      {},
    );
    this.patchAssignment(assignmentId, { submittedAt });
    return submittedAt;
  }

  /** Apply the same change to one chore in both lists the service holds */
  private patchAssignment(
    assignmentId: string,
    patch: { subtasks?: AssignmentSubtask[]; submittedAt?: string },
  ): void {
    this.assignmentsSignal.update((list) =>
      list.map((a) => (a.id === assignmentId ? { ...a, ...patch } : a)),
    );
    this.myTasksResponseSignal.update((response) =>
      response
        ? {
            ...response,
            tasks: response.tasks.map((t) => (t.id === assignmentId ? { ...t, ...patch } : t)),
          }
        : response,
    );
  }

  /**
   * Undo a completion within the server's 5 minutes ("Angre" on the tick screen)
   *
   * Not optimistic: the server refuses after 5 minutes or when the points are
   * already spent, and the chore must not flip back unless it really did.
   *
   * @param assignmentId - ID of the task assignment
   * @returns Promise of the points taken back
   */
  async uncompleteTask(assignmentId: string): Promise<number> {
    const result = await this.apiService.post<{
      taskAssignment: { id: string; status: 'pending'; completedAt: null };
      pointsRemoved: number;
    }>(`/assignments/${assignmentId}/uncomplete`, {});

    this.assignmentsSignal.update((assignments) =>
      assignments.map((a) =>
        a.id === assignmentId ? { ...a, status: 'pending' as const, completedAt: null } : a,
      ),
    );

    this.myTasksResponseSignal.update((response) => {
      if (!response) return response;
      return {
        ...response,
        tasks: response.tasks.map((t) =>
          t.id === assignmentId ? { ...t, status: 'pending' as const, completedAt: null } : t,
        ),
        completedPoints: Math.max(response.completedPoints - result.pointsRemoved, 0),
      };
    });

    return result.pointsRemoved;
  }

  /**
   * «Fjern» (ST-4043): a parent removes this one occurrence. No points, not overdue;
   * the chore comes back next time. Leaves the local lists at once
   */
  async skipAssignment(assignmentId: string): Promise<SkipAssignmentResponse> {
    const result = await this.apiService.post<SkipAssignmentResponse>(
      `/assignments/${assignmentId}/skip`,
      {},
    );
    this.assignmentsSignal.update((list) => list.filter((a) => a.id !== assignmentId));
    return result;
  }

  /** «Angre» / «Hent tilbake» (ST-4043): open again; a past day reads «Forfalt» */
  async unskipAssignment(assignmentId: string): Promise<UnskipAssignmentResponse> {
    return this.apiService.post<UnskipAssignmentResponse>(
      `/assignments/${assignmentId}/unskip`,
      {},
    );
  }

  /** «Fjernet denne uken» on Oppgaver (ST-4043): removed in the last 7 days, newest first */
  async getSkippedAssignments(householdId: string): Promise<SkippedAssignment[]> {
    const result = await this.apiService.get<SkippedAssignmentsResponse>(
      `/households/${householdId}/assignments/skipped`,
    );
    return result.skipped;
  }

  /**
   * Reassign a task to a different child
   *
   * @param assignmentId - ID of the task assignment
   * @param newChildId - ID of the child to reassign to
   * @returns Observable of the updated task assignment
   */
  reassignTask(assignmentId: string, newChildId: string): Observable<Assignment> {
    this.assignmentsLoadingSignal.set(true);
    this.assignmentsErrorSignal.set(null);

    return from(
      this.apiService.put<Assignment>(`/assignments/${assignmentId}/reassign`, {
        childId: newChildId,
      }),
    ).pipe(
      tap((updatedAssignment) => {
        // Update in state
        this.assignmentsSignal.update((assignments) =>
          assignments.map((a) => (a.id === assignmentId ? updatedAssignment : a)),
        );
        this.assignmentsLoadingSignal.set(false);
      }),
      catchError((err) => {
        this.assignmentsErrorSignal.set('Failed to reassign task');
        this.assignmentsLoadingSignal.set(false);
        return throwError(() => err);
      }),
    );
  }

  /**
   * Clear error state
   */
  clearError(): void {
    this.errorSignal.set(null);
    this.assignmentsErrorSignal.set(null);
  }

  /**
   * Create a manual task assignment for a specific task, child, and date
   *
   * @param taskId - ID of the task template
   * @param childId - ID of the child to assign to (optional)
   * @param date - Date for the assignment (ISO format YYYY-MM-DD)
   * @returns Observable of the created assignment
   */
  createManualAssignment(
    taskId: string,
    childId: string | null,
    date: string,
  ): Observable<{ assignment: Assignment }> {
    return from(
      this.apiService.post<{ assignment: Assignment }>(`/assignments/manual`, {
        taskId,
        childId,
        date,
      }),
    ).pipe(
      tap((response) => {
        // Add to state
        this.assignmentsSignal.update((assignments) => [...assignments, response.assignment]);
      }),
      catchError((err) => {
        this.assignmentsErrorSignal.set('Failed to create assignment');
        return throwError(() => err);
      }),
    );
  }
}
