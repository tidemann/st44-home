import '@angular/localize/init';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

/** «Alle kan ta den» (ST-3957): the yes/no row in Ny oppgave / Rediger for chores with turns */
@Component({
  selector: 'app-take-switch',
  templateUrl: './take-switch.html',
  styleUrl: './take-switch.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TakeSwitch {
  readonly on = input(false);
  readonly onChange = output<boolean>();

  protected toggle(): void {
    this.onChange.emit(!this.on());
  }

  protected readonly line = computed(() =>
    this.on()
      ? $localize`:@@takeSwitch.onLine:Alle i rotasjonen kan gjøre den. Hver får en teller: +2 er to ganger foran, −1 er én bak.`
      : $localize`:@@takeSwitch.offLine:Bare den som har turen, kan gjøre den.`,
  );
}
