import { describe, test } from 'node:test';
import assert from 'node:assert';
import {
  ANCHOR_MONDAY,
  mondayOfIso,
  weeksFrom,
  choreWeekIndex,
  monthlyDay,
  isMonthlyDate,
  monthsFrom,
} from './recurrence.js';

const utcDate = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

function* daysBetween(first: string, last: string): Generator<Date> {
  const end = utcDate(last).getTime();
  for (let ms = utcDate(first).getTime(); ms <= end; ms += 86_400_000) {
    yield new Date(ms);
  }
}

describe('UTC weeks, starting Monday', () => {
  test('Sunday, Monday and a year-boundary Friday belong to their Monday week', () => {
    assert.equal(mondayOfIso(utcDate('2026-12-06')), '2026-11-30');
    assert.equal(mondayOfIso(utcDate('2026-11-30')), '2026-11-30');
    assert.equal(mondayOfIso(utcDate('2027-01-01')), '2026-12-28');
  });

  test('week offsets include the whole start week and can be negative', () => {
    assert.equal(weeksFrom('2024-01-01', utcDate('2024-01-07')), 0);
    assert.equal(weeksFrom('2024-01-01', utcDate('2024-01-08')), 1);
    assert.equal(weeksFrom('2026-12-07', utcDate('2026-12-06')), -1);
  });

  test('every other week stays aligned across the ISO-year boundary', () => {
    const expected = ['2026-12-21', '2027-01-04', '2027-01-18', '2027-02-01', '2027-02-15'];
    const observed: string[] = [];
    for (const date of daysBetween('2026-12-14', '2027-02-28')) {
      const index = choreWeekIndex(date, 2, '2026-12-21');
      if (date.getUTCDay() === 1 && index !== null) {
        observed.push(isoDate(date));
        assert.equal(index, observed.length - 1);
      }
      if (isoDate(date) >= '2026-12-28' && isoDate(date) <= '2027-01-03') {
        assert.equal(index, null);
      }
    }
    assert.deepEqual(observed, expected);
  });

  test('every other Saturday across 2027 gets one sequential chore index', () => {
    const indexes: number[] = [];
    for (const date of daysBetween('2027-01-04', '2027-12-31')) {
      if (date.getUTCDay() === 6) {
        const index = choreWeekIndex(date, 2, '2027-01-04');
        if (index !== null) indexes.push(index);
      }
    }
    assert.equal(indexes.length, 26);
    assert.deepEqual(
      indexes,
      Array.from({ length: 26 }, (_, index) => index),
    );
  });

  test('weekly chores use the fixed Monday anchor and never disappear', () => {
    assert.equal(ANCHOR_MONDAY, '2024-01-01');
    const date = utcDate('2026-12-06');
    const elapsedWeeks = Math.floor(
      (date.getTime() - utcDate(ANCHOR_MONDAY).getTime()) / (7 * 86_400_000),
    );
    assert.equal(elapsedWeeks, 152);
    assert.equal(choreWeekIndex(date, 1), elapsedWeeks);
    assert.notEqual(choreWeekIndex(date, 1, '2026-12-21'), null);
    assert.equal(choreWeekIndex(date, 2), elapsedWeeks);
  });
});

describe('UTC calendar months', () => {
  test('monthly days clamp to the last day of shorter months, including leap years', () => {
    for (const [year, month, day, expected] of [
      [2027, 1, 31, 28],
      [2028, 1, 31, 29],
      [2028, 1, 29, 29],
      [2027, 1, 29, 28],
      [2027, 3, 31, 30],
      [2027, 0, 31, 31],
      [2027, 5, 1, 1],
    ]) {
      assert.equal(monthlyDay(year, month, day), expected);
    }
  });

  test('each day 1–31 selects exactly one date in every month of 2027 and 2028', () => {
    for (const year of [2027, 2028]) {
      const dates = [...daysBetween(`${year}-01-01`, `${year}-12-31`)];
      for (let day = 1; day <= 31; day++) {
        const matches = dates.filter((date) => isMonthlyDate(date, day));
        assert.equal(matches.length, 12, `${year}: day ${day}`);
        assert.deepEqual(
          matches.map((date) => date.getUTCMonth()),
          Array.from({ length: 12 }, (_, month) => month),
        );
        if (year === 2027 && day === 31) {
          assert.equal(isoDate(matches[1]), '2027-02-28');
          assert.equal(isoDate(matches[3]), '2027-04-30');
        }
      }
    }
  });

  test('month offsets cross year boundaries and can be negative', () => {
    assert.equal(monthsFrom('2026-12', utcDate('2026-12-31')), 0);
    assert.equal(monthsFrom('2026-12', utcDate('2027-01-01')), 1);
    assert.equal(monthsFrom('2026-12', utcDate('2027-12-15')), 12);
    assert.equal(monthsFrom('2026-12', utcDate('2026-11-30')), -1);
  });
});
