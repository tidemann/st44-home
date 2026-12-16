import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTakeCounters, type TakeCounterMember } from './take-counter.js';

const t0 = new Date('2026-01-01T00:00:00Z');
const t1 = new Date('2026-02-01T00:00:00Z');
const members: TakeCounterMember[] = [
  { childId: 'jonas', joinedAt: t0 },
  { childId: 'mathea', joinedAt: t0 },
  { childId: 'emma', joinedAt: t0 },
];

function completed(childId: string, count: number, completedAt = t0) {
  return Array.from({ length: count }, () => ({ childId, completedAt }));
}

describe('take counter (ST-3957)', () => {
  test('splits the fair share across three members and sorts descending', () => {
    assert.deepStrictEqual(
      computeTakeCounters(members, [
        ...completed('jonas', 6),
        ...completed('mathea', 4),
        ...completed('emma', 2),
      ]),
      {
        total: 12,
        rows: [
          { childId: 'jonas', done: 6, counter: 2 },
          { childId: 'mathea', done: 4, counter: 0 },
          { childId: 'emma', done: 2, counter: -2 },
        ],
      },
    );
  });

  test('no completions leaves all counters and totals at zero in member order', () => {
    assert.deepStrictEqual(computeTakeCounters(members, []), {
      total: 0,
      rows: members.map(({ childId }) => ({ childId, done: 0, counter: 0 })),
    });
  });

  test('new member starts at zero rather than paying for earlier completions', () => {
    assert.deepStrictEqual(
      computeTakeCounters(
        [
          { childId: 'emma', joinedAt: t0 },
          { childId: 'jonas', joinedAt: t0 },
          { childId: 'mathea', joinedAt: t1 },
        ],
        [...completed('emma', 4), ...completed('mathea', 3, t1)],
      ),
      {
        total: 7,
        rows: [
          { childId: 'mathea', done: 3, counter: 2 },
          { childId: 'emma', done: 4, counter: 1 },
          { childId: 'jonas', done: 0, counter: -3 },
        ],
      },
    );
  });

  test('ignores work by a removed person', () => {
    assert.deepStrictEqual(
      computeTakeCounters(members.slice(0, 2), [
        ...completed('removed', 2),
        ...completed('jonas', 1),
      ]),
      {
        total: 1,
        rows: [
          { childId: 'jonas', done: 1, counter: 1 },
          { childId: 'mathea', done: 0, counter: -1 },
        ],
      },
    );
  });

  test('ignores completion before the doer joined (before Nullstill)', () => {
    assert.deepStrictEqual(
      computeTakeCounters(
        [{ childId: 'jonas', joinedAt: t1 }],
        [...completed('jonas', 2, t0), ...completed('jonas', 1, t1)],
      ),
      {
        total: 1,
        rows: [{ childId: 'jonas', done: 1, counter: 0 }],
      },
    );
  });

  test('rounds halves away from zero, small positives to zero, never negative zero', () => {
    const negativeHalf = computeTakeCounters(members.slice(0, 2), completed('jonas', 1));
    assert.deepStrictEqual(negativeHalf.rows, [
      { childId: 'jonas', done: 1, counter: 1 },
      { childId: 'mathea', done: 0, counter: -1 },
    ]);
    const five = ['a', 'b', 'c', 'd', 'e'].map((childId) => ({ childId, joinedAt: t0 }));
    const positiveSmall = computeTakeCounters(five, [
      ...completed('a', 1),
      ...completed('b', 1),
      ...completed('c', 1),
    ]);
    assert.deepStrictEqual(
      positiveSmall.rows.find((row) => row.childId === 'a'),
      {
        childId: 'a',
        done: 1,
        counter: 0,
      },
    );
    assert.ok(positiveSmall.rows.every((row) => !Object.is(row.counter, -0)));
  });
});
