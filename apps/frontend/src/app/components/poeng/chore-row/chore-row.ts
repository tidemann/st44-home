import '@angular/localize/init';
import {
  Component,
  ChangeDetectionStrategy,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { TakeCounterPill } from '../../take-counter-pill/take-counter-pill';

/** A swipe starts only after the finger has moved this far, mostly sideways (ST-4043) */
export const SWIPE_START_PX = 10;
/** Lifting past this share of the row's width commits the swipe; below it springs back */
export const SWIPE_COMMIT = 0.4;
/** The slide-out after a committed swipe */
export const SWIPE_OUT_MS = 180;

/** What a swipe or the «⋯» menu asks the page to do */
export type RowAct = 'done' | 'skip' | 'edit';

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

/** The Android and iOS long-press threshold (ST-1391) */
export const LONG_PRESS_MS = 500;
/** A finger that moves further than this is scrolling, and scroll always wins */
export const LONG_PRESS_SLOP_PX = 10;

/**
 * Poeng chore row (guide: Cards and rows)
 *
 * White 68 px card: checkbox, title over a who-and-when line, then either the
 * points in amber ink or a projected row action (`[row-action]`, e.g. «Ferdig»).
 * Overdue rows keep the white fill and get a 2 px rust border; done rows show a
 * green tick and say when ("Gjort 16.10"), never a tick alone.
 *
 * In select mode (`selectable`) the whole row is one checkbox (ST-1343). A
 * `pressable` row starts select mode on a 500 ms touch press: a 2 px Ink line
 * inside the card while the finger is down, and the tap that follows the lift is
 * swallowed so the row does not also open (ST-1391).
 */
@Component({
  selector: 'app-chore-row',
  imports: [NgTemplateOutlet, TakeCounterPill],
  templateUrl: './chore-row.html',
  styleUrl: './chore-row.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[class.wrap-meta]': 'wrapMeta()',
    '[class.swipe-open]': 'offset() !== 0',
    '(document:pointerdown)': 'onDocumentPointerDown($event)',
  },
})
export class ChoreRow {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Chore title (Body 16/600) */
  title = input.required<string>();

  /** Who and when, e.g. "Mathea – I dag" (Meta sm 13/500) */
  meta = input<string>('');

  /** Bold words before the meta line, e.g. the name in «**Emma** har turen» (ST-2075) */
  metaStrong = input<string>('');

  /** An adult's name at the start of the meta line gets a «Voksen» chip after it (ST-3442) */
  adultName = input<string>('');

  protected readonly adultSplit = computed(() => {
    const name = this.adultName();
    const meta = this.meta();
    return name && meta.startsWith(name) ? { name, rest: meta.slice(name.length) } : null;
  });

  /** Rust border and rust meta line */
  overdue = input<boolean>(false);

  /** Green tick instead of the empty box */
  done = input<boolean>(false);

  /** Right-hand points text, e.g. "5 p" or "+10". Empty hides it */
  points = input<string>('');

  /** The checkbox is a real control that completes the chore */
  checkable = input<boolean>(false);

  /** The checkbox is busy (request in flight) */
  busy = input<boolean>(false);

  /** The title area opens the chore (edit) */
  openable = input<boolean>(false);

  /** Draws the empty box when the row is neither checkable nor done. Off for template rows (ST-1413) */
  box = input<boolean>(true);

  /**
   * A line under the row, inside the card: «Påminnelse sendt 16.49» with a green
   * tick, or a failure in rust with a warning sign (ST-1066, option C). Null hides it
   */
  note = input<{ text: string; tone: 'done' | 'overdue' | 'plain' } | null>(null);

  /**
   * «Etter tur» on Hjem (ST-2180): title and points on line 1; the meta line and the row
   * action on line 2, from 34 px. The meta line wraps there instead of being cut
   */
  turn = input<boolean>(false);

  /** The meta line wraps instead of being cut with «…» («Alle oppgaver», ST-3467) */
  wrapMeta = input<boolean>(false);

  /**
   * «Alle kan ta den» (ST-3957): the +N / −N pill, first on the grey line; the line wraps
   * beside it. Null hides it
   */
  counter = input<number | null>(null);

  /** Tapped the counter pill: the page opens «Hvem ligger foran?» */
  counterOpen = output<void>();

  /** Ticked the box */
  check = output<void>();

  /** Select mode: the whole row is a checkbox (ST-1343) */
  selectable = input<boolean>(false);

  /** Ticked in select mode */
  selected = input<boolean>(false);

  /** A long touch press starts select mode (ST-1391). Off for rows with no live template */
  pressable = input<boolean>(false);

