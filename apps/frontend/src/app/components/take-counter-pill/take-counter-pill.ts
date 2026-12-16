import '@angular/localize/init';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

@Component({
  selector: 'app-take-counter-pill',
  template:
    '<span class="take-pill" [class.ahead]="count() > 0" [class.behind]="count() < 0" [attr.aria-label]="label()" role="img">{{ text() }}</span>',
  styleUrl: './take-counter-pill.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TakeCounterPill {
  count = input.required<number>();

  protected readonly text = computed(() => {
    const n = this.count();
    return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0';
  });

  protected readonly label = computed(() => {
    const n = this.count();
    if (n > 0) return $localize`:@@takeCounter.ahead:${n}:count: foran`;
    if (n < 0) return $localize`:@@takeCounter.behind:${Math.abs(n)}:count: bak`;
    return $localize`:@@takeCounter.even:I rute`;
  });
}
