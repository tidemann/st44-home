import '@angular/localize/init';
import { rhythmLabel } from './rhythm-label';

describe('rhythmLabel', () => {
  it('names a daily task', () => {
    expect(rhythmLabel('daily', null)).toBe('Hver dag');
  });

  it('names a weekly weekday with a missing or explicit one-week interval', () => {
    expect(rhythmLabel('repeating', { repeatDays: [3] })).toBe('Hver uke: onsdag');
    expect(rhythmLabel('repeating', { repeatDays: [3], intervalWeeks: 1 })).toBe(
      'Hver uke: onsdag',
    );
  });

  it('names every-other-week days in weekday order', () => {
    expect(rhythmLabel('repeating', { repeatDays: [6], intervalWeeks: 2 })).toBe(
      'Annenhver uke: lørdag',
    );
    expect(rhythmLabel('repeating', { repeatDays: [4, 1], intervalWeeks: 2 })).toBe(
      'Annenhver uke: mandag og torsdag',
    );
  });

  it('sorts and joins multiple weekdays starting on Monday without repeats', () => {
    expect(rhythmLabel('repeating', { repeatDays: [0, 5, 1, 3] })).toBe(
      'Hver uke: mandag, onsdag, fredag og søndag',
    );
    expect(rhythmLabel('repeating', { repeatDays: [3, 3, 1] })).toBe('Hver uke: mandag og onsdag');
  });

  it('calls all seven weekdays daily and a missing day list weekly', () => {
    expect(rhythmLabel('repeating', { repeatDays: [0, 1, 2, 3, 4, 5, 6] })).toBe('Hver dag');
    expect(rhythmLabel('repeating', {})).toBe('Hver uke');
  });

  it('names monthly tasks with and without a day', () => {
    expect(rhythmLabel('monthly', { dayOfMonth: 1 })).toBe('Hver måned: den 1.');
    expect(rhythmLabel('monthly', { dayOfMonth: 31 })).toBe('Hver måned: den 31.');
    expect(rhythmLabel('monthly', {})).toBe('Hver måned');
  });

  it('does not label other rule types', () => {
    expect(rhythmLabel('single', null)).toBe(null);
    expect(rhythmLabel('next_in_line', {})).toBe(null);
    expect(rhythmLabel('weekly_rotation', {})).toBe(null);
  });
});
