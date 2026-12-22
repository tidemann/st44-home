import '@angular/localize/init';
import {
  Component,
  ChangeDetectionStrategy,
  signal,
  computed,
  inject,
  OnInit,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import {
  TaskFormModal,
  type TaskFormData,
} from '../../components/modals/task-form-modal/task-form-modal';
import { FailedTasksSectionComponent } from '../../components/failed-tasks-section/failed-tasks-section';
import { PageComponent } from '../../components/page/page';
import { SubtaskReviewModal } from '../../components/modals/subtask-review-modal/subtask-review-modal';
import { doneLine, hasSubtasks, sentLine } from '../../utils/subtask-lines';
import { ChoreRow, type RowAct } from '../../components/poeng/chore-row/chore-row';
import { UndoSheet } from '../../components/poeng/undo-sheet/undo-sheet';
import { TickMoment } from '../../components/poeng/tick-moment/tick-moment';
import { GroupLabel } from '../../components/poeng/group-label/group-label';
import { EmptyGroup } from '../../components/poeng/empty-group/empty-group';
import { ChildPointsCard } from '../../components/poeng/child-points-card/child-points-card';
import type { ChoreState } from '../../components/poeng/chore-meter/chore-meter';
import { TaskService } from '../../services/task.service';
import { ChildrenService } from '../../services/children.service';
import { AuthService } from '../../services/auth.service';
import { HouseholdService, type HouseholdListItem } from '../../services/household.service';
import { HouseholdSheet } from '../../components/household-sheet/household-sheet';
import { HouseholdStore } from '../../stores/household.store';
import { HouseholdDayService } from '../../services/household-day.service';
import { PushNotificationService } from '../../services/push-notification.service';
import { TurnService, nextInTurn, turnChild } from '../../services/turn.service';
import { TurnPopup } from '../../components/turn-popup/turn-popup';
import { HttpErrorResponse } from '@angular/common/http';
import { isDesktopSignal } from '../../utils/desktop-query';
import { remindNote, type RemindState } from '../../utils/remind-note';
import {
  capitalize,
  clockTime,
  dayWord,
  doneWhen,
  isoDay,
  longDate,
} from '../../utils/poeng-format';
import type { Task, Assignment, Child, HouseholdMemberResponse, TaskTurn } from '@st44/types';

/** Child cards beside the title from 1024 px (desktop A); more go on one "+N barn til" tile */
export const DESKTOP_MAX_CHILD_CARDS = 4;

/** The chore groups on the family home */
type HomeGroup = 'overdue' | 'turns' | 'today' | 'done' | 'upcoming';

/** What a «Minn på» button needs to know about its chore: an assignment, or a turn's open one */
type RemindTarget = Pick<Assignment, 'id' | 'title' | 'childId' | 'childName' | 'submittedAt'>;

/** One «Etter tur» row on Hjem: the turn, and its open assignment as the button sees it */
interface TurnRow {
  turn: TaskTurn;
  remind: RemindTarget | null;
}

/** One child card on the family home */
interface ChildSummary {
  id: string;
  name: string;
  points: number;
  chores: ChoreState[];
}

/**
 * Child cards per row, so the cards always fill the row (ST-864):
 * 1, 2 or 3 children in one row, 4 as 2 + 2, 5 or more in rows of 3.
 * A shorter last row stretches its cards (see `.kids` in home.css).
 */
export function childCardColumns(count: number): number {
  if (count === 4) return 2;
  return Math.max(1, Math.min(count, 3));
}

/**
 * "Hjemme" — the family's home (Poeng screen 1, ST-777)
 *
 * Each child's points across the top, then what is overdue (with «Minn på»),
 * then what is left today. Navigation is handled by the parent MainLayout.
 */
@Component({
  selector: 'app-home',
  imports: [
    RouterLink,
    NgTemplateOutlet,
    PageComponent,
    ChoreRow,
    UndoSheet,
    GroupLabel,
    EmptyGroup,
    ChildPointsCard,
    TaskFormModal,
    FailedTasksSectionComponent,
    HouseholdSheet,
    SubtaskReviewModal,
    TurnPopup,
    TickMoment,
  ],
  templateUrl: './home.html',
  styleUrl: './home.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Home implements OnInit {
  private readonly taskService = inject(TaskService);
  private readonly childrenService = inject(ChildrenService);
  private readonly authService = inject(AuthService);
  private readonly householdService = inject(HouseholdService);
  private readonly householdStore = inject(HouseholdStore);
  private readonly householdDay = inject(HouseholdDayService);
  private readonly push = inject(PushNotificationService);
  private readonly turnService = inject(TurnService);
  private readonly router = inject(Router);

  // State signals
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The occurrence the edit popup was opened from (ST-4043: «Fjern denne gangen») */
  protected readonly editingAssignmentId = signal<string | null>(null);
  protected readonly editCanSkip = computed(() => {
    const id = this.editingAssignmentId();
    return (
      this.canSkip() &&
      [...this.overdueTasks(), ...this.todayTasks()].some(
        (a) => a.id === id && a.status === 'pending',
      )
    );
  });
  /** Today's open chores ("Igjen i dag") */
  protected readonly todayTasks = signal<Assignment[]>([]);
  /** The approval popup of a chore with sub-tasks (ST-2042 sheet 4) */
  protected readonly reviewing = signal<Assignment | null>(null);
  protected readonly subtaskNote = (a: Assignment) =>
    hasSubtasks(a)
      ? {
          text: a.submittedAt ? sentLine(a.subtasks!) : doneLine(a.subtasks!),
          tone: 'plain' as const,
        }
      : null;
  /** Today's chores already done */
  protected readonly doneToday = signal<Assignment[]>([]);
  /** Open chores from earlier days ("Forfalt") */
  protected readonly overdueTasks = signal<Assignment[]>([]);
  protected readonly upcomingTasks = signal<Assignment[]>([]);
  /** «Etter tur» chores (ST-2180): under «Forfalt», not counted in the day's numbers */
  protected readonly turns = signal<TaskTurn[]>([]);
  protected readonly turnRows = computed<TurnRow[]>(() =>
    this.turns().map((turn) => ({
      turn,
      remind:
        turn.assignmentId && turn.turnChildId
          ? {
              id: turn.assignmentId,
              title: turn.name,
              childId: turn.turnChildId,
              childName: turnChild(turn)?.name ?? null,
              submittedAt: turn.submittedAt ?? null,
            }
          : null,
    })),
  );
  /** The open «Etter tur» popup (history, «Flytt turen»), as on «Oppgaver» */
  protected readonly turnPopup = signal<TaskTurn | null>(null);
  protected readonly members = signal<HouseholdMemberResponse[]>([]);
  protected readonly children = signal<Child[]>([]);
  protected readonly householdId = signal<string | null>(null);
  /** The title is the household's name (ST-1065); «Hjemme» until it has loaded */
  protected readonly householdName = signal<string | null>(null);
  protected readonly householdCount = signal(0);
  protected readonly homeTitle = computed(
    () => this.householdName() ?? $localize`:@@home.title:Hjemme`,
  );
  /** The caret and the picker exist only with 2 or more households */
  protected readonly showHouseholdCaret = computed(() => this.householdCount() >= 2);
  protected readonly households = signal<HouseholdListItem[]>([]);
  protected readonly householdSheetOpen = signal(false);
  /** The chosen household's line in «Bytt husstand»: «3 av 7 gjort i dag» */
  protected readonly householdDayLine = computed(() => {
    const done = this.doneToday().length;
    const total = done + this.todayTasks().length + this.overdueTasks().length;
    return total > 0
      ? $localize`:@@home.householdDay:${done}:done: av ${total}:total: gjort i dag`
      : $localize`:@@home.householdNoTasks:ingen oppgaver i dag`;
  });
  protected readonly completingId = signal<string | null>(null);
  /** The yellow tick screen after «Ferdig» on my own chore (ST-3442 drawing 2B) */
  protected readonly tick = signal<{
    assignmentId: string;
    title: string;
    doneAt: string;
    turnTo: string | null;
  } | null>(null);
  protected readonly undoBusy = signal(false);
  protected readonly undoError = signal<string | null>(null);
  /** «Bra jobba, Kari» */
  protected readonly myName = computed(
    () => this.children().find((c) => c.id === this.myProfileId())?.name ?? '',
  );

  // Modal state
  protected readonly createTaskOpen = signal(false);
  protected readonly editTaskOpen = signal(false);
  protected readonly selectedTask = signal<Task | null>(null);

  // «Minn på» (ST-686): parents push a reminder for one open chore
  protected readonly canRemind = computed(() => !this.authService.hasRole('child'));
  /** A row gets «Minn på» when a parent looks, a child holds the chore and has not handed it in */
  protected remindable(a: RemindTarget | null): boolean {
    return !!a && this.canRemind() && !!a.childId && !a.submittedAt;
  }
  protected readonly remindingId = signal<string | null>(null);
  protected readonly remindMessage = signal<string | null>(null);
  // ST-1066 C: what happened to each reminder stays in its row; a success is only read aloud
  protected readonly reminders = signal<Record<string, RemindState>>({});
  protected readonly remindAnnounce = signal<string | null>(null);

  /** My own adult profile (ST-3442): the one linked to my login */
  private readonly myProfileId = computed(
    () =>
      this.children().find((c) => c.isAdult && c.userId === this.authService.currentUser()?.id)
        ?.id ?? null,
  );
  private readonly isMine = (childId: string | null | undefined): boolean =>
    !!childId && childId === this.myProfileId();

  // «Mine oppgaver» (ST-3442 drawing 2): my turns, my open chores, then what I did today
  protected readonly myTurns = computed(() =>
    this.turns().filter((t) => !!t.assignmentId && this.isMine(t.turnChildId)),
  );
  protected readonly myOpen = computed(() =>
    [...this.overdueTasks(), ...this.todayTasks()].filter((a) => this.isMine(a.childId)),
  );
  protected readonly myDone = computed(() =>
    this.doneToday().filter((a) => this.isMine(a.childId)),
  );
  protected readonly hasMine = computed(
    () => this.myTurns().length + this.myOpen().length + this.myDone().length > 0,
  );

  // The family groups leave my own chores out: they are in «Mine oppgaver»
  protected readonly otherOverdue = computed(() =>
    this.overdueTasks().filter((a) => !this.isMine(a.childId)),
  );
  protected readonly otherToday = computed(() =>
    this.todayTasks().filter((a) => !this.isMine(a.childId)),
  );
  protected readonly otherDone = computed(() =>
    this.doneToday().filter((a) => !this.isMine(a.childId)),
  );
  protected readonly otherTurnRows = computed(() =>
    this.turnRows().filter((r) => !r.turn.assignmentId || !this.isMine(r.turn.turnChildId)),
  );

  protected readonly today = isoDay();

  protected readonly hasTodayTasks = computed(() => this.todayTasks().length > 0);
  protected readonly hasUpcomingTasks = computed(() => this.upcomingTasks().length > 0);

  /**
   * A group shows its first 10 chores, then «Vis flere» shows the rest (ST-954).
   * «Etter tur» shows 3: its rows are 90 px and none of them is late (ST-2169 § 10)
   */
  private groupLimit(group: HomeGroup): number {
    return group === 'turns' ? 3 : 10;
  }
  private readonly expandedGroups = signal<ReadonlySet<HomeGroup>>(new Set());

  protected shown<T>(group: HomeGroup, tasks: T[]): T[] {
    return this.expandedGroups().has(group) ? tasks : tasks.slice(0, this.groupLimit(group));
  }

  protected hiddenCount(group: HomeGroup, tasks: unknown[]): number {
    return tasks.length - this.shown(group, tasks).length;
  }

  protected showAll(group: HomeGroup): void {
    this.expandedGroups.update((groups) => new Set(groups).add(group));
  }

  /** "tirsdag 6. oktober – 3 av 7 gjort" */
  protected readonly subtitle = computed(() => {
    const done = this.doneToday().length;
    const total = done + this.todayTasks().length + this.overdueTasks().length;
    const date = longDate();
    return total > 0
      ? $localize`:@@home.subtitle:${date}:date: – ${done}:done: av ${total}:total: gjort`
      : date;
  });

  /** "4 oppgaver – 40 poeng" */
  protected readonly leftToday = computed(() => {
    // The count includes other adults' chores; the points are the children's only (ST-3442)
    const open = this.otherToday();
    const points = open.reduce((sum, a) => sum + (a.childIsAdult ? 0 : (a.points ?? 0)), 0);
    return $localize`:@@home.leftToday:${open.length}:count: oppgaver – ${points}:points: poeng`;
  });

  /** One card per child: points total and a chore meter (done, open, late) */
  protected readonly childSummaries = computed<ChildSummary[]>(() => {
    const all = [
      ...this.doneToday().map((a) => [a, 'done'] as const),
      ...this.todayTasks().map((a) => [a, 'open'] as const),
      ...this.overdueTasks().map((a) => [a, 'late'] as const),
    ];
    return (
      this.members()
        .filter((m) => m.role === 'child')
        // One card per name, even if a child shows up both as a login and as a profile
        .filter((m, i, list) => list.findIndex((x) => x.displayName === m.displayName) === i)
        .map((m) => ({
          id: m.userId,
          name: m.displayName || '',
          points: m.points,
          chores: all
            // A child with a login is listed under the user id, so the name is the safe match
            .filter(([a]) => a.childId === m.userId || a.childName === m.displayName)
            .map(([, state]) => state),
        }))
    );
  });

  protected readonly kidColumns = computed(() => childCardColumns(this.childSummaries().length));

  /** 1024 px and wider: desktop A */
  protected readonly desktop = isDesktopSignal();

  /** Every child on the phone; at most four beside the title on desktop */
  protected readonly shownChildren = computed(() =>
    this.desktop()
      ? this.childSummaries().slice(0, DESKTOP_MAX_CHILD_CARDS)
      : this.childSummaries(),
  );

  /** Desktop A shows at most four child cards; the rest are counted on a "+N barn til" tile */
  protected readonly moreChildren = computed(() =>
    Math.max(0, this.childSummaries().length - DESKTOP_MAX_CHILD_CARDS),
  );

  async ngOnInit(): Promise<void> {
    await this.loadData();
  }

  /**
   * Load all data for the home screen
   */
  protected async loadData(): Promise<void> {
    try {
      this.loading.set(true);
      this.error.set(null);

      const user = this.authService.currentUser();
      if (!user) {
        this.error.set('User not authenticated');
        return;
      }

      // Get user's households
      const households = await this.householdService.listHouseholds();
      if (households.length === 0) {
        this.error.set('No household found');
        return;
      }

      // Get active household from store (respects user's selection from switcher)
      let activeHouseholdId = this.householdStore.activeHouseholdId();

      // If no active household, auto-activate the first one
      if (!activeHouseholdId) {
        await this.householdStore.autoActivateHousehold();
        activeHouseholdId = this.householdStore.activeHouseholdId();
      }

      // Find the active household in the list (fallback to first if not found)
      const household = households.find((h) => h.id === activeHouseholdId) || households[0];
      this.householdId.set(household.id);
      this.householdName.set(household.name);
      this.householdCount.set(households.length);
      this.households.set(households);

      // Children and adults (for the edit modal and «Mine oppgaver»), the day, the points
      // and tomorrow, in parallel
      const [childrenData] = await Promise.all([
        this.childrenService.listAssignees(household.id),
        this.loadDay(household.id),
        this.loadMembers(household.id),
        this.loadUpcomingTasks(household.id),
        this.loadTurns(household.id),
      ]);

      this.children.set(childrenData);
    } catch (err) {
      console.error('Failed to load dashboard data:', err);
      this.error.set('Failed to load dashboard. Please try again.');
    } finally {
      this.loading.set(false);
    }
  }

  /** «Bytt husstand»: the chosen household becomes active and the home reloads for it */
  protected async switchHousehold(householdId: string): Promise<void> {
    this.householdSheetOpen.set(false);
    // One switch at a time: a second tap while loading would race the first
    if (this.loading()) return;
    this.householdStore.setActiveHousehold(householdId);
    await this.loadData();
  }

  protected manageHouseholds(): void {
    this.householdSheetOpen.set(false);
    void this.router.navigate(['/households']);
  }

  /** Today's chores and what is left over from the week */
  private async loadDay(householdId: string): Promise<void> {
    const day = await this.householdDay.load(householdId);
    this.todayTasks.set(day.today.filter((a) => a.status === 'pending'));
    this.doneToday.set(day.today.filter((a) => a.status === 'completed'));
    this.overdueTasks.set(day.overdue);
  }

  /** Each child's points total; the cards stay empty if this fails */
  private async loadMembers(householdId: string): Promise<void> {
    try {
      this.members.set(await this.householdService.getHouseholdMembers(householdId));
    } catch (err) {
      console.error('Failed to load points:', err);
    }
  }

  /**
   * Load tomorrow's open chores ("Kommende")
   */
  private async loadUpcomingTasks(householdId: string): Promise<void> {
    try {
      const assignments = await firstValueFrom(
        this.taskService.getHouseholdAssignments(householdId, {
          date: isoDay(1),
          days: 1,
          status: 'pending',
        }),
      );
      // This week's weekly chores are already on today's list (ST-2143)
      const upcoming = assignments.filter((a) => a.ruleType !== 'weekly_rotation');
      this.upcomingTasks.set(upcoming.slice(0, 3));
    } catch (err) {
      console.error('Failed to load upcoming tasks:', err);
    }
  }

  /** «Etter tur»: the group stays away if this fails, like «Kommende» */
  private async loadTurns(householdId: string): Promise<void> {
    try {
      this.turns.set(await this.turnService.turns(householdId));
    } catch (err) {
      console.error('Failed to load turns:', err);
    }
  }

  /** «har turen · neste: Julie», after the name in Ink */
  protected turnMeta(t: TaskTurn): string {
    return $localize`:@@home.turnMeta:har turen · neste: ${nextInTurn(t)?.name ?? ''}:next:`;
  }

  /** The holder's name when the turn is an adult's, for the «Voksen» chip (ST-3442) */
  protected turnAdult(t: TaskTurn): string {
    const adult = this.children().find((c) => c.id === t.turnChildId && c.isAdult);
    return adult?.name ?? '';
  }

  protected turnHolder(t: TaskTurn): string {
    return turnChild(t)?.name ?? '';
  }

  /** The popup moved the turn: the row follows */
  protected onTurnChanged(t: TaskTurn): void {
    this.turns.update((list) => list.map((x) => (x.taskId === t.taskId ? t : x)));
    this.turnPopup.set(t);
  }

  /** Tick a turn off: the child who had it gets the points, and the turn moves on */
  protected async onCompleteTurn(t: TaskTurn): Promise<void> {
    const household = this.householdId();
    if (!t.assignmentId || !household) return;
    this.completingId.set(t.assignmentId);
    try {
      await this.taskService.completeTask(t.assignmentId);
      await Promise.all([
        this.loadTurns(household),
        this.loadDay(household),
        this.loadMembers(household),
      ]);
    } catch (err) {
      console.error('Failed to complete turn:', err);
      this.error.set('Failed to complete task. Please try again.');
    } finally {
      this.completingId.set(null);
    }
  }

  /** "Mathea – i dag" / "Jonas – forfalt i går" */
  protected rowMeta(a: Assignment, overdue = false): string {
    const who = a.childName || $localize`:@@home.anyone:Alle`;
    // Every-other-week and monthly chores stay open 7 days (ST-3467)
    if (!overdue && (a.ruleType === 'weekly_rotation' || a.dueDate)) {
      return $localize`:@@home.deadlineMeta:${who}:who: – frist ${dayWord(a.dueDate ?? a.date)}:day:`;
    }
    return overdue
      ? $localize`:@@home.overdueMeta:${who}:who: – forfalt ${dayWord(a.dueDate ?? a.date)}:day:`
      : $localize`:@@home.openMeta:${who}:who: – ${dayWord(a.date)}:day:`;
  }

  /** "Emma – gjort 16.10" for "Gjort i dag" */
  protected doneMeta(a: Assignment): string {
    const who = a.childName || $localize`:@@home.anyone:Alle`;
    const at = a.completedAt ? ` ${doneWhen(a.completedAt)}` : '';
    return $localize`:@@home.doneMeta:${who}:who: – gjort${at}:at:`;
  }

  /** "Mathea – i morgen" for "Kommende" */
  protected upcomingMeta(a: Assignment): string {
    const who = a.childName || $localize`:@@home.anyone:Alle`;
    return $localize`:@@home.upcomingMeta:${who}:who: – i morgen`;
  }

  protected pointsText(a: { points?: number | null; childIsAdult?: boolean }): string {
    return a.points != null && !a.childIsAdult
      ? $localize`:@@home.points:${a.points}:points: p`
      : '';
  }

  /** Another adult's name gets the «Voksen» chip in the meta line (ST-3442 drawing 3a) */
  protected adultName(a: Assignment): string {
    return a.childIsAdult ? (a.childName ?? '') : '';
  }

  /** «Mine oppgaver»: «i dag» / «forfalt i går», without my own name */
  protected myMeta(a: Assignment): string {
    const last = a.dueDate ?? a.date;
    if (last < this.today) return $localize`:@@home.myOverdueMeta:forfalt ${dayWord(last)}:day:`;
    // Every-other-week and monthly chores stay open 7 days (ST-3467)
    return a.dueDate
      ? $localize`:@@home.myDeadlineMeta:frist ${dayWord(last)}:day:`
      : dayWord(a.date);
  }

  /** «Gjort 14.10» */
  protected myDoneMeta(a: Assignment): string {
    return a.completedAt
      ? $localize`:@@home.myDoneMeta:Gjort ${doneWhen(a.completedAt)}:at:`
      : $localize`:@@home.myDoneNoTime:Gjort`;
  }

  /** «Din tur · neste: Emma»: «Din tur» is the bold part */
  protected myTurnMeta(t: TaskTurn): string {
    return $localize`:@@home.myTurnMeta:· neste: ${nextInTurn(t)?.name ?? ''}:next:`;
  }

  protected doneLabel(title: string): string {
    return $localize`:@@home.doneAria:Ferdig med ${title}:title:`;
  }

  /** «Ferdig» on my own chore: no points; the turn, if any, moves on (ST-3442) */
  protected async onCompleteMine(assignmentId: string, title: string): Promise<void> {
    const household = this.householdId();
    if (!household || this.completingId()) return;
    this.completingId.set(assignmentId);
    try {
      const result = await this.taskService.completeTask(assignmentId);
      this.undoError.set(null);
      this.tick.set({
        assignmentId,
        title,
        doneAt: clockTime(result?.completion?.completedAt ?? new Date()),
        turnTo: result?.turn?.nextChildName ?? null,
      });
      await Promise.all([this.loadDay(household), this.loadTurns(household)]);
    } catch (err) {
      console.error('Failed to complete task:', err);
      this.error.set('Failed to complete task. Please try again.');
    } finally {
      this.completingId.set(null);
    }
  }

  /** «Angre» on the tick screen: the chore (and the turn) come back */
  protected async onUndo(): Promise<void> {
    const tick = this.tick();
    const household = this.householdId();
    if (!tick || !household || this.undoBusy()) return;
    this.undoBusy.set(true);
    this.undoError.set(null);
    try {
      await this.taskService.uncompleteTask(tick.assignmentId);
      this.tick.set(null);
      await Promise.all([this.loadDay(household), this.loadTurns(household)]);
    } catch (err) {
      this.undoError.set(
        err instanceof HttpErrorResponse && err.status === 409
          ? $localize`:@@childDashboard.undoTooLate:Det er for sent å angre denne nå.`
          : $localize`:@@childDashboard.undoFailed:Det gikk ikke å angre. Prøv igjen.`,
      );
    } finally {
      this.undoBusy.set(false);
    }
  }

  protected onTickClosed(): void {
    if (!this.undoBusy()) this.tick.set(null);
  }

  protected reminderNote(a: RemindTarget) {
    return remindNote(this.reminders()[a.id]);
  }

  protected reminderSent(a: RemindTarget): boolean {
    return this.reminders()[a.id]?.status === 'sent';
  }

  protected reminderFailed(a: RemindTarget): boolean {
    return this.reminders()[a.id]?.status === 'failed';
  }

  protected remindLabel(a: RemindTarget): string {
    return $localize`:@@home.remindAria:Minn ${a.childName ?? ''}:name: på ${a.title}:title:`;
  }

  /** «Sendt» still says which chore it belongs to when a screen reader lists the buttons */
  protected remindSentLabel(a: RemindTarget): string {
    return $localize`:@@home.remindSentAria:Påminnelse sendt til ${a.childName ?? ''}:name: om ${a.title}:title:`;
  }

  /**
   * Handle task completion (a parent may still tick a chore off here)
   */
  protected async onCompleteTask(taskId: string): Promise<void> {
    // A chore with sub-tasks is approved in its popup, with the points of the done ones (ST-2074)
    const chore = [...this.todayTasks(), ...this.overdueTasks()].find((t) => t.id === taskId);
    if (chore && hasSubtasks(chore) && !this.reviewing()) {
      this.reviewing.set(chore);
      return;
    }
    this.completingId.set(taskId);
    try {
      await this.taskService.completeTask(taskId);
      this.reviewing.set(null);

      const done =
        this.todayTasks().find((t) => t.id === taskId) ??
        this.overdueTasks().find((t) => t.id === taskId);
      this.todayTasks.update((tasks) => tasks.filter((t) => t.id !== taskId));
      this.overdueTasks.update((tasks) => tasks.filter((t) => t.id !== taskId));
      if (done && done.date === isoDay()) {
        this.doneToday.update((tasks) => [...tasks, { ...done, status: 'completed' }]);
      }

      // The child's points total moved
      const household = this.householdId();
      if (household) void this.loadMembers(household);
    } catch (err) {
      console.error('Failed to complete task:', err);
      this.error.set('Failed to complete task. Please try again.');
    } finally {
      this.completingId.set(null);
    }
  }

  /**
   * «Minn på»: send the reminder for one open chore to the child's phone now
   */
  protected async onRemind(assignmentId: string): Promise<void> {
    const assignment = [
      ...this.overdueTasks(),
      ...this.todayTasks(),
      ...this.turnRows().map((r) => r.remind),
    ].find((t) => t?.id === assignmentId);
    const name = assignment?.childName || $localize`:@@home.remindFallbackName:Barnet`;
    this.remindingId.set(assignmentId);
    this.remindMessage.set(null);
    this.remindAnnounce.set(null);
    // A retry clears the old failure first, so the row never says two things at once
    this.reminders.update((r) => {
      const next = { ...r };
      delete next[assignmentId];
      return next;
    });
    const settle = (state: RemindState) =>
      this.reminders.update((r) => ({ ...r, [assignmentId]: state }));
    try {
      const sent = await this.push.remind(assignmentId);
      if (sent > 0) {
        settle({ status: 'sent', at: new Date() });
        this.remindAnnounce.set($localize`:@@home.remindSent:Påminnelse sendt til ${name}:name:.`);
      } else {
        // No phone to reach is a failure too: it must never look as if it went well
        settle({ status: 'failed' });
        this.remindMessage.set(
          $localize`:@@home.remindNoPhone:${name}:name: har ikke slått på varsler på telefonen ennå.`,
        );
      }
    } catch (err) {
      settle({ status: 'failed' });
      this.remindMessage.set(remindError(err));
    } finally {
      this.remindingId.set(null);
    }
  }

  /**
   * Swipe left «Fjern» (ST-4043): parents only, open occurrences only. A turn dated after
   * today (the new turn after a «Fjern») is not due yet, so it does not swipe
   */
  protected readonly canSkip = computed(() => !this.authService.hasRole('child'));

  protected turnOpen(t: TaskTurn): boolean {
    return !!t.assignmentId && (!t.turnDate || t.turnDate <= isoDay());
  }

  /** The «Angre» sheet after «Fjern»; null hides it */
  protected readonly undo = signal<{ id: string; title: string } | null>(null);

  protected undoText(title: string): string {
    return $localize`:@@home.skippedUndo:Fjernet: ${title}:title:`;
  }

  /** A Forfalt or I dag row: swipe, «⋯» menu */
  protected onRowAct(act: RowAct, a: Assignment): void {
    if (act === 'done') void this.onCompleteTask(a.id);
    else if (act === 'edit') this.onEditTask(a.id);
    else void this.skipRow(a.id, a.title);
  }

  /** «Mine oppgaver»: the parent's own chores have no edit here */
  protected onMineAct(act: RowAct, id: string, title: string): void {
    if (act === 'done') void this.onCompleteMine(id, title);
    else if (act === 'skip') void this.skipRow(id, title);
  }

  protected onTurnAct(act: RowAct, t: TaskTurn): void {
    if (act === 'done') void this.onCompleteTurn(t);
    else if (act === 'edit') this.turnPopup.set(t);
    else if (t.assignmentId) void this.skipRow(t.assignmentId, t.name);
  }

  /** «Fjern denne gangen» in the edit popup (phone one-tap, WCAG 2.5.1) */
  protected onSkipFromEdit(): void {
    const id = this.editingAssignmentId();
    const a = [...this.overdueTasks(), ...this.todayTasks()].find((x) => x.id === id);
    this.closeEditTask();
    if (a) void this.skipRow(a.id, a.title);
  }

  /** The row leaves at once; no points, not missed, and the chore comes back next time */
  private async skipRow(id: string, title: string): Promise<void> {
    const household = this.householdId();
    try {
      await this.taskService.skipAssignment(id);
      this.todayTasks.update((list) => list.filter((t) => t.id !== id));
      this.overdueTasks.update((list) => list.filter((t) => t.id !== id));
      this.undo.set({ id, title });
      // «Etter tur»: the turn stays with the same child, as a new row
      if (household) void this.loadTurns(household);
    } catch (err) {
      console.error('Failed to skip task:', err);
      this.error.set($localize`:@@home.skipFailed:Kunne ikke fjerne oppgaven. Prøv igjen.`);
    }
  }

  /** «Angre»: back where it was; a past day reads «Forfalt» again */
  protected async onUndoSkip(): Promise<void> {
    const u = this.undo();
    const household = this.householdId();
    this.undo.set(null);
    if (!u || !household) return;
    try {
      await this.taskService.unskipAssignment(u.id);
      await Promise.all([this.loadDay(household), this.loadTurns(household)]);
    } catch (err) {
      console.error('Failed to undo skip:', err);
      this.error.set(
        $localize`:@@home.unskipFailed:Kunne ikke angre. Se «Fjernet denne uken» på Oppgaver.`,
      );
    }
  }
  /**
   * Handle task edit - open edit modal with task data
   *
   * The rows on this page are assignments, so the row hands us the
   * assignment id; the task template lives under the assignment's taskId
   * (ST-691: asking for the assignment id gave a 404).
   */
  protected onEditTask(assignmentId: string): void {
    const householdIdValue = this.householdId();
    if (!householdIdValue) return;
    this.editingAssignmentId.set(assignmentId);

    const assignment = [
      ...this.overdueTasks(),
      ...this.todayTasks(),
      ...this.doneToday(),
      ...this.upcomingTasks(),
    ].find((a) => a.id === assignmentId);
    if (!assignment) return;

    this.taskService.getTask(householdIdValue, assignment.taskId).subscribe({
      next: (task) => {
        this.selectedTask.set(task);
        this.editTaskOpen.set(true);
      },
      error: (err) => {
        console.error('Failed to load task:', err);
        this.error.set('Failed to load task details.');
      },
    });
  }

  /**
   * Handle task update from edit modal
   */
  protected onTaskUpdated(data: TaskFormData): void {
    const task = this.selectedTask();
    const householdIdValue = this.householdId();
    if (!task || !householdIdValue) return;

    this.taskService.updateTask(householdIdValue, task.id, data).subscribe({
      next: () => {
        this.editTaskOpen.set(false);
        this.selectedTask.set(null);
        // Reload data to reflect changes
        this.loadData();
      },
      error: (err) => {
        console.error('Failed to update task:', err);
        this.error.set('Failed to update task. Please try again.');
      },
    });
  }

  /**
   * Handle task deletion from edit modal
   */
  protected onTaskDeleted(): void {
    const task = this.selectedTask();
    const householdIdValue = this.householdId();
    if (!task || !householdIdValue) return;

    this.taskService.deleteTask(householdIdValue, task.id).subscribe({
      next: () => {
        this.editTaskOpen.set(false);
        this.selectedTask.set(null);
        // Reload data to reflect changes
        this.loadData();
      },
      error: (err) => {
        console.error('Failed to delete task:', err);
        this.error.set('Failed to delete task. Please try again.');
      },
    });
  }

  /** "+ Ny oppgave" (desktop A, under the left column) */
  protected openCreateTask(): void {
    this.createTaskOpen.set(true);
  }

  protected closeCreateTask(): void {
    this.createTaskOpen.set(false);
  }

  /** Create the chore, then reload so it shows up in its column */
  protected onTaskCreated(data: TaskFormData): void {
    const householdIdValue = this.householdId();
    if (!householdIdValue) return;

    this.taskService
      .createTask(householdIdValue, {
        name: data.name,
        description: data.description,
        points: data.points,
        ruleType: data.ruleType,
        ruleConfig: data.ruleConfig,
        subtasks: data.subtasks,
      })
      .subscribe({
        next: () => {
          this.createTaskOpen.set(false);
          void this.loadData();
        },
        error: (err) => {
          // The modal stays open with what was typed; the page keeps its chores
          console.error('Failed to create task:', err);
          this.remindMessage.set(
            $localize`:@@home.createFailed:Kunne ikke lage oppgaven. Prøv igjen.`,
          );
        },
      });
  }

  /**
   * Close edit task modal
   */
  protected closeEditTask(): void {
    this.editTaskOpen.set(false);
    this.selectedTask.set(null);
    this.editingAssignmentId.set(null);
  }

  protected readonly capitalize = capitalize;
}

/** Why «Minn på» did not go out, in words a parent understands */
function remindError(err: unknown): string {
  if (err instanceof HttpErrorResponse) {
    const conflict = (err.error as { details?: { conflictField?: string } } | null)?.details
      ?.conflictField;
    if (conflict === 'status') {
      return $localize`:@@home.remindNotOpen:Oppgaven er ikke åpen lenger.`;
    }
    if (err.status === 400) {
      return $localize`:@@home.remindServerOff:Påminnelser er ikke slått på i Diddit ennå.`;
    }
  }
  return $localize`:@@home.remindFailed:Kunne ikke sende påminnelsen. Prøv igjen.`;
}
