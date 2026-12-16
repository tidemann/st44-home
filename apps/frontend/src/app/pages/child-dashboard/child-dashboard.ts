import '@angular/localize/init';
import {
  Component,
  signal,
  computed,
  inject,
  OnInit,
  ChangeDetectionStrategy,
} from '@angular/core';
import { Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { AnalyticsService } from '../../services/analytics.service';
import { TaskService, type MyTaskAssignment } from '../../services/task.service';
import { DashboardService, type ChildTask } from '../../services/dashboard.service';
import { RewardService } from '../../services/reward.service';
import { TurnService, nextInTurn, turnChild } from '../../services/turn.service';
import { SingleTaskService } from '../../services/single-task.service';
import { AvailableTasksSectionComponent } from '../../components/available-tasks-section/available-tasks-section';
import { StreakCounter } from '../../components/streak-counter/streak-counter';
import { ProgressSummary } from '../../components/progress-summary/progress-summary';
import { LoadingRows } from '../../components/poeng/loading-rows/loading-rows';
import { DailyPointsChart } from '../../components/daily-points-chart/daily-points-chart';
import { NotificationSettings } from '../../components/notification-settings/notification-settings';
import { PageComponent } from '../../components/page/page';
import { ChoreRow } from '../../components/poeng/chore-row/chore-row';
import { TakeCounterPopup } from '../../components/take-counter-popup/take-counter-popup';
import { GroupLabel } from '../../components/poeng/group-label/group-label';
import { PointsMeter } from '../../components/poeng/points-meter/points-meter';
import {
  TickMoment,
  type TickGoal,
  type TickNext,
} from '../../components/poeng/tick-moment/tick-moment';
import {
  capitalize,
  clockTime,
  dayWord,
  doneWhen,
  isoDay,
  longDate,
} from '../../utils/poeng-format';
import { summarizeSubtasks } from '@st44/types';
import { hasSubtasks, leftLine, waitingLine } from '../../utils/subtask-lines';
import {
  SubtaskChoreModal,
  type SubtaskChore,
} from '../../components/modals/subtask-chore-modal/subtask-chore-modal';
import type { ChildAnalytics, TaskTurn } from '@st44/types';
import { isDesktopSignal } from '../../utils/desktop-query';
import { HouseholdStore } from '../../stores/household.store';
import { HouseholdSheet } from '../../components/household-sheet/household-sheet';
import { householdSubline, type LinkedChildState } from '../../utils/household-role';

/** What the tick moment shows for the chore just ticked */
interface TickState {
  assignmentId: string;
  title: string;
  doneAt: string;
  points: number;
  /** «Etter tur» (ST-2075): the child the turn went to */
  turnTo?: string | null;
}

/**
 * Child's "Mine oppgaver" (Poeng screen 3, ST-777)
 *
 * The child's points total is the hero, then the yellow meter towards the next
 * reward, then yesterday's left-over chore (Forfalt) and today's chores, each
 * with its own yellow «Ferdig». Ticking one opens the full-yellow tick moment
 * with an undo for 5 minutes.
 */
@Component({
  selector: 'app-child-dashboard',
  imports: [
    PageComponent,
    LoadingRows,
    ChoreRow,
    TakeCounterPopup,
    GroupLabel,
    PointsMeter,
    TickMoment,
    AvailableTasksSectionComponent,
    StreakCounter,
    ProgressSummary,
    DailyPointsChart,
    NotificationSettings,
    SubtaskChoreModal,
    HouseholdSheet,
  ],
  templateUrl: './child-dashboard.html',
  styleUrl: './child-dashboard.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChildDashboardComponent implements OnInit {
  private router = inject(Router);
  private analyticsService = inject(AnalyticsService);
  private taskService = inject(TaskService);
  private dashboardService = inject(DashboardService);
  private rewardService = inject(RewardService);
  private singleTaskService = inject(SingleTaskService);
  private turnService = inject(TurnService);
  private householdStore = inject(HouseholdStore);

  // Local state
  analytics = signal<ChildAnalytics | null>(null);
  errorMessage = signal('');
  completingTasks = signal<Set<string>>(new Set());
  /** Yesterday's chores that were never ticked */
  overdueTasks = signal<ChildTask[]>([]);
  tick = signal<TickState | null>(null);
  /** The chore with sub-tasks whose popup is open (ST-2074) */
  openedChore = signal<SubtaskChore | null>(null);
  protected readonly hasSubtasks = hasSubtasks;
  undoBusy = signal(false);
  undoError = signal<string | null>(null);

  // Use TaskService signals directly for reactive updates
  isLoading = this.taskService.myTasksLoading;
  childName = this.taskService.myTasksChildName;
  tasks = this.taskService.myTasks;
  balance = this.rewardService.pointsBalance;

  /** The first rewards answer, which the meter needs; later refreshes keep the band as it is */
  private rewardsLoading = signal(true);
  /** The band (title, hero, meter) waits for both the tasks and the rewards (ST-1839) */
  bandLoading = computed(() => this.isLoading() || this.rewardsLoading());

  protected readonly today = longDate();

  /**
   * ST-2227: the child sees where it is and as what, in place of
   * the date: «Familien Nordmann · Barn ▾», which opens «Bytt husstand».
   */
  protected readonly households = this.householdStore.households;
  protected readonly activeHouseholdId = this.householdStore.activeHouseholdId;

  /** «Alle kan ta den» (ST-3957): the row whose counter pill was tapped */
  protected readonly counterFor = signal<MyTaskAssignment | null>(null);
  /** Whose turn it is: someone else's on a turn the child may take, else the child's own */
  protected readonly counterTurnName = computed(() => {
    const task = this.counterFor();
    if (!task) return null;
    return task.takeOpen ? (task.turnChildName ?? null) : this.childName() || null;
  });
  protected readonly multiHousehold = computed(() => this.households().length > 1);
  protected readonly subline = computed(() => {
    const active = this.householdStore.activeHousehold();
    return active ? householdSubline(active.name, active.role) : this.today;
  });
  protected readonly householdSheetOpen = signal(false);

  /** ST-2227: the informative toast after a link; the sub-line says the same for good */
  protected readonly linkedToast = signal<string | null>(null);
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  /** 1024 px and wider: desktop A, done chores move to their own column */
  protected readonly desktop = isDesktopSignal();

  /** «Etter tur» chores (ST-2075) and which child is signed in */
  turns = signal<TaskTurn[]>([]);
  myChildId = signal<string | null>(null);
  /** «Din tur»: the child's own turns, a normal row with the normal tick */
  myTurns = computed(() =>
    this.turns().filter((t) => t.assignmentId && t.turnChildId === this.myChildId()),
  );
  /** «Etter tur»: chores the child is in the order of, someone else's turn; no tick */
  otherTurns = computed(() =>
    this.turns().filter(
      (t) =>
        t.turnChildId !== this.myChildId() && t.order.some((c) => c.childId === this.myChildId()),
    ),
  );

  hasTasks = computed(
    () =>
      this.tasks().length > 0 ||
      this.overdueTasks().length > 0 ||
      this.myTurns().length > 0 ||
      this.otherTurns().length > 0,
  );
  pendingTasks = computed(() => this.tasks().filter((t) => t.status === 'pending'));
  // A turn someone else did first is not the child's own «Gjort» (ST-3957)
  completedTasks = computed(() =>
    this.tasks().filter((t) => t.status === 'completed' && !t.doneByName),
  );
  /** «Allerede gjort av Emma»: a turn the child could take, done by someone else first */
  takenByOthers = computed(() =>
    this.tasks().filter((t) => t.status === 'completed' && !!t.doneByName),
  );
  /** «De voksne i dag»: the parents' chores, read-only (ST-3442 drawing 3b) */
  adultTasks = computed(() => this.taskService.myTasksResponse()?.adultTasks ?? []);

  /** «– i dag» after the bold name, or «– gjort» */
  adultMeta(task: { status: string }): string {
    return task.status === 'completed'
      ? $localize`:@@childDashboard.adultDone:– gjort`
      : $localize`:@@childDashboard.adultToday:– i dag`;
  }
  hasAvailableTasks = computed(() => this.singleTaskService.availableTasks().length > 0);

  /** The cheapest reward still out of reach: what the meter counts towards */
  goal = computed(() => {
    const balance = this.balance();
    const ahead = this.rewardService
      .childRewards()
      .filter((r) => r.available && r.pointsCost > balance)
      .sort((a, b) => a.pointsCost - b.pointsCost);
    return ahead[0] ?? null;
  });

  goalShare = computed(() => {
    const goal = this.goal();
    return goal ? this.balance() / goal.pointsCost : 0;
  });

  pointsLabel = computed(
    () => $localize`:@@childDashboard.pointsAria:${this.balance()}:points: poeng`,
  );

  /** The tick moment's meter, after this chore's points landed */
  tickGoal = computed<TickGoal | null>(() => {
    const goal = this.goal();
    return goal ? { name: goal.name, cost: goal.pointsCost, balance: this.balance() } : null;
  });

  /** The next open chore, for the inset on the tick moment */
  tickNext = computed<TickNext | null>(() => {
    const current = this.tick()?.assignmentId;
    // A chore sent to a parent (ST-2074) is not next: there is nothing left to do on it
    const next = [...this.overdueTasks(), ...this.pendingTasks()].find(
      (t) => t.id !== current && !t.submittedAt,
    );
    if (!next) return null;
    return {
      title: next.taskName,
      meta: $localize`:@@childDashboard.nextMeta:Neste – ${dayWord(next.date)}:day:`,
      points: next.points,
    };
  });

  async ngOnInit() {
    const tasks = this.loadMyTasks();
    await this.householdStore.loadHouseholds().catch(() => undefined);
    this.showLinkedToast();
    await tasks;
  }

  /** The toast after «Godta»: shown once, never needed to understand where you are */
  private showLinkedToast(): void {
    const state = (history.state ?? {}) as Partial<LinkedChildState>;
    const name = state.linkedHousehold;
    if (!name) return;
    history.replaceState({ ...history.state, linkedHousehold: undefined }, '');
    const other = this.households().find((h) => h.id !== this.activeHouseholdId());
    this.linkedToast.set(
      other
        ? $localize`:@@childDashboard.linkedToastOther:Du er med i ${name}:household: som barn. ${other.name}:other: finner du under «Bytt husstand».`
        : $localize`:@@childDashboard.linkedToast:Du er med i ${name}:household: som barn.`,
    );
    this.toastTimer = setTimeout(() => this.linkedToast.set(null), 10000);
  }

  protected dismissToast(): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.linkedToast.set(null);
  }

  /** «Bytt husstand»: the role guard sends a parent household to the parent home */
  protected switchHousehold(householdId: string): void {
    this.householdSheetOpen.set(false);
    this.householdStore.setActiveHousehold(householdId);
    const role = this.households().find((h) => h.id === householdId)?.role;
    if (role === 'child') {
      void this.loadMyTasks();
    } else {
      void this.router.navigateByUrl('/home');
    }
  }

  protected manageHouseholds(): void {
    this.householdSheetOpen.set(false);
    void this.router.navigate(['/households']);
  }

  async loadMyTasks() {
    this.errorMessage.set('');

    try {
      // Today's chores via TaskService (updates signals), yesterday's left-overs,
      // the balance and rewards for the meter, and analytics, in parallel
      await Promise.all([
        firstValueFrom(this.taskService.getMyTasks(undefined, isoDay(), undefined, true)),
        this.loadOverdue(),
        this.loadTurns(),
        firstValueFrom(this.rewardService.loadChildRewards())
          .catch((err) => console.error('Failed to load points balance:', err))
          .finally(() => this.rewardsLoading.set(false)),
        this.analyticsService.getChildAnalytics('week').then((data) => this.analytics.set(data)),
      ]);
    } catch (error: unknown) {
      const httpError = error as { status?: number };

      if (httpError?.status === 401) {
        await this.router.navigate(['/child-login']);
        return;
      } else if (httpError?.status === 403) {
        this.errorMessage.set(
          $localize`:@@childDashboard.errNotChild:Denne siden er bare for barn.`,
        );
      } else if (httpError?.status === 404) {
        this.errorMessage.set(
          $localize`:@@childDashboard.errNoProfile:Vi fant ikke profilen din. Spør en voksen om hjelp.`,
        );
      } else {
        this.errorMessage.set(
          $localize`:@@childDashboard.errLoad:Vi fikk ikke hentet oppgavene dine nå. Prøv igjen!`,
        );
      }
    }
  }

  /**
   * Yesterday's chores still open, and 7-day chores (ST-3467) whose last day was yesterday;
   * a failure here only hides the group
   */
  private async loadOverdue(): Promise<void> {
    try {
      const [yesterday, weekAgo] = await Promise.all([
        this.dashboardService.getMyTasks(isoDay(-1)),
        this.dashboardService.getMyTasks(isoDay(-7)),
      ]);
      this.overdueTasks.set(
        [
          ...weekAgo.tasks.filter((t) => t.dueDate),
          ...yesterday.tasks.filter((t) => !t.dueDate),
        ].filter((t) => t.status === 'pending'),
      );
    } catch (err) {
      console.error('Failed to load overdue tasks:', err);
      this.overdueTasks.set([]);
    }
  }

  /** «Etter tur» chores; a failure here only hides the groups */
  private async loadTurns(): Promise<void> {
    try {
      const { turns, myChildId } = await this.turnService.myTurns();
      this.turns.set(turns);
      this.myChildId.set(myChildId);
    } catch (err) {
      console.error('Failed to load turns:', err);
      this.turns.set([]);
    }
  }

  /** The tick on «Din tur»: the same as a scan, the turn moves on (ST-2075) */
  async onTurnDone(turn: TaskTurn): Promise<void> {
    const id = turn.assignmentId;
    if (!id) return;
    this.completingTasks.update((set) => new Set(set).add(id));
    try {
      const result = await this.taskService.completeTask(id);
      this.undoError.set(null);
      this.tick.set({
        assignmentId: id,
        title: turn.name,
        doneAt: clockTime(result?.completion?.completedAt ?? new Date()),
        points: result?.completion?.pointsEarned ?? turn.points,
        turnTo: result?.turn?.nextChildName ?? nextInTurn(turn)?.name ?? null,
      });
      this.refreshBalance();
      await this.loadTurns();
    } catch (error) {
      console.error('Failed to complete turn:', error);
      this.errorMessage.set(
        $localize`:@@childDashboard.errMarkDone:Kunne ikke merke oppgaven som ferdig. Prøv igjen.`,
      );
    } finally {
      this.completingTasks.update((set) => {
        const newSet = new Set(set);
        newSet.delete(id);
        return newSet;
      });
    }
  }

  /** «neste: Jonas · 5 poeng» */
  myTurnMeta(turn: TaskTurn): string {
    const next = nextInTurn(turn)?.name ?? '';
    return $localize`:@@childDashboard.myTurnMeta:neste: ${next}:next: · ${turn.points}:points: poeng`;
  }

  /** The name before «har turen» */
  turnHolder(turn: TaskTurn): string {
    return turnChild(turn)?.name ?? '';
  }

  /** «har turen · du er nestemann», or «har turen · neste: Emma» */
  otherTurnMeta(turn: TaskTurn): string {
    const next = nextInTurn(turn);
    return next?.childId === this.myChildId()
      ? $localize`:@@childDashboard.turnYouNext:har turen · du er nestemann`
      : $localize`:@@childDashboard.turnNext:har turen · neste: ${next?.name ?? ''}:next:`;
  }

  turnPoints(turn: TaskTurn): string {
    return $localize`:@@childDashboard.turnPoints:${turn.points}:points: p`;
  }

  async onMarkDone(task: MyTaskAssignment | ChildTask) {
    // Add to completing set to show loading state on the button
    this.completingTasks.update((set) => new Set(set).add(task.id));

    try {
      // Complete task - signal updates automatically via optimistic update
      const result = await this.taskService.completeTask(task.id);
      this.overdueTasks.update((list) => list.filter((t) => t.id !== task.id));
      this.undoError.set(null);
      this.tick.set({
        assignmentId: task.id,
        title: task.taskName,
        doneAt: clockTime(result?.completion?.completedAt ?? new Date()),
        points:
          result?.completion?.pointsEarned ??
          (hasSubtasks(task) ? summarizeSubtasks(task.subtasks!).earned : task.points),
      });
      this.refreshBalance();
    } catch (error) {
      // Someone else did the turn first (ST-3957): reload, the row reads «Allerede gjort av …»
      if (isAlreadyDone(error)) {
        await this.loadMyTasks();
        return;
      }
      console.error('Failed to complete task:', error);
      this.errorMessage.set(
        $localize`:@@childDashboard.errMarkDone:Kunne ikke merke oppgaven som ferdig. Prøv igjen.`,
      );
    } finally {
      // Remove from completing set
      this.completingTasks.update((set) => {
        const newSet = new Set(set);
        newSet.delete(task.id);
        return newSet;
      });
    }
  }

  /** «Angre»: take the tick back while the server still allows it */
  async onUndo(): Promise<void> {
    const tick = this.tick();
    if (!tick || this.undoBusy()) return;

    this.undoBusy.set(true);
    this.undoError.set(null);
    try {
      await this.taskService.uncompleteTask(tick.assignmentId);
      this.tick.set(null);
      // An undone chore from yesterday goes back under Forfalt; an undone turn comes back
      await Promise.all([this.loadOverdue(), this.loadTurns()]);
      this.refreshBalance();
    } catch (err) {
      this.undoError.set(undoErrorText(err));
    } finally {
      this.undoBusy.set(false);
    }
  }

  onTickClosed(): void {
    if (this.undoBusy()) return;
    this.tick.set(null);
  }

  isCompleting(taskId: string): boolean {
    return this.completingTasks().has(taskId);
  }

  /** "Forfalt i går" */
  overdueMeta(task: ChildTask): string {
    return $localize`:@@childDashboard.overdueMeta:Forfalt ${dayWord(task.date)}:day:`;
  }

  /** "I dag – 10 poeng"; a weekly or 7-day chore "Frist søndag – 5 poeng", on the day "Frist i dag" */
  openMeta(task: MyTaskAssignment): string {
    // «Alle kan ta den» (ST-3957): someone else's turn, or the child's own with its counter
    if (task.takeOpen) {
      return $localize`:@@childDashboard.takeOpenMeta:${task.turnChildName ?? ''}:name: sin tur – du kan ta den`;
    }
    if (task.takeCounter != null) {
      return $localize`:@@childDashboard.ownTurnMeta:Din tur – ${task.points}:points: poeng`;
    }
    // Every-other-week and monthly chores stay open 7 days (ST-3467)
    if (task.ruleType === 'weekly_rotation' || task.dueDate) {
      return $localize`:@@childDashboard.deadlineMeta:Frist ${dayWord(task.dueDate ?? task.date)}:day: – ${task.points}:points: poeng`;
    }
    return $localize`:@@childDashboard.openMeta:${capitalize(dayWord(task.date))}:day: – ${task.points}:points: poeng`;
  }

  /** «Allerede gjort av Emma» (ST-3957) */
  takenMeta(task: MyTaskAssignment): string {
    return $localize`:@@childDashboard.takenMeta:Allerede gjort av ${task.doneByName ?? ''}:name:`;
  }

  /** "Gjort 15.30 – 10 poeng" */
  doneMeta(task: MyTaskAssignment): string {
    const at = task.completedAt ? ` ${doneWhen(task.completedAt)}` : '';
    return $localize`:@@childDashboard.doneMeta:Gjort${at}:at: – ${task.points}:points: poeng`;
  }

  /** The count line under a chore with sub-tasks: what is left, or that it waits for a parent */
  subtaskNote(task: MyTaskAssignment | ChildTask): { text: string; tone: 'plain' } | null {
    const subtasks = task.subtasks ?? [];
    if (subtasks.length === 0) return null;
    return { text: task.submittedAt ? waitingLine(subtasks) : leftLine(subtasks), tone: 'plain' };
  }

  /** Points a done chore gave: with sub-tasks, the done ones only */
  earned(task: MyTaskAssignment): number {
    return hasSubtasks(task) ? summarizeSubtasks(task.subtasks!).earned : task.points;
  }

  openLabel(task: { taskName: string }): string {
    return $localize`:@@childDashboard.openAria:Åpne ${task.taskName}:title:`;
  }

  openChore(task: MyTaskAssignment | ChildTask): void {
    this.openedChore.set({ id: task.id, taskName: task.taskName, subtasks: task.subtasks ?? [] });
  }

  /** «Ferdig» with every sub-task ticked: the usual done tap and tick moment */
  async onFinishChore(chore: SubtaskChore): Promise<void> {
    this.openedChore.set(null);
    const task = [...this.overdueTasks(), ...this.tasks()].find((t) => t.id === chore.id);
    if (task) await this.onMarkDone({ ...task, subtasks: chore.subtasks });
  }

  /** Sent to a parent: the row waits, with no button */
  onSubmitted(chore: SubtaskChore): void {
    this.openedChore.set(null);
    const submittedAt = new Date().toISOString();
    this.overdueTasks.update((list) =>
      list.map((t) => (t.id === chore.id ? { ...t, subtasks: chore.subtasks, submittedAt } : t)),
    );
  }

  hakAvLabel(task: { taskName: string }): string {
    return $localize`:@@childDashboard.hakAvAria:Merk som ferdig: ${task.taskName}:title:`;
  }

  private refreshBalance(): void {
    this.rewardService.loadChildRewards().subscribe({
      error: (err) => console.error('Failed to refresh points balance:', err),
    });
  }
}

/** Why «Angre» did not go through, in words a child understands */
/** 409 ALREADY_DONE: a turn under «Alle kan ta den» that someone else just did (ST-3957) */
function isAlreadyDone(err: unknown): boolean {
  return (
    err instanceof HttpErrorResponse &&
    err.status === 409 &&
    (err.error as { code?: string } | null)?.code === 'ALREADY_DONE'
  );
}

function undoErrorText(err: unknown): string {
  if (err instanceof HttpErrorResponse && err.status === 409) {
    const body = err.error as { error?: string; message?: string } | null;
    const message = `${body?.error ?? ''} ${body?.message ?? ''}`;
    if (/spent|brukt/i.test(message)) {
      return $localize`:@@childDashboard.undoSpent:Poengene er alt brukt, så denne kan ikke angres.`;
    }
    return $localize`:@@childDashboard.undoTooLate:Det er for sent å angre denne nå.`;
  }
  return $localize`:@@childDashboard.undoFailed:Det gikk ikke å angre. Prøv igjen.`;
}