  /** Tapped the row in select mode */
  pick = output<void>();

  /** Held for 500 ms; carries the card's top edge in the viewport, so the page can keep it there */
  longPress = output<number>();

  /** Tapped the title area */
  open = output<void>();

  /**
   * Swipe right = «Gjort» (ST-4043): the same action as the tick box. Open occurrences only
   * (Forfalt, I dag, Etter tur); also «Merk som gjort» in the «⋯» menu
   */
  canDone = input<boolean>(false);

  /** Swipe left = «Fjern» this time only (ST-4043). Parents only; also in the «⋯» menu */
  canSkip = input<boolean>(false);

  /** PC (≥ 1024): the «⋯» button with «Merk som gjort», «Rediger oppgaven», «Fjern denne gangen» */
  menu = input<boolean>(false);

  /** Swiped past 40 % or picked in the «⋯» menu */
  act = output<RowAct>();

  /** The finger is down on the row: draws the 2 px Ink line */
  protected readonly held = signal(false);

  /** How far the row is pulled sideways, in px; 0 at rest */
  protected readonly offset = signal(0);

  /** The finger is pulling the row: no transition, so it follows the finger */
  protected readonly dragging = signal(false);

  /** Past 40 %: lifting the finger now commits */
  protected readonly armed = computed(() => {
    const width = this.host.nativeElement.offsetWidth || 1;
    return Math.abs(this.offset()) >= width * SWIPE_COMMIT;
  });

  protected readonly menuOpen = signal(false);

