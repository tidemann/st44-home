import {
  longDate,
  mondayOf,
  monthlyDate,
  nextMonthlyDate,
  nextWeekDates,
  oneFullStop,
  passedDays,
  shortDates,
} from './chore-dates';

// Saturday 5 December 2026, the day in the ST-3461 drawings
const TODAY = '2026-12-05';

describe('chore-dates (ST-3467)', () => {
  it('finds the Monday of a week, and of next week', () => {
    expect(mondayOf(TODAY)).toBe('2026-11-30');
    expect(mondayOf(TODAY, 1)).toBe('2026-12-07');
    expect(mondayOf('2026-11-30')).toBe('2026-11-30');
  });

  it('puts a short month on its last day', () => {
    expect(monthlyDate(2027, 1, 31)).toBe('2027-02-28');
    expect(monthlyDate(2028, 1, 30)).toBe('2028-02-29');
    expect(monthlyDate(2027, 3, 31)).toBe('2027-04-30');
  });

  it('drawing 1A: every other Saturday from this week', () => {
    const weeks = nextWeekDates([6], 2, mondayOf(TODAY), TODAY);
    expect(weeks).toEqual([['2026-12-05'], ['2026-12-19'], ['2027-01-02']]);
    expect(shortDates(weeks[0], 'og', true)).toBe('lør. 5. des.');
    expect(shortDates(weeks.slice(1).flat(), 'og', false)).toBe('19. des. og 2. jan.');
  });

  it('drawing 1B: Monday and Thursday from next week', () => {
    const weeks = nextWeekDates([1, 4], 2, mondayOf(TODAY, 1), TODAY);
    expect(weeks[0]).toEqual(['2026-12-07', '2026-12-10']);
    expect(shortDates(weeks[0], 'og', true)).toBe('man. 7. og tor. 10. des.');
    expect(shortDates(weeks.slice(1).flat().slice(0, 2), 'og', false)).toBe('21. og 24. des.');
  });

  it('decision 7: a picked day already over this week', () => {
    expect(passedDays([1], mondayOf(TODAY), TODAY)).toBe(true);
    expect(passedDays([6, 0], mondayOf(TODAY), TODAY)).toBe(false);
  });

  it('drawing 2: the next monthly date', () => {
    expect(nextMonthlyDate(1, TODAY)).toBe('2027-01-01');
    expect(nextMonthlyDate(31, TODAY)).toBe('2026-12-31');
    expect(nextMonthlyDate(5, TODAY)).toBe('2026-12-05');
    expect(longDate('2027-01-01')).toBe('fredag 1. januar');
  });
});

describe('oneFullStop', () => {
  it('drops the second full stop after a short month name', () => {
    expect(oneFullStop('Neste gang: lør. 5. des., så 19. des. og 2. jan..')).toBe(
      'Neste gang: lør. 5. des., så 19. des. og 2. jan.',
    );
  });
  it('leaves a sentence with one full stop alone', () => {
    expect(oneFullStop('Neste gang: lør. 5. mars.')).toBe('Neste gang: lør. 5. mars.');
  });
});
