import { describe, it, expect, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ReassignTaskModal } from './reassign-task-modal';
import type { Child } from '@st44/types';

const emma: Child = {
  id: 'child-1',
  householdId: 'household-1',
  name: 'Emma',
  birthYear: 2015,
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
};
const jonas: Child = { ...emma, id: 'child-2', name: 'Jonas' };
const ola: Child = { ...emma, id: 'adult-1', name: 'Ola', birthYear: null, isAdult: true };

function setDesktop(matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: () => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  });
}

function mount(): HTMLElement {
  const fixture = TestBed.createComponent(ReassignTaskModal);
  fixture.componentRef.setInput('open', true);
  fixture.componentRef.setInput('taskName', 'Støvsuge');
  fixture.componentRef.setInput('currentChildId', 'child-1');
  fixture.componentRef.setInput('children', [emma, jonas, ola]);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('ReassignTaskModal: adults can take a chore too (ST-3469)', () => {
  const realMatchMedia = window.matchMedia;

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: realMatchMedia,
    });
  });

  it('offers the other children and the adults, the adult marked «Voksen» on the phone', () => {
    setDesktop(false);
    const root = mount();
    const options = Array.from(root.querySelectorAll('select option:not([disabled])'));
    expect(options.map((o) => o.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Jonas',
      'Ola (Voksen)',
    ]);
  });

  it('draws the «Voksen» chip after the adult in the desktop menu', () => {
    setDesktop(true);
    const root = mount();
    const select = root.querySelector('select') as HTMLSelectElement;
    select.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }),
    );
    const items = Array.from(root.querySelectorAll('.diddit-menu [role="option"]'));
    expect(items.map((i) => i.firstChild?.textContent)).toEqual(['Jonas', 'Ola']);
    expect(items[0].querySelector('.adult-chip')).toBeNull();
    expect(items[1].querySelector('.adult-chip')?.textContent).toBe('Voksen');
  });

  it('asks whom, not which child', () => {
    setDesktop(false);
    const root = mount();
    expect(root.querySelector('label[for="child-select"]')?.textContent?.trim()).toBe('Velg hvem');
    expect(root.querySelector('.reassign-description')?.textContent).not.toContain('barn');
  });
});

describe('ReassignTaskModal: the select opens on «Velg hvem …» (ST-3477)', () => {
  it('shows the placeholder, not a blank field, when the popup opens', async () => {
    const fixture = TestBed.createComponent(ReassignTaskModal);
    fixture.componentRef.setInput('open', true);
    fixture.componentRef.setInput('taskName', 'Støvsuge');
    fixture.componentRef.setInput('currentChildId', 'child-1');
    fixture.componentRef.setInput('children', [emma, jonas, ola]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const select = (fixture.nativeElement as HTMLElement).querySelector(
      'select',
    ) as HTMLSelectElement;
    expect(select.selectedIndex).toBe(0);
    expect(select.selectedOptions[0]?.textContent?.trim()).toBe('Velg hvem …');
  });
});
