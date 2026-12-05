/** Monday that every-week turns count from when a chore has no start of its own (same as assignment-generator.ts) */
export const ANCHOR_MONDAY = '2024-01-01';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Monday (YYYY-MM-DD) of the Monday-Sunday week that holds the date */
export function mondayOfIso(date: Date): string {
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  const monday = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - daysSinceMonday),
  );
  return monday.toISOString().slice(0, 10);
}

/** Whole weeks from startWeek (a Monday, YYYY-MM-DD) to the week of date; negative before it */
export function weeksFrom(startWeek: string, date: Date): number {
  const [year, month, day] = startWeek.split('-').map(Number);
  const startMs = Date.UTC(year, month - 1, day);
  const [mondayYear, mondayMonth, mondayDay] = mondayOfIso(date).split('-').map(Number);
  const mondayMs = Date.UTC(mondayYear, mondayMonth - 1, mondayDay);
  return Math.round((mondayMs - startMs) / WEEK_MS);
}

/**
 * The chore's week number for an every-N-weeks chore, or null when date's week has no chore.
 * intervalWeeks 1 (or startWeek missing): weeksFrom(ANCHOR_MONDAY, date), never null.
 * intervalWeeks 2: w = weeksFrom(startWeek, date); null when w < 0 or w is odd; else w / 2.
 */
export function choreWeekIndex(
  date: Date,
  intervalWeeks: number,
  startWeek?: string,
): number | null {
  if (intervalWeeks === 1 || startWeek === undefined) return weeksFrom(ANCHOR_MONDAY, date);
  const weeks = weeksFrom(startWeek, date);
  return weeks < 0 || weeks % intervalWeeks !== 0 ? null : weeks / intervalWeeks;
}

/** The day of month (1-31) a monthly chore falls on in (year, month 0-11): dayOfMonth, or the last day of a shorter month */
export function monthlyDay(year: number, month: number, dayOfMonth: number): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Math.min(dayOfMonth, lastDay);
}

/** True when date is the monthly chore's day in its own month */
export function isMonthlyDate(date: Date, dayOfMonth: number): boolean {
  return date.getUTCDate() === monthlyDay(date.getUTCFullYear(), date.getUTCMonth(), dayOfMonth);
}

/** Whole months from startMonth ('YYYY-MM') to date's month; negative before it */
export function monthsFrom(startMonth: string, date: Date): number {
  const [year, month] = startMonth.split('-').map(Number);
  return (date.getUTCFullYear() - year) * 12 + date.getUTCMonth() - (month - 1);
}

/**
 * Every-other-week and monthly chores stay open 7 days (ST-3467 decision 5): their last day,
 * as SQL text over the joined tasks `t` and task_assignments `ta`; null for other chores
 */
export const WINDOW_DUE_DATE_SQL = `CASE WHEN t.rule_type = 'monthly'
    OR (t.rule_type = 'repeating' AND t.rule_config->>'intervalWeeks' = '2')
  THEN (ta.date + 6)::text END`;
