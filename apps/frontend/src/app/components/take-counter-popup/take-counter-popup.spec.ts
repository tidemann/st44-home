import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TakeCounterPopup } from './take-counter-popup';
import { TakeCounterService, type TakeCounters } from '../../services/take-counter.service';

const COUNTERS: TakeCounters = {
  taskId: 'task-1',
  since: '2026-12-02T09:00:00.000Z',
  total: 12,
  rows: [
    { childId: 'c-emma', name: 'Emma', done: 2, counter: -2 },
    { childId: 'c-jonas', name: 'Jonas', done: 6, counter: 2 },
    { childId: 'c-mathea', name: 'Mathea', done: 4, counter: 0 },
  ],
};

describe('TakeCounterPopup', () => {
  let fixture: ComponentFixture<TakeCounterPopup>;
  let service: { counters: ReturnType<typeof vi.fn>; reset: ReturnType<typeof vi.fn> };

  const root = () => document.body;
  const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim();

  async function open(canReset: boolean): Promise<void> {
    fixture = TestBed.createComponent(TakeCounterPopup);
    fixture.componentRef.setInput('householdId', 'h-1');
    fixture.componentRef.setInput('taskName', 'Tømme oppvaskmaskinen');
    fixture.componentRef.setInput('turnName', 'Emma');
    fixture.componentRef.setInput('canReset', canReset);
    fixture.componentRef.setInput('taskId', 'task-1');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(() => {
    service = {
      counters: vi.fn().mockResolvedValue(COUNTERS),
      reset: vi
        .fn()
        .mockResolvedValue({
          ...COUNTERS,
          rows: COUNTERS.rows.map((r) => ({ ...r, done: 0, counter: 0 })),
        }),
    };
    TestBed.configureTestingModule({
      imports: [TakeCounterPopup],
      providers: [{ provide: TakeCounterService, useValue: service }],
    });
  });

  it('shows the turn, everyone ahead first with «Gjort N av 12», and since when', async () => {
    await open(false);
    expect(service.counters).toHaveBeenCalledWith('h-1', 'task-1');
    expect(text(root().querySelector('.tc-now'))).toBe('Emma har turen. Alle kan ta den.');
    const rows = [...root().querySelectorAll('[data-take-row]')].map(text);
    expect(rows).toEqual([
      'JJonasGjort 6 av 12+2',
      'MMatheaGjort 4 av 120',
      'EEmmaGjort 2 av 12−2',
    ]);
    expect(text(root().querySelector('.tc-since'))).toBe(
      'Telt siden 2. desember. +2 er to ganger mer enn sin del, −2 er to ganger mindre.',
    );
  });

  it('a child has no «Nullstill tellerne»', async () => {
    await open(false);
    expect(root().querySelector('[data-take-reset]')).toBeNull();
  });

  it('a parent resets after the question, and Avbryt goes back without resetting', async () => {
    await open(true);
    const resetSpy = vi.fn();
    fixture.componentInstance.counterReset.subscribe(resetSpy);

    root().querySelector<HTMLButtonElement>('[data-take-reset]')!.click();
    fixture.detectChanges();
    expect(text(root().querySelector('.tc-body'))).toBe(
      'Emma, Jonas og Mathea starter på 0 igjen i «Tømme oppvaskmaskinen». Turen og historikken blir som de er.',
    );
    const actions = [...root().querySelectorAll('.popup-actions button')].map(text);
    expect(actions).toEqual(['Avbryt', 'Nullstill']);

    root().querySelector<HTMLButtonElement>('.popup-actions .btn-secondary')!.click();
    fixture.detectChanges();
    expect(service.reset).not.toHaveBeenCalled();
    expect(root().querySelector('[data-take-row]')).not.toBeNull();

    root().querySelector<HTMLButtonElement>('[data-take-reset]')!.click();
    fixture.detectChanges();
    root().querySelector<HTMLButtonElement>('[data-take-reset-confirm]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.reset).toHaveBeenCalledWith('h-1', 'task-1');
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(text(root().querySelector('[data-take-row]'))).toBe('EEmmaGjort 0 av 120');
  });
});
