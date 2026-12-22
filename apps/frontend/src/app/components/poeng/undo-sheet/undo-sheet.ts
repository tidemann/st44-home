import '@angular/localize/init';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  output,
} from '@angular/core';

/** How long «Angre» shows after «Fjern» (ST-4043) */
export const UNDO_MS = 5000;

/**
 * «Angre» sheet (ST-4043, drawn on ST-4040 drawing 2)
 *
 * A non-blocking sheet: «Fjernet: <tittel>», at most 2 lines then «…», and «Angre». It is
 * announced politely and never takes focus. It goes after 5 s, but stays while it has focus or
 * a finger or the mouse on it (WCAG 2.2.1; «Fjernet denne uken» is the way back with no limit).
 * Phone: 8 px above the nav. PC: at the bottom of the list column it belongs to.
 */
@Component({
  selector: 'app-undo-sheet',
  templateUrl: './undo-sheet.html',
  styleUrl: './undo-sheet.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(focusin)': 'hold()',
    '(focusout)': 'release()',
    '(pointerenter)': 'hold()',
    '(pointerleave)': 'release()',
  },
})
export class UndoSheet {
  /** The whole message, e.g. «Fjernet: Rydde rommet» */
  text = input.required<string>();

  /** Changes with each new «Fjern», so the same title starts the 5 s again */
  key = input<unknown>(undefined);

  /** Tapped «Angre» */
  undo = output<void>();

  /** The 5 s are up */
  gone = output<void>();

  private timer: ReturnType<typeof setTimeout> | null = null;
  private held = false;

  constructor() {
    // A new message starts the 5 s again
    effect(() => {
      this.text();
      this.key();
      this.arm();
    });
    inject(DestroyRef).onDestroy(() => this.clear());
  }

  protected hold(): void {
    this.held = true;
    this.clear();
  }

  protected release(): void {
    this.held = false;
    this.arm();
  }

  protected onUndo(): void {
    this.clear();
    this.undo.emit();
  }

  private arm(): void {
    this.clear();
    if (this.held) return;
    this.timer = setTimeout(() => this.gone.emit(), UNDO_MS);
  }

  private clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