  private readonly menuButton = viewChild<ElementRef<HTMLButtonElement>>('menuBtn');
  private readonly menuItems = viewChildren<ElementRef<HTMLButtonElement>>('menuItem');

  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The 180 ms slide-out before «act»; cleared if the row goes first (ST-4043) */
  private slideOut: ReturnType<typeof setTimeout> | null = null;
  private start: { x: number; y: number } | null = null;
  /** Where a possible swipe started; null once the finger scrolls or lifts */
  private swipeStart: { x: number; y: number; id: number } | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.cancelPress();
      if (this.slideOut !== null) clearTimeout(this.slideOut);
    });
  }

  protected readonly checkLabel = (title: string) =>
    $localize`:@@choreRow.check:Merk som ferdig: ${title}:title:`;

  protected readonly menuLabel = (title: string) =>
    $localize`:@@choreRow.moreLabel:Flere valg for ${title}:title:`;

  protected readonly swipes = computed(() => this.canDone() || this.canSkip());

  protected onPointerDown(event: PointerEvent): void {
    if (this.selectable()) return;
    // A swipe is for a finger; the mouse has the «⋯» menu (ST-4043)
    if (this.swipes() && event.pointerType !== 'mouse' && !this.menuOpen()) {
      this.swipeStart = { x: event.clientX, y: event.clientY, id: event.pointerId };
    }
    // A mouse has no long press: desktop is unchanged (ST-1391)
    if (!this.pressable() || event.pointerType === 'mouse') return;
    // The tick-off box and a row action keep their own tap
    const target = event.target as HTMLElement | null;
    if (target?.closest('.cb, [row-action], .more')) return;

    this.cancelPress();
    this.start = { x: event.clientX, y: event.clientY };
    this.held.set(true);
    this.timer = setTimeout(() => this.firePress(), LONG_PRESS_MS);
  }

  protected onPointerMove(event: PointerEvent): void {
    if (this.start) {
      const dx = event.clientX - this.start.x;
      const dy = event.clientY - this.start.y;
      if (Math.hypot(dx, dy) > LONG_PRESS_SLOP_PX) this.cancelPress();
    }
    this.moveSwipe(event);
  }

  protected onPointerUp(event: PointerEvent): void {
    this.cancelPress();
    this.endSwipe(event, true);
  }

  protected onPointerCancel(event: PointerEvent): void {
    this.cancelPress();
    this.endSwipe(event, false);
  }

  /** Starts only after ~10 px mostly sideways; vertical scrolling wins (ST-4043) */
  private moveSwipe(event: PointerEvent): void {
    const s = this.swipeStart;
    if (!s || s.id !== event.pointerId) return;
    const dx = event.clientX - s.x;
    const dy = event.clientY - s.y;
    if (!this.dragging()) {
      if (Math.hypot(dx, dy) < SWIPE_START_PX) return;
      const sideways = Math.abs(dx) > Math.abs(dy) * 1.5;
      const allowed = dx > 0 ? this.canDone() : this.canSkip();
      if (!sideways || !allowed) {
        // Scrolling, or a direction this person cannot use: the row stays put
        this.swipeStart = null;
        return;
      }
      this.dragging.set(true);
      (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
    }
    const width = this.host.nativeElement.offsetWidth || 1;
    const min = this.canSkip() ? -width : 0;
    const max = this.canDone() ? width : 0;
    this.offset.set(Math.min(max, Math.max(min, dx)));
  }

  private endSwipe(event: PointerEvent, lifted: boolean): void {
    const s = this.swipeStart;
    if (!s || s.id !== event.pointerId) return;
    this.swipeStart = null;
    if (!this.dragging()) return;
    // The lift that ends a swipe must not also tap what is under the finger
    swallowNextClick(true);
    const commit = lifted && this.armed();
    const dir = this.offset() > 0 ? 1 : -1;
    this.dragging.set(false);
    if (!commit) {
      this.offset.set(0);
      return;
    }
    navigator.vibrate?.(10);
    const which: RowAct = dir > 0 ? 'done' : 'skip';
    if (prefersReducedMotion()) {
      // Reduced motion: no slide-out, the row just leaves
      this.finish(which);
      return;
    }
    this.offset.set(dir * (this.host.nativeElement.offsetWidth || 1));
    this.slideOut = setTimeout(() => {
      this.slideOut = null;
      this.finish(which);
    }, SWIPE_OUT_MS);
  }

  /** Back at rest without a transition: the page removes the row, or it stays if the call fails */
  private finish(which: RowAct): void {
    this.dragging.set(true);
    this.offset.set(0);
    this.act.emit(which);
    requestAnimationFrame(() => this.dragging.set(false));
  }

  protected toggleMenu(): void {
    if (this.menuOpen()) {
      this.closeMenu(true);
      return;
    }
    this.menuOpen.set(true);
    // Focus the first item once the menu is drawn
    requestAnimationFrame(() => this.menuItems()[0]?.nativeElement.focus());
  }

  protected closeMenu(refocus: boolean): void {
    this.menuOpen.set(false);
    if (refocus) this.menuButton()?.nativeElement.focus();
  }

  protected pickMenu(which: RowAct): void {
    this.closeMenu(true);
    if (which === 'edit') this.open.emit();
    else this.act.emit(which);
  }

  /** Arrow keys move between the items, Escape closes and puts focus back on «⋯» */
  protected onMenuKey(event: KeyboardEvent): void {
    const items = this.menuItems().map((r) => r.nativeElement);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = (at + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (at - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.closeMenu(true);
      return;
    } else if (event.key === 'Tab') {
      this.closeMenu(false);
      return;
    }
    if (next >= 0) {
      event.preventDefault();
      items[next]?.focus();
    }
  }

  /** A tap or click outside the open menu closes it */
  protected onDocumentPointerDown(event: PointerEvent): void {
    if (!this.menuOpen()) return;
    const target = event.target as Node | null;
    if (target && this.host.nativeElement.querySelector('.more-wrap')?.contains(target)) return;
    this.closeMenu(false);
  }

  /** Lift before 500 ms, a scroll taking over (pointercancel) or leaving the row */
  protected cancelPress(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.start = null;
    this.held.set(false);
  }

  /** Kills Android Chrome's own long-press menu, but never the desktop right-click */
  protected onContextMenu(event: Event): void {
    const type = (event as PointerEvent).pointerType;
    if (this.pressable() && (type === 'touch' || type === 'pen' || this.timer !== null)) {
      event.preventDefault();
    }
  }

  private firePress(): void {
    const top = this.host.nativeElement.getBoundingClientRect().top;
    this.cancelPress();
    swallowNextClick();
    navigator.vibrate?.(10);
    this.longPress.emit(top);
  }
}

/**
 * A long press must never also open the row (ST-1391). Select mode re-draws the list under
 * the finger, so the click after the lift can land on another row: catch it on the window,
 * in the capture phase. Released shortly after the lift if no click comes.
 */
function swallowNextClick(lifted = false): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    clearTimeout(timer);
    window.removeEventListener('click', swallow, true);
    window.removeEventListener('pointerup', onLift, true);
  };
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    release();
  };
  const onLift = () => {
    clearTimeout(timer);
    timer = setTimeout(release, 400);
  };
  window.addEventListener('click', swallow, true);
  if (lifted) {
    // Called from inside the lift (a swipe, ST-4062): its click comes now or never
    timer = setTimeout(release, 400);
    return;
  }
  window.addEventListener('pointerup', onLift, true);
  // Never hold on to a click for long, whatever the browser does
  timer = setTimeout(release, 5000);
}
