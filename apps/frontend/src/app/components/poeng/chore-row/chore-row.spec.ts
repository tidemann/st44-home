import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ChoreRow, LONG_PRESS_MS, SWIPE_OUT_MS, type RowAct } from './chore-row';

/** A PointerEvent with the fields the row reads (jsdom has no PointerEvent constructor) */
function pointer(type: string, pointerType: string, x = 100, y = 100): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  return event;
}

describe('ChoreRow', () => {
  let fixture: ComponentFixture<ChoreRow>;
  let row: ChoreRow;
  let pressed: number[];
  let opened: number;

  const card = () => fixture.nativeElement.querySelector('.row') as HTMLElement;
  const title = () => fixture.nativeElement.querySelector('.rowtext-btn') as HTMLButtonElement;

  beforeEach(async () => {
    vi.useFakeTimers();
    await TestBed.configureTestingModule({ imports: [ChoreRow] }).compileComponents();
    fixture = TestBed.createComponent(ChoreRow);
    row = fixture.componentInstance;
    fixture.componentRef.setInput('title', 'Dekke bord');
    fixture.componentRef.setInput('openable', true);
    fixture.componentRef.setInput('pressable', true);
    pressed = [];
    opened = 0;
    row.longPress.subscribe((top) => pressed.push(top));
    row.open.subscribe(() => opened++);
    fixture.detectChanges();
  });

  afterEach(() => {
    // Releases any click a fired press is still holding on the window
    vi.runAllTimers();
    vi.useRealTimers();
  });

  describe('«Alle kan ta den» counter (ST-3957)', () => {
    it('puts the pill first on the grey line', () => {
      fixture.componentRef.setInput('meta', 'Emma sin tur – du kan ta den');
      fixture.componentRef.setInput('counter', 2);
      fixture.detectChanges();
      const line = fixture.nativeElement.querySelector('.rm.with-pill') as HTMLElement;
      expect(line.firstElementChild?.classList).toContain('pill-btn');
      expect(line.firstElementChild?.firstElementChild?.tagName).toBe('APP-TAKE-COUNTER-PILL');
      expect(line.querySelector('.take-pill')?.textContent).toBe('+2');
      expect(line.querySelector('.rm-text')?.textContent).toBe('Emma sin tur – du kan ta den');
    });
    it('the pill is a button that asks the page to open «Hvem ligger foran?», not the chore', () => {
      fixture.componentRef.setInput('meta', 'Din tur – 5 poeng');
      fixture.componentRef.setInput('counter', -1);
      fixture.componentRef.setInput('openable', true);
      fixture.detectChanges();
      let counterOpens = 0;
      let opens = 0;
      fixture.componentInstance.counterOpen.subscribe(() => counterOpens++);
      fixture.componentInstance.open.subscribe(() => opens++);
      const pill = fixture.nativeElement.querySelector('.pill-btn') as HTMLButtonElement;
      expect(pill.getAttribute('aria-label')).toBe('Hvem ligger foran?');
      pill.click();
      expect(counterOpens).toBe(1);
      expect(opens).toBe(0);
      expect(fixture.nativeElement.querySelector('button button')).toBeNull();
      (fixture.nativeElement.querySelector('.rowtext-btn') as HTMLButtonElement).click();
      expect(opens).toBe(1);
    });

    it('draws no pill without a counter', () => {
      fixture.componentRef.setInput('meta', 'Mathea – I dag');
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('app-take-counter-pill')).toBeNull();
      expect(fixture.nativeElement.querySelector('.rm')?.textContent).toContain('Mathea – I dag');
    });
  });

  describe('box (ST-1413)', () => {
    it('shows the empty box by default', () => {
      expect(fixture.nativeElement.querySelector('.cb')).not.toBeNull();
    });

    it('hides the empty box when box is false', () => {
      fixture.componentRef.setInput('box', false);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.cb')).toBeNull();
    });
  });

  describe('adultName (ST-3442)', () => {
    it('shows Voksen after the adult name in the meta line', () => {
      fixture.componentRef.setInput('meta', 'Kari – I dag');
      fixture.componentRef.setInput('adultName', 'Kari');
      fixture.detectChanges();

      const meta = fixture.nativeElement.querySelector('.rm') as HTMLElement;
      const chip = meta.querySelector('.adult-chip');
      expect(chip).not.toBeNull();
      expect(chip?.textContent?.trim()).toBe('Voksen');
      expect(meta.textContent?.replace(/\s+/g, ' ').trim()).toBe('Kari Voksen – I dag');
    });

    it('does not show Voksen when adultName is empty', () => {
      fixture.componentRef.setInput('meta', 'Emma – I dag');
      fixture.componentRef.setInput('adultName', '');
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.adult-chip')).toBeNull();
    });

    it('leaves the meta line unchanged when the adult name is not at the start', () => {
      fixture.componentRef.setInput('meta', 'Emma – I dag');
      fixture.componentRef.setInput('adultName', 'Kari');
      fixture.detectChanges();

      const meta = fixture.nativeElement.querySelector('.rm') as HTMLElement;
      expect(meta.querySelector('.adult-chip')).toBeNull();
      expect(meta.textContent?.replace(/\s+/g, ' ').trim()).toBe('Emma – I dag');
    });
  });

  describe('long press (ST-1391)', () => {
    it('draws the held line at once and fires after 500 ms', () => {
      title().dispatchEvent(pointer('pointerdown', 'touch'));
      fixture.detectChanges();
      expect(card().classList).toContain('held');

      vi.advanceTimersByTime(LONG_PRESS_MS - 1);
      expect(pressed.length).toBe(0);
      vi.advanceTimersByTime(1);
      fixture.detectChanges();

      expect(pressed.length).toBe(1);
      expect(card().classList).not.toContain('held');
    });

    it('swallows the click after the lift, so the row does not also open', () => {
      title().dispatchEvent(pointer('pointerdown', 'touch'));
      vi.advanceTimersByTime(LONG_PRESS_MS);
      window.dispatchEvent(pointer('pointerup', 'touch'));
      title().click();
      expect(opened).toBe(0);

      // The next tap is a tap again
      title().click();
      expect(opened).toBe(1);
    });

    it('a short tap still opens the row', () => {
      title().dispatchEvent(pointer('pointerdown', 'touch'));
      vi.advanceTimersByTime(200);
      card().dispatchEvent(pointer('pointerup', 'touch'));
      title().click();
      fixture.detectChanges();

      vi.advanceTimersByTime(LONG_PRESS_MS);
      expect(pressed.length).toBe(0);
      expect(opened).toBe(1);
      expect(card().classList).not.toContain('held');
    });

    it('scroll wins: moving more than 10 px cancels the press', () => {
      title().dispatchEvent(pointer('pointerdown', 'touch', 100, 100));
      card().dispatchEvent(pointer('pointermove', 'touch', 100, 112));
      fixture.detectChanges();
      vi.advanceTimersByTime(LONG_PRESS_MS);

      expect(pressed.length).toBe(0);
      expect(card().classList).not.toContain('held');
    });

    it('a small wobble under 10 px is still a press', () => {
      title().dispatchEvent(pointer('pointerdown', 'touch', 100, 100));
      card().dispatchEvent(pointer('pointermove', 'touch', 104, 106));
      vi.advanceTimersByTime(LONG_PRESS_MS);
      expect(pressed.length).toBe(1);
    });

    it('the browser taking over the scroll (pointercancel) cancels the press', () => {
      title().dispatchEvent(pointer('pointerdown', 'touch'));
      card().dispatchEvent(pointer('pointercancel', 'touch'));
      vi.advanceTimersByTime(LONG_PRESS_MS);
      expect(pressed.length).toBe(0);
    });

    it('a mouse has no long press: desktop is unchanged', () => {
      title().dispatchEvent(pointer('pointerdown', 'mouse'));
      fixture.detectChanges();
      vi.advanceTimersByTime(LONG_PRESS_MS);

      expect(pressed.length).toBe(0);
      expect(card().classList).not.toContain('held');
    });

    it('a row that is not pressable does nothing and draws no line', () => {
      fixture.componentRef.setInput('pressable', false);
      fixture.detectChanges();
      title().dispatchEvent(pointer('pointerdown', 'touch'));
      fixture.detectChanges();
      vi.advanceTimersByTime(LONG_PRESS_MS);

      expect(pressed.length).toBe(0);
      expect(card().classList).not.toContain('held');
    });

    it('the tick-off box keeps its own tap', () => {
      fixture.componentRef.setInput('checkable', true);
      fixture.detectChanges();
      const box = fixture.nativeElement.querySelector('button.cb') as HTMLElement;
      box.dispatchEvent(pointer('pointerdown', 'touch'));
      vi.advanceTimersByTime(LONG_PRESS_MS);
      expect(pressed.length).toBe(0);
    });

    it('stops the touch context menu, never the desktop right-click', () => {
      const touch = pointer('contextmenu', 'touch');
      card().dispatchEvent(touch);
      expect(touch.defaultPrevented).toBe(true);

      const mouse = pointer('contextmenu', 'mouse');
      card().dispatchEvent(mouse);
      expect(mouse.defaultPrevented).toBe(false);
    });
  });

  describe('row menu (ST-4043)', () => {
    const items = () =>
      fixture.nativeElement.querySelectorAll(
        '.menu [role="menuitem"]',
      ) as NodeListOf<HTMLButtonElement>;

    it('offers three actions and emits skip from the last one', () => {
      fixture.componentRef.setInput('menu', true);
      fixture.componentRef.setInput('canDone', true);
      fixture.componentRef.setInput('canSkip', true);
      fixture.componentRef.setInput('openable', true);
      fixture.detectChanges();
      const actions: RowAct[] = [];
      row.act.subscribe((action: RowAct) => actions.push(action));
      (fixture.nativeElement.querySelector('.more') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(items()).toHaveLength(3);
      expect(items()[2].textContent?.trim()).toBe('Fjern denne gangen');
      items()[2].click();
      expect(actions).toEqual(['skip']);
    });

    it('emits open, not act, for Rediger oppgaven', () => {
      fixture.componentRef.setInput('menu', true);
      fixture.componentRef.setInput('canDone', true);
      fixture.componentRef.setInput('canSkip', true);
      fixture.componentRef.setInput('openable', true);
      fixture.detectChanges();
      const actions: RowAct[] = [];
      row.act.subscribe((action: RowAct) => actions.push(action));
      (fixture.nativeElement.querySelector('.more') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(items()[1].textContent?.trim()).toBe('Rediger oppgaven');
      items()[1].click();
      expect(opened).toBe(1);
      expect(actions).toEqual([]);
    });

    it('has no more button when menu is false', () => {
      fixture.componentRef.setInput('menu', false);
      fixture.componentRef.setInput('canDone', true);
      fixture.componentRef.setInput('canSkip', true);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.more')).toBeNull();
    });
  });

  describe('select mode (ST-1343)', () => {
    beforeEach(() => {
      fixture.componentRef.setInput('selectable', true);
      fixture.detectChanges();
    });

    it('the whole row is one checkbox named by its title', () => {
      const box = fixture.nativeElement.querySelector('[role="checkbox"]') as HTMLButtonElement;
      expect(box.getAttribute('aria-checked')).toBe('false');
      expect(box.textContent).toContain('Dekke bord');

      fixture.componentRef.setInput('selected', true);
      fixture.detectChanges();
      expect(box.getAttribute('aria-checked')).toBe('true');
      expect(box.querySelector('.cb.on svg')).toBeTruthy();
    });

    it('a tap toggles, it does not open', () => {
      let toggled = 0;
      row.pick.subscribe(() => toggled++);
      (fixture.nativeElement.querySelector('[role="checkbox"]') as HTMLElement).click();
      expect(toggled).toBe(1);
      expect(opened).toBe(0);
    });
  });

  describe('swipe slide-out (ST-4043)', () => {
    it('a row destroyed during the slide-out emits nothing', () => {
      fixture.componentRef.setInput('canDone', true);
      fixture.detectChanges();
      const actions: RowAct[] = [];
      row.act.subscribe((action: RowAct) => actions.push(action));
      // Angular drops an emit on a destroyed output but warns (NG0953): the timer must be gone
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      card().dispatchEvent(pointer('pointerdown', 'touch', 100, 100));
      card().dispatchEvent(pointer('pointermove', 'touch', 300, 100));
      card().dispatchEvent(pointer('pointerup', 'touch', 300, 100));
      fixture.destroy();
      vi.advanceTimersByTime(SWIPE_OUT_MS + 50);
      expect(actions).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('a row still there emits done after the slide-out', () => {
      fixture.componentRef.setInput('canDone', true);
      fixture.detectChanges();
      const actions: RowAct[] = [];
      row.act.subscribe((action: RowAct) => actions.push(action));
      card().dispatchEvent(pointer('pointerdown', 'touch', 100, 100));
      card().dispatchEvent(pointer('pointermove', 'touch', 300, 100));
      card().dispatchEvent(pointer('pointerup', 'touch', 300, 100));
      vi.advanceTimersByTime(SWIPE_OUT_MS + 50);
      expect(actions).toEqual(['done']);
    });

    it('releases the click guard soon after the lift, so «Angre» answers the first tap (ST-4062)', () => {
      fixture.componentRef.setInput('canSkip', true);
      fixture.detectChanges();
      const outside = document.createElement('button');
      document.body.append(outside);
      let taps = 0;
      outside.addEventListener('click', () => taps++);
      card().dispatchEvent(pointer('pointerdown', 'touch', 300, 100));
      card().dispatchEvent(pointer('pointermove', 'touch', 100, 100));
      card().dispatchEvent(pointer('pointerup', 'touch', 100, 100));
      // A phone sends no click after a swipe, so nothing uses up the guard
      vi.advanceTimersByTime(SWIPE_OUT_MS + 450);
      outside.click();
      expect(taps).toBe(1);
      outside.remove();
    });

    it('still swallows a click that comes right after the swipe lift (ST-4062)', () => {
      fixture.componentRef.setInput('canSkip', true);
      fixture.detectChanges();
      const outside = document.createElement('button');
      document.body.append(outside);
      let taps = 0;
      outside.addEventListener('click', () => taps++);
      card().dispatchEvent(pointer('pointerdown', 'pen', 300, 100));
      card().dispatchEvent(pointer('pointermove', 'pen', 100, 100));
      card().dispatchEvent(pointer('pointerup', 'pen', 100, 100));
      vi.advanceTimersByTime(100);
      outside.click();
      expect(taps).toBe(0);
      outside.remove();
    });
  });
});
