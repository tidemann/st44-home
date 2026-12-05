import {
  Component,
  input,
  output,
  signal,
  inject,
  effect,
  computed,
  ChangeDetectionStrategy,
  DestroyRef,
  ElementRef,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormBuilder,
  ReactiveFormsModule,
  Validators,
  FormArray,
  AbstractControl,
} from '@angular/forms';
import { Modal } from '../modal/modal';
import { DidditMenu } from '../../../directives/diddit-menu.directive';
import { DidditDate } from '../../../directives/diddit-date.directive';
import type { Task, TaskRuleType, Child, CreateTaskRequest, SubtaskInput } from '@st44/types';
import { rotationFromNextWeek } from '../../../utils/rotation-weeks';
import { RotationOrder } from '../../rotation-order/rotation-order';
import {
  SubtaskList,
  subtaskDraft,
  subtaskPointsValid,
  type SubtaskDraft,
} from '../../subtask-list/subtask-list';
import { HouseholdDayService } from '../../../services/household-day.service';
import { TurnService } from '../../../services/turn.service';

/**
 * Mode for the task form
 */
export type TaskFormMode = 'create' | 'edit';

/**
 * Day option configuration
 */
export interface DayOption {
  value: number;
  label: string;
  shortLabel: string;
}

/**
 * Data structure for task form submission
 */
export interface TaskFormData {
  name: string;
  description?: string;
  points: number;
  ruleType: TaskRuleType;
  ruleConfig: CreateTaskRequest['ruleConfig'];
  /** In order; [] = a normal chore, and on edit removes the ones it had (ST-2074) */
  subtasks: SubtaskInput[];
}

/** The day in the line under «Frist», by dueDay (0 = Sunday) */
const DUE_DAY_DEFINITE: Record<number, string> = {
  0: $localize`:@@taskFormModal.sundayDefinite:søndagen`,
  1: $localize`:@@taskFormModal.mondayDefinite:mandagen`,
  2: $localize`:@@taskFormModal.tuesdayDefinite:tirsdagen`,
  3: $localize`:@@taskFormModal.wednesdayDefinite:onsdagen`,
  4: $localize`:@@taskFormModal.thursdayDefinite:torsdagen`,
  5: $localize`:@@taskFormModal.fridayDefinite:fredagen`,
  6: $localize`:@@taskFormModal.saturdayDefinite:lørdagen`,
};

/**
 * Unified Task Form Modal
 *
 * Single component for both creating and editing tasks.
 * Provides consistent UI/UX with:
 * - Same field layout and validation
 * - Title changes based on mode ("Create Task" vs "Edit Task")
 * - Submit button changes based on mode ("Create" vs "Save Changes")
 * - Pre-populated fields when editing
 * - Delete functionality only in edit mode
 *
 * Supports all 4 task types:
 * - Daily: Tasks assigned every day
 * - Repeating: Tasks on specific days of the week
 * - Weekly Rotation: Tasks that rotate between children
 * - Single: One-time tasks with optional deadline and candidates
 */
