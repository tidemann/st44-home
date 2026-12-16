import '@angular/localize/init';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { Modal } from '../modals/modal/modal';
import { TakeCounterPill } from '../take-counter-pill/take-counter-pill';
import { TakeCounterService, type TakeCounters } from '../../services/take-counter.service';
import { joinOg } from '../../utils/chore-dates';

const SINCE = new Intl.DateTimeFormat('nb-NO', { day: 'numeric', month: 'long' });

/**
 * «Alle kan ta den» (ST-3957, sheets on ST-3957): whose turn it is, «Hvem ligger foran?» with
 * everyone's +N/−N, and for parents «Nullstill tellerne» behind a question.
 */
@Component({
  selector: 'app-take-counter-popup',
  imports: [Modal, TakeCounterPill],
  templateUrl: './take-counter-popup.html',
  styleUrl: './take-counter-popup.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TakeCounterPopup {
  private readonly service = inject(TakeCounterService);

  readonly householdId = input.required<string>();
  /** The chore; null closes the popup */
  readonly taskId = input<string | null>(null);
  readonly taskName = input<string>('');
  /** Who has the turn now; null leaves out «Tur nå» */
  readonly turnName = input<string | null>(null);
  /** Only parents may reset the count */
  readonly canReset = input<boolean>(false);

  readonly closed = output<void>();
  /** The count starts at 0 again; carries the new counters */
  readonly counterReset = output<TakeCounters>();

  protected readonly counters = signal<TakeCounters | null>(null);
  protected readonly confirming = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  /** Ahead first: the order answers «Hvem ligger foran?» */
  protected readonly rows = computed(() =>
    [...(this.counters()?.rows ?? [])].sort((a, b) => b.counter - a.counter),
  );

  protected readonly title = computed(() =>
    this.confirming()
      ? $localize`:@@takeCounterPopup.resetTitle:Nullstille tellerne?`
      : this.taskName(),
  );

  protected readonly turnLine = computed(() => {
    const name = this.turnName();
    return name
      ? $localize`:@@takeCounterPopup.turnLine:${name}:name: har turen. Alle kan ta den.`
      : '';
  });

  protected readonly sinceLine = computed(() => {
    const since = this.counters()?.since;
    if (!since) return '';
    const day = SINCE.format(new Date(since));
    return $localize`:@@takeCounterPopup.since:Telt siden ${day}:day:. +2 er to ganger mer enn sin del, −2 er to ganger mindre.`;
  });

  protected readonly resetLine = computed(() => {
    const names = joinOg(
      (this.counters()?.rows ?? []).map((row) => row.name),
      $localize`:@@takeCounterPopup.and:og`,
    );
    return $localize`:@@takeCounterPopup.resetBody:${names}:names: starter på 0 igjen i «${this.taskName()}:task:». Turen og historikken blir som de er.`;
  });

  constructor() {
    effect(() => {
      const taskId = this.taskId();
      if (!taskId) return;
      this.confirming.set(false);
      this.error.set(null);
      void this.load(taskId);
    });
  }

  private async load(taskId: string): Promise<void> {
    this.counters.set(null);
    try {
      const counters = await this.service.counters(this.householdId(), taskId);
      if (this.taskId() === taskId) this.counters.set(counters);
    } catch {
      if (this.taskId() === taskId) {
        this.error.set(
          $localize`:@@takeCounterPopup.loadError:Fikk ikke hentet tellerne. Prøv igjen.`,
        );
      }
    }
  }

  /** «Gjort 6 av 12» */
  protected doneLine(done: number): string {
    const total = this.counters()?.total ?? 0;
    return $localize`:@@takeCounterPopup.done:Gjort ${done}:done: av ${total}:total:`;
  }

  protected askReset(): void {
    this.error.set(null);
    this.confirming.set(true);
  }

  protected async onReset(): Promise<void> {
    const taskId = this.taskId();
    if (!taskId || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const counters = await this.service.reset(this.householdId(), taskId);
      this.counters.set(counters);
      this.confirming.set(false);
      this.counterReset.emit(counters);
    } catch {
      this.error.set(
        $localize`:@@takeCounterPopup.resetError:Fikk ikke nullstilt tellerne. Prøv igjen.`,
      );
    } finally {
      this.busy.set(false);
    }
  }
}
