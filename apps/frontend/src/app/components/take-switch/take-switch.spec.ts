import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TakeSwitch } from './take-switch';

describe('TakeSwitch', () => {
  function render(on: boolean) {
    const fixture = TestBed.createComponent(TakeSwitch);
    fixture.componentRef.setInput('on', on);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return {
      fixture,
      button: el.querySelector<HTMLButtonElement>('button[data-take-switch]')!,
      knob: el.querySelector<HTMLElement>('.sw')!,
      line: el.querySelector<HTMLElement>('.why')!.textContent!.trim(),
    };
  }

  it('off: only the one whose turn it is', () => {
    const { button, knob, line } = render(false);
    expect(button.getAttribute('aria-checked')).toBe('false');
    expect(knob.classList.contains('on')).toBe(false);
    expect(line).toBe('Bare den som har turen, kan gjøre den.');
  });

  it('on: everyone in the rotation, with the counter line', () => {
    const { button, knob, line } = render(true);
    expect(button.getAttribute('aria-checked')).toBe('true');
    expect(knob.classList.contains('on')).toBe(true);
    expect(line).toBe(
      'Alle i rotasjonen kan gjøre den. Hver får en teller: +2 er to ganger foran, −1 er én bak.',
    );
  });

  it('a click asks for the other value', () => {
    const { fixture, button } = render(false);
    let got: boolean | undefined;
    fixture.componentInstance.onChange.subscribe((v) => (got = v));
    button.click();
    expect(got).toBe(true);
  });
});