@Component({
  selector: 'app-task-form-modal',
  imports: [Modal, DidditMenu, DidditDate, ReactiveFormsModule, RotationOrder, SubtaskList],
  templateUrl: './task-form-modal.html',
  styleUrl: './task-form-modal.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TaskFormModal {
  /**
   * Whether the modal is open
   */
  open = input<boolean>(false);

  /**
   * Mode: 'create' or 'edit'
   */
  mode = input<TaskFormMode>('create');

  /**
   * Task to edit (required in edit mode)
   */
  task = input<Task | null>(null);

  /**
   * Household ID (required for creating tasks)
   */
  householdId = input<string>('');

  /**
   * List of children for assignment options
   */
  children = input<Child[]>([]);
  protected hasAdults = computed(() => this.children().some((c) => c.isAdult));

  /**
   * Event emitted when modal should close
   */
  closeRequested = output<void>();

  /**
   * Event emitted when form is submitted (create or edit)
   */
  formSubmitted = output<TaskFormData>();

  /**
   * Event emitted when task should be deleted (edit mode only)
   */
  taskDeleted = output<void>();

  /**
   * Form builder
   */
  private readonly fb = inject(FormBuilder);

  /**
   * DestroyRef for subscription cleanup
   */
  private readonly destroyRef = inject(DestroyRef);
  private readonly householdDay = inject(HouseholdDayService);
  private readonly turnService = inject(TurnService);

  /**
   * Task types configuration
   */
  readonly taskTypes: { value: TaskRuleType; label: string; description: string }[] = [
    {
      value: 'daily',
      label: $localize`:@@taskFormModal.typeDaily:Daglig`,
      description: $localize`:@@taskFormModal.typeDailyDescription:hver dag`,
    },
    {
      value: 'repeating',
      label: $localize`:@@taskFormModal.typeRepeating:Faste dager`,
      description: $localize`:@@taskFormModal.typeRepeatingDescription:på valgte ukedager`,
    },
    {
      value: 'weekly_rotation',
      label: $localize`:@@taskFormModal.typeRotation:Ukesrotasjon`,
      description: $localize`:@@taskFormModal.typeRotationDescription:barna bytter på`,
    },
    {
      value: 'single',
      label: $localize`:@@taskFormModal.typeSingle:Én gang`,
      description: $localize`:@@taskFormModal.typeSingleDescription:med frist`,
    },
    {
      // ST-2075, drawing 1 on ST-2066: the select reads «Etter tur»; the line under it explains
      value: 'next_in_line',
      label: $localize`:@@taskFormModal.typeNextInLine:Etter tur`,
      description: '',
    },
  ];

  /**
   * Days of the week configuration
   */
  readonly daysOfWeek: DayOption[] = [
    {
      value: 1,
      label: $localize`:@@taskFormModal.monday:mandag`,
      shortLabel: $localize`:@@taskFormModal.mondayShort:Man`,
    },
    {
      value: 2,
      label: $localize`:@@taskFormModal.tuesday:tirsdag`,
      shortLabel: $localize`:@@taskFormModal.tuesdayShort:Tir`,
    },
    {
      value: 3,
      label: $localize`:@@taskFormModal.wednesday:onsdag`,
      shortLabel: $localize`:@@taskFormModal.wednesdayShort:Ons`,
    },
    {
      value: 4,
      label: $localize`:@@taskFormModal.thursday:torsdag`,
      shortLabel: $localize`:@@taskFormModal.thursdayShort:Tor`,
    },
    {
      value: 5,
      label: $localize`:@@taskFormModal.friday:fredag`,
      shortLabel: $localize`:@@taskFormModal.fridayShort:Fre`,
    },
    {
      value: 6,
      label: $localize`:@@taskFormModal.saturday:lørdag`,
      shortLabel: $localize`:@@taskFormModal.saturdayShort:Lør`,
    },
    {
      value: 0,
      label: $localize`:@@taskFormModal.sunday:søndag`,
      shortLabel: $localize`:@@taskFormModal.sundayShort:Søn`,
    },
  ];

  /** «Frist» for a weekly rotation (ST-2143): «hver mandag» … «hver søndag» */
  readonly dueDays = this.daysOfWeek.map((day) => ({
    value: String(day.value),
    label: $localize`:@@taskFormModal.dueDayOption:hver ${day.label}:day:`,
  }));

  /** The line under «Frist»: «Oppgaven er forfalt først når søndagen er over.» */
  protected dueDayHint(): string {
    const day = DUE_DAY_DEFINITE[Number(this.form.controls.dueDay.value)] ?? DUE_DAY_DEFINITE[0];
    return $localize`:@@taskFormModal.dueDayHint:Oppgaven er forfalt først når ${day}:day: er over.`;
  }

  /**
   * Main form group
   */
  protected readonly form = this.fb.group({
    name: ['', [Validators.required, Validators.minLength(1), Validators.maxLength(255)]],
    description: [''],
    points: [5, [Validators.required, Validators.min(1), Validators.max(1000)]],
    ruleType: ['daily' as TaskRuleType, [Validators.required]],
    deadline: [''],
    rotationType: ['alternating' as 'alternating' | 'odd_even_week'],
    dueDay: ['0'],
    repeatDays: this.fb.array<number>([]),
    assignedChildren: this.fb.array<string>([]),
  });

  /**
   * Submission loading state
   */
  protected readonly submitting = signal(false);

  /**
   * Error message
   */
  protected readonly errorMessage = signal<string | null>(null);

  /**
   * The main action has been pressed on a form that is not complete (ST-1430 rule 4):
   * the unmet rules turn from hint to error, each under the field it concerns.
   */
  protected readonly submitAttempted = signal(false);

  /**
   * Delete confirmation state (edit mode only)
   */
  protected readonly showDeleteConfirm = signal(false);

  /**
   * «Avbryt» on the delete question. The modal only focuses its first element when it opens,
   * not when its content switches, so the safe answer is focused here when the question appears.
   */
  private readonly cancelDeleteButton = viewChild<ElementRef<HTMLButtonElement>>('cancelDelete');

  /**
   * Edit mode: every child the task was given to has been deleted (ST-914), so the
   * nightly job skips it. The parent must pick a new child or delete the task;
   * saving with no child would quietly turn it into a task for everyone.
   */
  protected readonly childrenGone = signal(false);

  /**
   * Edit, weekly rotation: the child who has this week. A changed order starts next week,
   * and this child keeps the week (ST-2030 rule 1).
   */
  protected readonly thisWeekName = signal<string | null>(null);

  /** Edit, «Etter tur» (ST-2075): «Vis koden» opens the chore's QR code and NFC link */
  showCode = output<void>();

  /**
   * Edit, «Etter tur»: the list opens with the child who has the turn on top, as the form
   * says «Den øverste har turen nå»; the rest keep their order round the list.
   */
  private async loadTurnHolder(task: Task): Promise<void> {
    const turns = await this.turnService
      .turns(this.householdId() || task.householdId)
      .catch(() => []);
    const holder = turns.find((turn) => turn.taskId === task.id)?.turnChildId;
    if (!holder || this.task()?.id !== task.id || this.mode() !== 'edit') return;
    const order = this.assignedChildrenArray.value as string[];
    const at = order.indexOf(holder);
    if (at > 0) this.setRotationOrder([...order.slice(at), ...order.slice(0, at)]);
  }

  /** «Deloppgaver» (ST-2074): while there are any, «Poeng» is their sum and not a field */
  protected readonly subtasks = signal<SubtaskDraft[]>([]);
  protected readonly subtaskTotal = computed(() =>
    this.subtasks().reduce((sum, s) => sum + (subtaskPointsValid(s.points) ? s.points! : 0), 0),
  );

  protected setSubtasks(list: SubtaskDraft[]): void {
    this.subtasks.set(list);
    // The «Poeng» field comes back, with its own value, when the last sub-task is removed
    const points = this.form.controls.points;
    if (list.length > 0) points.disable({ emitEvent: false });
    else points.enable({ emitEvent: false });
  }

  /**
   * Modal title based on mode
   */
  protected readonly modalTitle = computed(() => {
    if (this.showDeleteConfirm()) {
      return $localize`:@@taskFormModal.deleteTitle:Slette oppgaven?`;
    }
    return this.mode() === 'create'
      ? $localize`:@@taskFormModal.createTitle:Ny oppgave`
      : $localize`:@@taskFormModal.editTitle:Rediger oppgave`;
  });

  /**
   * Submit button text based on mode
   */
  protected readonly submitButtonText = computed(() => {
    if (this.submitting()) {
      return $localize`:@@taskFormModal.saving:Lagrer …`;
    }
    return this.mode() === 'create'
      ? $localize`:@@taskFormModal.createButton:Legg til`
      : $localize`:@@taskFormModal.saveButton:Lagre`;
  });

  /**
   * Current rule type from form
   */
  protected readonly currentRuleType = computed(() => {
    return this.form.get('ruleType')?.value as TaskRuleType;
  });

  /**
   * Minimum deadline (current datetime) for single tasks
   */
  protected readonly minDeadline = computed(() => {
    const now = new Date();
    now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
    return now.toISOString().slice(0, 16);
  });

  constructor() {
    effect(() => this.cancelDeleteButton()?.nativeElement.focus());

    // Watch ruleType changes to update validators and clear selections
    this.form
      .get('ruleType')
      ?.valueChanges.pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ruleType) => {
        this.updateValidators(ruleType);
        this.errorMessage.set(null);
        // «Etter tur» is done in one step, also by a scan, so it has no sub-tasks (ST-2075)
        if (ruleType === 'next_in_line' && this.subtasks().length > 0) this.setSubtasks([]);
      });

    // Pre-fill form when task changes (edit mode)
    effect(() => {
      const currentTask = this.task();
      const currentMode = this.mode();

      if (currentMode === 'edit' && currentTask) {
        this.prefillForm(currentTask);
        this.showDeleteConfirm.set(false);
      } else if (currentMode === 'create') {
        // Reset form for create mode
        this.resetForm();
      }
    });
  }

  /**
   * Pre-fill form with task data (edit mode)
   */
  private prefillForm(task: Task): void {
    // Clear arrays first
    (this.form.get('repeatDays') as FormArray).clear();
    (this.form.get('assignedChildren') as FormArray).clear();

    // Get rule config
    const ruleConfig = task.ruleConfig || {};
    const repeatDays = ruleConfig.repeatDays || [];
    const assignedChildren = ruleConfig.assignedChildren || [];
    const rotationType = ruleConfig.rotationType || 'alternating';

    // Populate repeatDays FormArray
    const repeatDaysArray = this.form.get('repeatDays') as FormArray;
    repeatDays.forEach((day: number) => repeatDaysArray.push(this.fb.control(day)));

    // Populate assignedChildren FormArray. Deleted children stay in the stored
    // config; leave them out so they are neither counted nor saved again
    const childIds = new Set(this.children().map((child) => child.id));
    let remaining = assignedChildren.filter((childId: string) => childIds.has(childId));
    this.thisWeekName.set(null);
    if (task.ruleType === 'weekly_rotation') {
      const rotation = rotationFromNextWeek(
        remaining,
        rotationType,
        ruleConfig.rotationStart,
        new Date(),
      );
      remaining = rotation.order;
      const name = this.children().find((child) => child.id === rotation.thisWeekChildId)?.name;
      this.thisWeekName.set(name ?? null);
      void this.loadThisWeekName(task);
    }
    const assignedChildrenArray = this.form.get('assignedChildren') as FormArray;
    remaining.forEach((childId: string) => assignedChildrenArray.push(this.fb.control(childId)));
    if (task.ruleType === 'next_in_line') void this.loadTurnHolder(task);
    this.childrenGone.set(
      task.ruleType !== 'single' && assignedChildren.length > 0 && remaining.length === 0,
    );

    // Set form values without emitting events
    this.form.patchValue(
      {
        name: task.name,
        description: task.description || '',
        points: task.points,
        ruleType: task.ruleType,
        rotationType: rotationType,
        dueDay: String(ruleConfig.dueDay ?? 0),
        deadline: '',
      },
      { emitEvent: false },
    );

    this.setSubtasks((task.subtasks ?? []).map((s) => subtaskDraft(s.name, s.points, s.id)));

    // Update validators for current rule type
    this.updateValidators(task.ruleType);
    this.errorMessage.set(null);
  }

  /**
   * Edit, weekly rotation: name the child who really has this week's chore. After a saved
   * change the server keeps this week's chores, so the order alone cannot tell (ST-2030).
   * Without a chore this week the name worked out from the order stays.
   */
  private async loadThisWeekName(task: Task): Promise<void> {
    const childId = await this.householdDay
      .thisWeekChildId(this.householdId() || task.householdId, task.id)
      .catch(() => null);
    if (!childId || this.task()?.id !== task.id || this.mode() !== 'edit') return;
    const name = this.children().find((child) => child.id === childId)?.name;
    if (name) this.thisWeekName.set(name);
  }

  /**
   * Update validators based on rule type
   */
  private updateValidators(ruleType: TaskRuleType | null): void {
    const rotationType = this.form.get('rotationType');
    const repeatDays = this.form.get('repeatDays');
    const assignedChildren = this.form.get('assignedChildren');

    // Clear all conditional validators
    rotationType?.clearValidators();
    repeatDays?.clearValidators();
    assignedChildren?.clearValidators();

    // Apply validators based on rule type
    if (ruleType === 'weekly_rotation') {
      rotationType?.setValidators(Validators.required);
      assignedChildren?.setValidators([Validators.required, this.minArrayLengthValidator(2)]);
    } else if (ruleType === 'next_in_line') {
      assignedChildren?.setValidators([Validators.required, this.minArrayLengthValidator(2)]);
    } else if (ruleType === 'repeating') {
      repeatDays?.setValidators([Validators.required, this.minArrayLengthValidator(1)]);
    } else if (ruleType === 'single') {
      assignedChildren?.setValidators([Validators.required, this.minArrayLengthValidator(1)]);
    }

    // Update validity
    rotationType?.updateValueAndValidity({ emitEvent: false });
    repeatDays?.updateValueAndValidity({ emitEvent: false });
    assignedChildren?.updateValueAndValidity({ emitEvent: false });
  }

  /**
   * Validator for minimum array length
   */
  private minArrayLengthValidator(minLength: number) {
    return (control: AbstractControl) => {
      const arr = control.value as unknown[];
      const length = Array.isArray(arr) ? arr.length : 0;
      return length >= minLength ? null : { minLength: { required: minLength, actual: length } };
    };
  }

  /**
   * Reset the form to initial state
   */
  private resetForm(): void {
    // Clear arrays first
    (this.form.get('repeatDays') as FormArray).clear();
    (this.form.get('assignedChildren') as FormArray).clear();

    this.form.reset(
      {
        name: '',
        description: '',
        points: 5,
        ruleType: 'daily',
        deadline: '',
        rotationType: 'alternating',
        dueDay: '0',
      },
      { emitEvent: false },
    );

    this.setSubtasks([]);
    this.updateValidators('daily');
    this.errorMessage.set(null);
    this.showDeleteConfirm.set(false);
    this.childrenGone.set(false);
    this.thisWeekName.set(null);
  }

  /** The rotation list: ticked children in their dragged order */
  protected setRotationOrder(ids: string[]): void {
    const assignedChildren = this.assignedChildrenArray;
    assignedChildren.clear({ emitEvent: false });
    ids.forEach((id) => assignedChildren.push(this.fb.control(id), { emitEvent: false }));
    assignedChildren.updateValueAndValidity();
  }

  protected setOddEven(on: boolean): void {
    this.form.controls.rotationType.setValue(on ? 'odd_even_week' : 'alternating');
  }

  /**
   * Handle day selection change
   */
  onDayChange(dayValue: number, checked: boolean): void {
    const repeatDays = this.form.get('repeatDays') as FormArray;

    if (checked) {
      repeatDays.push(this.fb.control(dayValue));
    } else {
      const index = repeatDays.controls.findIndex((ctrl) => ctrl.value === dayValue);
      if (index >= 0) {
        repeatDays.removeAt(index);
      }
    }

    repeatDays.updateValueAndValidity();
  }

  /**
   * Handle child selection change
   */
  onChildChange(childId: string, checked: boolean): void {
    const assignedChildren = this.form.get('assignedChildren') as FormArray;

    if (checked) {
      assignedChildren.push(this.fb.control(childId));
    } else {
      const index = assignedChildren.controls.findIndex((ctrl) => ctrl.value === childId);
      if (index >= 0) {
        assignedChildren.removeAt(index);
      }
    }

    assignedChildren.updateValueAndValidity();
  }

  /**
   * Check if a day is selected
   */
  isDaySelected(dayValue: number): boolean {
    const repeatDays = this.form.get('repeatDays') as FormArray;
    return repeatDays.controls.some((ctrl) => ctrl.value === dayValue);
  }

  /**
   * Check if a child is selected
   */
  isChildSelected(childId: string): boolean {
    const assignedChildren = this.form.get('assignedChildren') as FormArray;
    return assignedChildren.controls.some((ctrl) => ctrl.value === childId);
  }

  /**
   * Get current rule type (for template access)
   */
  protected get ruleType(): TaskRuleType | null {
    return this.form.get('ruleType')?.value || null;
  }

  /**
   * Get repeatDays form array
   */
  protected get repeatDaysArray(): FormArray {
    return this.form.get('repeatDays') as FormArray;
  }

  /**
   * Get assignedChildren form array
   */
  protected get assignedChildrenArray(): FormArray {
    return this.form.get('assignedChildren') as FormArray;
  }

  /**
   * Check if form is valid considering all validation rules
   */
  protected isFormValid(): boolean {
    if (this.form.invalid) return false;

    // Every sub-task needs a name and 1–1000 points
    if (this.subtasks().some((s) => s.name.trim() === '' || !subtaskPointsValid(s.points))) {
      return false;
    }

    const ruleType = this.form.get('ruleType')?.value as TaskRuleType;
    const repeatDays = this.repeatDaysArray;
    const assignedChildren = this.assignedChildrenArray;

    // Repeating tasks require at least one day selected
    if (ruleType === 'repeating' && repeatDays.length === 0) {
      return false;
    }

    // Weekly rotation requires at least 2 children selected
    if (
      (ruleType === 'weekly_rotation' || ruleType === 'next_in_line') &&
      assignedChildren.length < 2
    ) {
      return false;
    }

    // Single tasks require at least one candidate (child)
    if (ruleType === 'single' && assignedChildren.length === 0) {
      return false;
    }

    // Its children were deleted: a new child must be picked (or the task deleted)
    if (this.childrenGone() && assignedChildren.length === 0) {
      return false;
    }

    return true;
  }

  /**
   * Handle form submission
   */
  onSubmit(): void {
    if (this.submitting()) {
      return;
    }

    // ST-1430 rule 4: the main action is never pale — the form is checked when you
    // press it, and every unmet rule shows under its own field.
    if (!this.isFormValid()) {
      this.submitAttempted.set(true);
      this.form.markAllAsTouched();
      return;
    }

    this.submitAttempted.set(false);
    this.submitting.set(true);
    this.errorMessage.set(null);

    const formValue = this.form.value;
    const ruleType = formValue.ruleType as TaskRuleType;

    const subtasks = this.subtasks().map((s) => ({
      ...(s.id && { id: s.id }),
      name: s.name.trim(),
      points: s.points!,
    }));
    const taskData: TaskFormData = {
      name: formValue.name!.trim(),
      description: formValue.description || undefined,
      // With sub-tasks the field is switched off and the chore is worth their sum
      points: subtasks.length > 0 ? this.subtaskTotal() : formValue.points!,
      ruleType,
      ruleConfig: this.buildRuleConfig(ruleType),
      subtasks,
    };

    // Add deadline for single tasks
    if (ruleType === 'single' && formValue.deadline) {
      (taskData.ruleConfig as { deadline?: string }).deadline = new Date(
        formValue.deadline,
      ).toISOString();
    }

    // Emit the form data - parent handles the API call
    this.formSubmitted.emit(taskData);

    // Reset submitting state (parent should close modal on success)
    this.submitting.set(false);
  }

  /**
   * Build rule config based on task type
   */
  private buildRuleConfig(ruleType: TaskRuleType): CreateTaskRequest['ruleConfig'] {
    const assignedChildren = this.assignedChildrenArray.value as string[];

    switch (ruleType) {
      case 'daily':
        return assignedChildren.length > 0 ? { assignedChildren } : { assignedChildren: [] };

      case 'repeating':
        return {
          repeatDays: this.repeatDaysArray.value as number[],
          assignedChildren,
        };

      case 'weekly_rotation':
        // Odd/even is offered only with exactly two children; otherwise they take turns
        return {
          rotationType:
            this.form.get('rotationType')?.value === 'odd_even_week' &&
            assignedChildren.length === 2
              ? 'odd_even_week'
              : 'alternating',
          assignedChildren,
          dueDay: Number(this.form.controls.dueDay.value ?? 0),
        };

      case 'single':
        return {
          assignedChildren,
        };

      // ST-2075: the children in turn order; the top one has the turn
      case 'next_in_line':
        return { assignedChildren };

      default:
        return null;
    }
  }

  /**
   * Handle delete button click (edit mode only)
   */
  onDeleteClick(): void {
    this.showDeleteConfirm.set(true);
  }

  /**
   * Confirm delete
   */
  onConfirmDelete(): void {
    this.taskDeleted.emit();
    this.showDeleteConfirm.set(false);
  }

  /**
   * Cancel delete
   */
  onCancelDelete(): void {
    this.showDeleteConfirm.set(false);
  }

  /**
   * Handle modal close
   */
  onClose(): void {
    this.resetForm();
    this.closeRequested.emit();
  }

  /**
   * Handle cancel button click
   */
  onCancel(): void {
    this.onClose();
  }

  /**
   * Set error message (can be called by parent on API error)
   */
  setError(message: string): void {
    this.errorMessage.set(message);
    this.submitting.set(false);
  }
}
