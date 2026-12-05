import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert';
import { build } from '../server.js';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { registerAndLogin } from '../test-helpers/auth.js';
import { todayInTimeZone } from '../services/assignment-scheduler.js';
import { generateAssignments } from '../services/assignment-generator.js';
import { mondayOfIso } from '../services/recurrence.js';

/**
 * Chores every other week and every month (ST-3467). Every other week is a 'repeating' chore
 * with intervalWeeks 2 and startWeek; every month is the rule type 'monthly' with dayOfMonth.
 * Turns go one person per occurrence in assignedChildren order, adults the same as children.
 */
describe('Every other week and every month', () => {
  let app: FastifyInstance;
  let pool: pg.Pool;
  let parentToken: string;
  let householdId: string;
  let emmaId: string;
  let adultId: string;

  async function api(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) {
    const response = await app.inject({
      method,
      url,
      headers: { Authorization: `Bearer ${parentToken}` },
      ...(payload && { payload }),
    });
    return { status: response.statusCode, body: JSON.parse(response.body || 'null') };
  }

  async function createTask(ruleType: string, ruleConfig: object) {
    return api('POST', `/api/households/${householdId}/tasks`, {
      name: `Støvsuge ${ruleType}`,
      points: 10,
      ruleType,
      ruleConfig,
    });
  }

  async function rows(taskId: string): Promise<string[]> {
    const result = await pool.query<{ date: string; name: string }>(
      `SELECT ta.date::text AS date, c.name FROM task_assignments ta
       JOIN children c ON c.id = ta.child_id
       WHERE ta.task_id = $1 ORDER BY ta.date`,
      [taskId],
    );
    return result.rows.map((r) => `${r.date} ${r.name}`);
  }

  async function clearRows() {
    await pool.query('DELETE FROM task_assignments WHERE household_id = $1', [householdId]);
  }

  before(async () => {
    app = await build();
    await app.ready();
    pool = new pg.Pool({
      host: process.env.TEST_DB_HOST || process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.TEST_DB_PORT || '55432'),
      database: process.env.TEST_DB_NAME || 'st44_test',
      user: process.env.TEST_DB_USER || process.env.DB_USER || 'postgres',
      password: process.env.TEST_DB_PASSWORD || process.env.DB_PASSWORD || 'postgres',
    });

    const stamp = Date.now();
    parentToken = (
      await registerAndLogin(app, `test-interval-parent-${stamp}@example.com`, 'TestPass123!')
    ).accessToken;
    householdId = (await api('POST', '/api/households', { name: `Intervall ${stamp}` })).body.id;
    emmaId = (
      await pool.query<{ id: string }>(
        `INSERT INTO children (household_id, name, birth_year) VALUES ($1, 'Emma', 2015) RETURNING id`,
        [householdId],
      )
    ).rows[0].id;
    adultId = (
      await pool.query<{ id: string }>(
        `INSERT INTO children (household_id, name, birth_year, is_adult)
         VALUES ($1, 'Kari', 1985, true) RETURNING id`,
        [householdId],
      )
    ).rows[0].id;
  });

  afterEach(async () => {
    await clearRows();
    await pool.query('DELETE FROM tasks WHERE household_id = $1', [householdId]);
  });

  after(async () => {
    if (householdId) {
      await pool.query('DELETE FROM children WHERE household_id = $1', [householdId]);
      await pool.query('DELETE FROM household_members WHERE household_id = $1', [householdId]);
      await pool.query('DELETE FROM households WHERE id = $1', [householdId]);
    }
    await pool.query(`DELETE FROM users WHERE email LIKE 'test-interval-%@example.com'`);
    await pool.end();
    await app.close();
  });

  test('every other Saturday over a year: 26 rows across the 53-week year end, turns alternate', async () => {
    const created = await createTask('repeating', {
      repeatDays: [6],
      intervalWeeks: 2,
      startWeek: '2026-12-21',
      assignedChildren: [emmaId, adultId],
    });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    assert.strictEqual(created.body.ruleConfig.intervalWeeks, 2);
    assert.strictEqual(created.body.ruleConfig.startWeek, '2026-12-21');
    await clearRows();

    const first = await generateAssignments(householdId, new Date('2026-12-14T00:00:00Z'), 365);
    assert.deepStrictEqual(first.errors, []);
    const made = await rows(created.body.id);
    assert.strictEqual(made.length, 26);
    // 2026-12-28 (ISO week 53) has no chore; 2027-01-04 (week 1) has
    assert.deepStrictEqual(made.slice(0, 4), [
      '2026-12-26 Emma',
      '2027-01-09 Kari',
      '2027-01-23 Emma',
      '2027-02-06 Kari',
    ]);
    assert.strictEqual(made[25], '2027-12-11 Kari');

    // A rerun from another day makes nothing new and moves no one
    const rerun = await generateAssignments(householdId, new Date('2027-03-03T00:00:00Z'), 100);
    assert.strictEqual(rerun.created, 0);
    assert.deepStrictEqual(await rows(created.body.id), made);
  });

  test('several weekdays every other week: the whole week alternates, one turn per day', async () => {
    const created = await createTask('repeating', {
      repeatDays: [1, 4],
      intervalWeeks: 2,
      startWeek: '2027-01-04',
      assignedChildren: [emmaId, adultId],
    });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    await clearRows();
    await generateAssignments(householdId, new Date('2027-01-04T00:00:00Z'), 21);
    assert.deepStrictEqual(await rows(created.body.id), [
      '2027-01-04 Emma',
      '2027-01-07 Kari',
      '2027-01-18 Emma',
      '2027-01-21 Kari',
    ]);
  });

  test('every month on the 31st: the last day of a short month, one person a month', async () => {
    const created = await createTask('monthly', {
      dayOfMonth: 31,
      assignedChildren: [emmaId, adultId],
    });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    assert.strictEqual(created.body.ruleType, 'monthly');
    assert.strictEqual(created.body.ruleConfig.dayOfMonth, 31);
    assert.match(created.body.ruleConfig.startMonth, /^\d{4}-\d{2}$/);
    await pool.query(
      `UPDATE tasks SET rule_config = rule_config || '{"startMonth":"2027-01"}' WHERE id = $1`,
      [created.body.id],
    );
    await clearRows();

    await generateAssignments(householdId, new Date('2027-01-01T00:00:00Z'), 365);
    assert.deepStrictEqual(await rows(created.body.id), [
      '2027-01-31 Emma',
      '2027-02-28 Kari',
      '2027-03-31 Emma',
      '2027-04-30 Kari',
      '2027-05-31 Emma',
      '2027-06-30 Kari',
      '2027-07-31 Emma',
      '2027-08-31 Kari',
      '2027-09-30 Emma',
      '2027-10-31 Kari',
      '2027-11-30 Emma',
      '2027-12-31 Kari',
    ]);

    // A leap year's February ends on the 29th
    await clearRows();
    await generateAssignments(householdId, new Date('2028-02-01T00:00:00Z'), 29);
    assert.deepStrictEqual(await rows(created.body.id), ['2028-02-29 Kari']);
  });

  test('create refuses a monthly chore with no date and every other week with no Monday', async () => {
    assert.strictEqual((await createTask('monthly', { assignedChildren: [emmaId] })).status, 400);
    assert.strictEqual(
      (await createTask('monthly', { dayOfMonth: 32, assignedChildren: [emmaId] })).status,
      400,
    );
    assert.strictEqual(
      (await createTask('repeating', { repeatDays: [6], intervalWeeks: 2 })).status,
      400,
    );
    assert.strictEqual(
      (
        await createTask('repeating', {
          repeatDays: [6],
          intervalWeeks: 2,
          startWeek: '2026-12-22',
        })
      ).status,
      400,
    );
    // 2026-02-30 rolls over to Monday 2026-03-02; it is not a real date (ST-3486)
    assert.strictEqual(
      (
        await createTask('repeating', {
          repeatDays: [6],
          intervalWeeks: 2,
          startWeek: '2026-02-30',
        })
      ).status,
      400,
    );
    assert.strictEqual(
      (
        await createTask('monthly', {
          dayOfMonth: 5,
          startMonth: '2026-13',
          assignedChildren: [emmaId],
        })
      ).status,
      400,
    );
  });

  test('«Denne uken» with a weekday already passed: the chore shows at once (decision 7)', async () => {
    const today = todayInTimeZone(new Date());
    const monday = mondayOfIso(today);
    const created = await createTask('repeating', {
      repeatDays: [1],
      intervalWeeks: 2,
      startWeek: monday,
      assignedChildren: [emmaId],
    });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    assert.deepStrictEqual(await rows(created.body.id), [`${monday} Emma`]);
  });

  test('an every-week chore keeps no interval; editing it to every other week makes its rows again', async () => {
    const created = await createTask('repeating', {
      repeatDays: [0, 1, 2, 3, 4, 5, 6],
      intervalWeeks: 1,
      startWeek: '2026-12-21',
      assignedChildren: [emmaId],
    });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    assert.strictEqual(created.body.ruleConfig.intervalWeeks, undefined);
    assert.strictEqual(created.body.ruleConfig.startWeek, undefined);
    assert.ok((await rows(created.body.id)).length >= 7);

    // Start in two weeks: nothing is left from today on
    const today = todayInTimeZone(new Date());
    const inTwoWeeks = mondayOfIso(new Date(today.getTime() + 14 * 24 * 60 * 60 * 1000));
    const edited = await api('PUT', `/api/households/${householdId}/tasks/${created.body.id}`, {
      ruleType: 'repeating',
      ruleConfig: {
        repeatDays: [6],
        intervalWeeks: 2,
        startWeek: inTwoWeeks,
        assignedChildren: [emmaId],
      },
    });
    assert.strictEqual(edited.status, 200, JSON.stringify(edited.body));
    assert.strictEqual(edited.body.ruleConfig.intervalWeeks, 2);
    assert.strictEqual(edited.body.ruleConfig.startWeek, inTwoWeeks);
    assert.deepStrictEqual(await rows(created.body.id), []);
  });

  test('editing a monthly chore keeps its turn start, a new date starts it again', async () => {
    const created = await createTask('monthly', { dayOfMonth: 15, assignedChildren: [emmaId] });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    await pool.query(
      `UPDATE tasks SET rule_config = rule_config || '{"startMonth":"2020-01"}' WHERE id = $1`,
      [created.body.id],
    );
    const url = `/api/households/${householdId}/tasks/${created.body.id}`;

    const renamed = await api('PUT', url, {
      name: 'Bytte sengetøy',
      ruleType: 'monthly',
      ruleConfig: { dayOfMonth: 15, assignedChildren: [emmaId, adultId] },
    });
    assert.strictEqual(renamed.status, 200, JSON.stringify(renamed.body));
    assert.strictEqual(renamed.body.ruleConfig.startMonth, '2020-01');

    const moved = await api('PUT', url, {
      ruleType: 'monthly',
      ruleConfig: { dayOfMonth: 1, assignedChildren: [emmaId, adultId] },
    });
    assert.strictEqual(moved.status, 200, JSON.stringify(moved.body));
    assert.strictEqual(moved.body.ruleConfig.dayOfMonth, 1);
    assert.notStrictEqual(moved.body.ruleConfig.startMonth, '2020-01');
  });

  test('every other week and monthly stay open 7 days: dueDate on both lists, the child sees the open rows', async () => {
    const today = todayInTimeZone(new Date()).toISOString().slice(0, 10);
    const daysBefore = async (n: number) =>
      (await pool.query<{ d: string }>('SELECT ($1::date - $2::int)::text AS d', [today, n]))
        .rows[0].d;
    const opened = await daysBefore(3);
    const lastWeek = await daysBefore(10);

    const ids: Record<string, string> = {};
    for (const [key, ruleType, ruleConfig] of [
      [
        'biweekly',
        'repeating',
        { repeatDays: [1], intervalWeeks: 2, startWeek: mondayOfIso(new Date()) },
      ],
      ['monthly', 'monthly', { dayOfMonth: 1 }],
      ['weekly', 'repeating', { repeatDays: [1] }],
    ] as const) {
      const created = await createTask(ruleType, { ...ruleConfig, assignedChildren: [emmaId] });
      assert.strictEqual(created.status, 201, JSON.stringify(created.body));
      ids[key] = created.body.id;
    }
    await clearRows();
    for (const [taskId, date] of [
      [ids.biweekly, opened],
      [ids.monthly, opened],
      [ids.weekly, opened],
      [ids.biweekly, lastWeek],
    ]) {
      await pool.query(
        `INSERT INTO task_assignments (task_id, child_id, household_id, date, status)
         VALUES ($1, $2, $3, $4, 'pending')`,
        [taskId, emmaId, householdId, date],
      );
    }

    const list = await api(
      'GET',
      `/api/households/${householdId}/assignments?date=${opened}&days=1`,
    );
    assert.strictEqual(list.status, 200, JSON.stringify(list.body));
    const due = (taskId: string) =>
      list.body.assignments.find((a: { taskId: string }) => a.taskId === taskId)?.dueDate;
    const lastDay = await daysBefore(-3);
    assert.strictEqual(due(ids.biweekly), lastDay);
    assert.strictEqual(due(ids.monthly), lastDay);
    assert.strictEqual(due(ids.weekly), null);

    const child = await registerAndLogin(
      app,
      `test-interval-child-${Date.now()}@example.com`,
      'TestPass123!',
    );
    await pool.query(
      `INSERT INTO household_members (household_id, user_id, role) VALUES ($1, $2, 'child')`,
      [householdId, child.userId],
    );
    await pool.query('UPDATE children SET user_id = $1 WHERE id = $2', [child.userId, emmaId]);
    const mine = await app.inject({
      method: 'GET',
      url: `/api/children/me/tasks?householdId=${householdId}&date=${today}&week=true`,
      headers: { Authorization: `Bearer ${child.accessToken}` },
    });
    assert.strictEqual(mine.statusCode, 200, mine.body);
    const shown = JSON.parse(mine.body)
      .tasks.map(
        (t: { date: string; dueDate: string | null; name: string }) => `${t.date} ${t.dueDate}`,
      )
      .sort();
    // The weekly row from 3 days ago and the every-other-week row from 10 days ago are closed
    assert.deepStrictEqual(shown, [`${opened} ${lastDay}`, `${opened} ${lastDay}`]);
  });
});
