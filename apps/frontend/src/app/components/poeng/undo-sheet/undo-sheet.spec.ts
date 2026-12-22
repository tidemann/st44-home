import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { UndoSheet, UNDO_MS } from './undo-sheet';

describe('UndoSheet', () => {
  let fixture: ComponentFixture<UndoSheet>;
  let sheet: UndoSheet;
  let undone: number;
  let gone: number;

  beforeEach(async () => {
    vi.useFakeTimers();
    await TestBed.configureTestingModule({ imports: [UndoSheet] }).compileComponents();
    fixture = TestBed.createComponent(UndoSheet);
    sheet = fixture.componentInstance;
    fixture.componentRef.setInput('text', 'Fjernet: Rydde rommet');
    undone = 0;
    gone = 0;
    sheet.undo.subscribe(() => undone++);
    sheet.gone.subscribe(() => gone++);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
  });

  it('shows the removed chore and an Angre button', () => {
    expect(
      (fixture.nativeElement.querySelector('[role="status"]') as HTMLElement).textContent,
    ).toContain('Fjernet: Rydde rommet');
    expect(
      (fixture.nativeElement.querySelector('button.undo') as HTMLButtonElement).textContent,
    ).toContain('Angre');
  });

  it('emits undo when Angre is clicked', () => {
    (fixture.nativeElement.querySelector('button.undo') as HTMLButtonElement).click();
    expect(undone).toBe(1);
  });

  it('emits gone after five seconds', () => {
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(gone).toBe(0);
    vi.advanceTimersByTime(1);
    expect(gone).toBe(1);
  });

  it('holds the timeout while focused and restarts it on focusout', () => {
    const host = fixture.nativeElement as HTMLElement;
    host.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    vi.advanceTimersByTime(UNDO_MS);
    expect(gone).toBe(0);
    host.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(gone).toBe(0);
    vi.advanceTimersByTime(1);
    expect(gone).toBe(1);
  });

  it('a new removal with the same text starts the 5 s again', () => {
    fixture.componentRef.setInput('key', { id: 'a' });
    fixture.detectChanges();
    vi.advanceTimersByTime(UNDO_MS - 1000);
    fixture.componentRef.setInput('key', { id: 'b' });
    fixture.detectChanges();
    vi.advanceTimersByTime(UNDO_MS - 1000);
    expect(gone).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(gone).toBe(1);
  });
});
