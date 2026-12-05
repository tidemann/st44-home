/**
 * The «Neste gang» lines in «Ny oppgave» for every-other-week and monthly chores (ST-3467,
 * drawings 1 and 2 on ST-3461). Dates are YYYY-MM-DD and counted in UTC, like the server.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const SHORT_WEEKDAY = new Intl.DateTimeFormat('nb-NO', { weekday: 'short', timeZone: 'UTC' });
const LONG_WEEKDAY = new Intl.DateTimeFormat('nb-NO', { weekday: 'long', timeZone: 'UTC' });
const LONG_MONTH = new Intl.DateTimeFormat('nb-NO', { month: 'long', timeZone: 'UTC' });
const SHORT_MONTHS = [
  'jan.',
  'feb.',
  'mars',
  'apr.',
  'mai',
  'juni',
  'juli',
  'aug.',
  'sep.',
  'okt.',
  'nov.',
  'des.',
];

function utc(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(day: string, n: number): string {
  return iso(new Date(utc(day).getTime() + n * DAY_MS));
}

/** Monday (YYYY-MM-DD) of the week that holds the day, plus whole weeks */
export function mondayOf(day: string, weeksAhead = 0): string {
  const back = (utc(day).getUTCDay() + 6) % 7;
  return addDays(day, weeksAhead * 7 - back);
}

/** The day in a month, or the month's last day when it is shorter (same rule as the server) */
export function monthlyDate(year: number, month: number, dayOfMonth: number): string {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(year, month, Math.min(dayOfMonth, last))));
}

/** The next chore days from today on, grouped by chore week (every intervalWeeks from startWeek) */
export function nextWeekDates(
  repeatDays: number[],
  intervalWeeks: number,
  startWeek: string,
  today: string,
  weeks = 3,
): string[][] {
  const groups: string[][] = [];
  for (let monday = startWeek; groups.length < weeks && monday < addDays(today, 400); ) {
    const group = [0, 1, 2, 3, 4, 5, 6]
      .map((n) => addDays(monday, n))
      .filter((d) => d >= today && repeatDays.includes(utc(d).getUTCDay()));
    if (group.length > 0) groups.push(group);
    monday = addDays(monday, intervalWeeks * 7);
  }
  return groups;
}

/** Days in the first chore week that are already over today («Denne uken», decision 7) */
export function passedDays(repeatDays: number[], startWeek: string, today: string): boolean {
  return [0, 1, 2, 3, 4, 5, 6]
    .map((n) => addDays(startWeek, n))
    .some((d) => d < today && repeatDays.includes(utc(d).getUTCDay()));
}

/** The next monthly chore day from today on */
export function nextMonthlyDate(dayOfMonth: number, today: string): string {
  const t = utc(today);
  const thisMonth = monthlyDate(t.getUTCFullYear(), t.getUTCMonth(), dayOfMonth);
  return thisMonth >= today
    ? thisMonth
    : monthlyDate(t.getUTCFullYear(), t.getUTCMonth() + 1, dayOfMonth);
}

/** «a», «a og b», «a, b og c» */
export function joinOg(items: string[], og: string): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${og} ${items[items.length - 1]}`;
}

/**
 * Dates with the month written once per run: «man. 7. og tor. 10. des.», «19. des. og 2. jan.»
 */
export function shortDates(days: string[], og: string, weekday: boolean): string {
  return joinOg(
    days.map((d, i) => {
      const date = utc(d);
      const next = days[i + 1];
      const showMonth = !next || utc(next).getUTCMonth() !== date.getUTCMonth();
      const wd = weekday ? `${SHORT_WEEKDAY.format(date)} ` : '';
      return `${wd}${date.getUTCDate()}.${showMonth ? ` ${SHORT_MONTHS[date.getUTCMonth()]}` : ''}`;
    }),
    og,
  );
}

/** «fredag 1. januar» */
export function longDate(day: string): string {
  const date = utc(day);
  return `${LONG_WEEKDAY.format(date)} ${date.getUTCDate()}. ${LONG_MONTH.format(date)}`;
}

/** «… og 2. jan..» → «… og 2. jan.»: a month abbreviation's full stop ends the sentence */
export function oneFullStop(text: string): string {
  return text.endsWith('..') ? text.slice(0, -1) : text;
}
