import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import { build } from '../server.ts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { registerAndLogin } from '../test-helpers/auth.ts';

/**
 * «Fjern denne gangen» (ST-4043): a parent removes one occurrence. It gives no points, is not
 * overdue, is left out of the lists and the «Alle kan ta den» counter, does not move a
 * rotation, and «Hent tilbake» opens it again (a past day then reads «Forfalt»).
 * Emma and Jonas are children with their own logins.
 */
describe('Fjern denne gangen (ST-4043)', () => {
  let app: FastifyInstance;
  let pool: pg.Pool;
  let householdId: string;
  let parentToken: string;
  const token: Record<string, string> = {};
  const child: Record<string, string> = {};
  const DAY_MS = 24 * 60 * 60 * 1000;
  const isoDay = (offset: number) =>
    new Date(Date.now() + offset * DAY_MS).toISOString().split('T')[0];
  const today = isoDay(0);

  const auth = (who: string) => ({ Authorization: `Bearer ${who}` });

  function post(url: string, who: string, payload?: object) {
    return app.inject({ method: 'POST', url, headers: auth(who), payload });
  }

  function skip(assignmentId: string, who = parentToken) {
    return post(`/api/assignments/${assignmentId}/skip`, who);
  }

  function unskip(assignmentId: string, who = parentToken) {
    return post(`/api/assignments/${assignmentId}/unskip`, who);
  }

  async function insertTask(name: string, ruleType: string, ruleConfig: object) {
    return (
      await pool.query(
        `INSERT INTO tasks (household_id, name, points, rule_type, rule_config, active, take_count_since)
         VALUES ($1, $2, 10, $3, $4, true, NOW() - INTERVAL '1 minute') RETURNING id`,
        [householdId, name, ruleType, JSON.stringify(ruleConfig)],
      )
    ).rows[0].id as string;
  }

  async function insertRow(taskId: string, childId: string, date = today) {
    return (
      await pool.query(
        `INSERT INTO task_assignments (household_id, task_id, child_id, date, status)
         VALUES ($1, $2, $3, $4, 'pending') RETURNING id`,
        [householdId, taskId, childId, date],
      )
    ).rows[0].id as string;
  }

  async function rowsOf(taskId: string) {
    return (
      await pool.query<{ id: string; child_id: string; date: string; status: string }>(
        `SELECT id, child_id, date::text AS date, status FROM task_assignments
         WHERE task_id = $1 ORDER BY date, status`,
        [taskId],
      )
    ).rows;
  }

  async function listed(date: string) {
    const res = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/assignments?date=${date}&days=1`,
      headers: auth(parentToken),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    return JSON.parse(res.body).assignments as { id: string; status: string }[];
  }

  async function pointsOf(childId: string) {
    return (
      await pool.query<{ points: number }>(
        'SELECT COALESCE(SUM(points_earned), 0)::int AS points FROM task_completions WHERE child_id = $1',
        [childId],
      )
    ).rows[0].points;
  }

  async function turnOf(taskId: string) {
    const res = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/turns`,
      headers: auth(parentToken),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    return (
      JSON.parse(res.body).turns as {
        taskId: string;
        assignmentId: string | null;
        turnChildId: string | null;
        turnDate: string | null;
      }[]
    ).find((t) => t.taskId === taskId)!;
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
    householdId = (
      await pool.query('INSERT INTO households (name) VALUES ($1) RETURNING id', [
        `ST-4043 ${stamp}`,
      ])
    ).rows[0].id;
    const parentEmail = `test-st4043-parent-${stamp}@example.com`;
    parentToken = (await registerAndLogin(app, parentEmail, 'TestPass123!')).accessToken;
    await pool.query(`UPDATE users SET first_name = 'Kari' WHERE email = $1`, [parentEmail]);
    await pool.query(
      `INSERT INTO household_members (household_id, user_id, role)
       SELECT $1, id, 'admin' FROM users WHERE email = $2`,
      [householdId, parentEmail],
    );
    for (const name of ['Emma', 'Jonas']) {
      const email = `test-st4043-${name.toLowerCase()}-${stamp}@example.com`;
      token[name] = (await registerAndLogin(app, email, 'TestPass123!')).accessToken;
      const userId = (await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0]
        .id;
      await pool.query(
        'INSERT INTO household_members (household_id, user_id, role) VALUES ($1, $2, $3)',
        [householdId, userId, 'child'],
      );
      child[name] = (
        await pool.query(
          'INSERT INTO children (household_id, user_id, name, birth_year) VALUES ($1, $2, $3, 2015) RETURNING id',
          [householdId, userId, name],
        )
      ).rows[0].id;
    }
  });

  after(async () => {
    await pool.query('DELETE FROM households WHERE id = $1', [householdId]);
    await pool.end();
    await app.close();
  });

  test('a child cannot remove a chore, nor bring one back, nor see the removed ones', async () => {
    const taskId = await insertTask('Re opp sengen', 'daily', { assignedChildren: [child.Emma] });
    const rowId = await insertRow(taskId, child.Emma);

    assert.strictEqual((await skip(rowId, token.Emma)).statusCode, 403);
    assert.strictEqual((await rowsOf(taskId))[0].status, 'pending');

    assert.strictEqual((await skip(rowId)).statusCode, 200);
    assert.strictEqual((await unskip(rowId, token.Emma)).statusCode, 403);
    const list = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/assignments/skipped`,
      headers: auth(token.Emma),
    });
    assert.strictEqual(list.statusCode, 403);

    // A parent of another household cannot touch it
    const other = await registerAndLogin(
      app,
      `test-st4043-other-${Date.now()}@example.com`,
      'TestPass123!',
    );
    assert.strictEqual((await unskip(rowId, other.accessToken)).statusCode, 403);
    assert.strictEqual((await rowsOf(taskId))[0].status, 'skipped');
  });

  test('a removed chore gives no points, leaves the list and cannot be ticked', async () => {
    const taskId = await insertTask('Mate katten', 'daily', { assignedChildren: [child.Emma] });
    const rowId = await insertRow(taskId, child.Emma);
    const before = await pointsOf(child.Emma);

    const res = await skip(rowId);
    assert.strictEqual(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.status, 'skipped');
    assert.ok(body.skippedAt);

    assert.ok(!(await listed(today)).some((a) => a.id === rowId));
    const tick = await post(`/api/assignments/${rowId}/complete`, token.Emma);
    assert.strictEqual(tick.statusCode, 400, tick.body);
    assert.strictEqual(await pointsOf(child.Emma), before);

    // Removing twice, removing a done chore, or bringing back an open chore, is refused
    assert.strictEqual((await skip(rowId)).statusCode, 400);
    const doneId = await insertRow(taskId, child.Emma, isoDay(-2));
    assert.strictEqual(
      (await post(`/api/assignments/${doneId}/complete`, token.Emma)).statusCode,
      200,
    );
    assert.strictEqual((await skip(doneId)).statusCode, 400);
    const open = await insertRow(taskId, child.Emma, isoDay(1));
    assert.strictEqual((await unskip(open)).statusCode, 400);
  });

  test('«Fjernet denne uken» lists it with who removed it; «Hent tilbake» on a past day gives «Forfalt»', async () => {
    const taskId = await insertTask('Støvsuge', 'daily', { assignedChildren: [child.Jonas] });
    const yesterday = isoDay(-1);
    const rowId = await insertRow(taskId, child.Jonas, yesterday);
    assert.strictEqual((await skip(rowId)).statusCode, 200);

    const list = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/assignments/skipped`,
      headers: auth(parentToken),
    });
    assert.strictEqual(list.statusCode, 200, list.body);
    const removed = JSON.parse(list.body).skipped.find((s: { id: string }) => s.id === rowId);
    assert.deepStrictEqual(
      { title: removed.title, childName: removed.childName, date: removed.date },
      { title: 'Støvsuge', childName: 'Jonas', date: yesterday },
    );
    assert.strictEqual(removed.skippedByName, 'Kari');
    assert.ok(!(await listed(yesterday)).some((a) => a.id === rowId));

    const back = await unskip(rowId);
    assert.strictEqual(back.statusCode, 200, back.body);
    assert.deepStrictEqual(JSON.parse(back.body), {
      id: rowId,
      status: 'pending',
      date: yesterday,
    });
    // Overdue = pending on a past day
    const row = (await listed(yesterday)).find((a) => a.id === rowId);
    assert.strictEqual(row?.status, 'pending');
    const again = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/assignments/skipped`,
      headers: auth(parentToken),
    });
    assert.ok(!JSON.parse(again.body).skipped.some((s: { id: string }) => s.id === rowId));
  });

  test('the generator does not bring a removed row back, and the weekly rotation does not move', async () => {
    // One row a week, on its deadline day: today
    const taskId = await insertTask('Bære ut søppel', 'weekly_rotation', {
      rotationType: 'odd_even_week',
      assignedChildren: [child.Emma, child.Jonas],
      dueDay: new Date(`${today}T00:00:00Z`).getUTCDay(),
    });
    const generate = (date: string) =>
      post(`/api/households/${householdId}/assignments/generate`, parentToken, { date, taskId });

    assert.strictEqual((await generate(today)).statusCode, 200);
    const [first] = await rowsOf(taskId);
    assert.ok(first, 'the generator made a row for today');
    const nextWeek = isoDay(7);
    assert.strictEqual((await generate(nextWeek)).statusCode, 200);
    const nextWeekChild = (await rowsOf(taskId)).find((r) => r.date === nextWeek)?.child_id;
    await pool.query('DELETE FROM task_assignments WHERE task_id = $1 AND date = $2', [
      taskId,
      nextWeek,
    ]);

    assert.strictEqual((await skip(first.id)).statusCode, 200);
    assert.strictEqual((await generate(today)).statusCode, 200);
    assert.strictEqual((await generate(nextWeek)).statusCode, 200);

    const rows = await rowsOf(taskId);
    assert.deepStrictEqual(
      rows.filter((r) => r.date === today).map((r) => [r.id, r.status]),
      [[first.id, 'skipped']],
    );
    assert.strictEqual(rows.find((r) => r.date === nextWeek)?.child_id, nextWeekChild);
  });

  test('«Alle kan ta den»: a removed turn does not change the counter', async () => {
    const taskId = await insertTask('Tømme oppvaskmaskinen', 'weekly_rotation', {
      rotationType: 'odd_even_week',
      assignedChildren: [child.Emma, child.Jonas],
      anyoneCanTake: true,
    });
    const rowId = await insertRow(taskId, child.Emma);
    assert.strictEqual((await skip(rowId)).statusCode, 200);

    const res = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/tasks/${taskId}/take-counters`,
      headers: auth(parentToken),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body) as { total: number; rows: { counter: number }[] };
    assert.strictEqual(body.total, 0);
    assert.deepStrictEqual(
      body.rows.map((r) => r.counter),
      [0, 0],
    );
    // Jonas cannot take a removed turn either
    const take = await post(`/api/assignments/${rowId}/complete`, token.Jonas);
    assert.strictEqual(take.statusCode, 400, take.body);
  });

  test('«Etter tur»: the turn stays with the same child; it comes back only while they still have it', async () => {
    const created = await post(`/api/households/${householdId}/tasks`, parentToken, {
      name: 'Gå tur med hunden',
      points: 5,
      ruleType: 'next_in_line',
      ruleConfig: { assignedChildren: [child.Emma, child.Jonas] },
    });
    assert.strictEqual(created.statusCode, 201, created.body);
    const taskId = JSON.parse(created.body).id;
    const first = await turnOf(taskId);
    assert.strictEqual(first.turnChildId, child.Emma);
    assert.strictEqual(first.turnDate, today);

    assert.strictEqual((await skip(first.assignmentId!)).statusCode, 200);
    const afterSkip = await turnOf(taskId);
    assert.strictEqual(afterSkip.turnChildId, child.Emma);
    assert.notStrictEqual(afterSkip.assignmentId, first.assignmentId);
    assert.strictEqual(afterSkip.turnDate, isoDay(1));

    // «Hent tilbake»: the same row is the open turn again, and there is only one
    assert.strictEqual((await unskip(first.assignmentId!)).statusCode, 200);
    const back = await turnOf(taskId);
    assert.strictEqual(back.assignmentId, first.assignmentId);
    assert.strictEqual(back.turnChildId, child.Emma);
    assert.strictEqual((await rowsOf(taskId)).filter((r) => r.status === 'pending').length, 1);

    // Emma hands in the new turn: bringing the old one back would drop it
    assert.strictEqual((await skip(first.assignmentId!)).statusCode, 200);
    const handedIn = (await turnOf(taskId)).assignmentId;
    await pool.query('UPDATE task_assignments SET submitted_at = NOW() WHERE id = $1', [handedIn]);
    assert.strictEqual((await unskip(first.assignmentId!)).statusCode, 409);
    await pool.query('UPDATE task_assignments SET submitted_at = NULL WHERE id = $1', [handedIn]);
    assert.strictEqual((await unskip(first.assignmentId!)).statusCode, 200);

    // Removed again, then Emma does her new turn: it is Jonas's now, so it cannot come back
    assert.strictEqual((await skip(first.assignmentId!)).statusCode, 200);
    const next = await turnOf(taskId);
    const done = await post(`/api/assignments/${next.assignmentId}/complete`, token.Emma);
    assert.strictEqual(done.statusCode, 200, done.body);
    assert.strictEqual((await turnOf(taskId)).turnChildId, child.Jonas);
    const refused = await unskip(first.assignmentId!);
    assert.strictEqual(refused.statusCode, 409, refused.body);
  });
});
