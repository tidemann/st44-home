import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TakeCounterPill } from './take-counter-pill';

describe('TakeCounterPill', () => {
  function pill(count: number): HTMLElement {
    const fixture = TestBed.createComponent(TakeCounterPill);
    fixture.componentRef.setInput('count', count);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.take-pill')!;
  }

  it('shows a green +2 and the ahead label', () => {
    const el = pill(2);
    expect(el.textContent).toBe('+2');
    expect(el.classList.contains('ahead')).toBe(true);
    expect(el.getAttribute('aria-label')).toBe('2 foran');
  });

  it('shows a red −1 and the behind label', () => {
    const el = pill(-1);
    expect(el.textContent).toBe('−1');
    expect(el.classList.contains('behind')).toBe(true);
    expect(el.getAttribute('aria-label')).toBe('1 bak');
  });

  it('shows neutral 0 with neither status class', () => {
    const el = pill(0);
    expect(el.textContent).toBe('0');
    expect(el.classList.contains('ahead')).toBe(false);
    expect(el.classList.contains('behind')).toBe(false);
    expect(el.getAttribute('aria-label')).toBe('I rute');
  });

  it('shows a two-digit negative count with the real minus sign', () => {
    expect(pill(-12).textContent).toBe('−12');
  });
});
