import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import { build } from '../server.ts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { registerAndLogin } from '../test-helpers/auth.ts';

/**
 * «Alle kan ta den» (ST-3957): anyone in the rotation may do the open turn, the points go to the
 * one who did it, two at once get one winner and one «Allerede gjort av …», and the +N/-N
 * counter follows join, leave and «Nullstill». Emma, Jonas and Mathea take turns; Ola is in the
 * household but not in the rotation.
 */
describe('Alle kan ta den (ST-3957)', () => {
  let app: FastifyInstance;
  let pool: pg.Pool;
  let householdId: string;
  let parentToken: string;
  const token: Record<string, string> = {};
  const child: Record<string, string> = {};
  const today = new Date().toISOString().split('T')[0];

  async function insertTask(name: string, rotation: string[], countStart: string) {
    return (
      await pool.query(
        `INSERT INTO tasks (household_id, name, points, rule_type, rule_config, active, take_count_since)
         VALUES ($1, $2, 10, 'weekly_rotation', $3, true, $4) RETURNING id`,
        [
          householdId,
          name,
          JSON.stringify({
            rotationType: 'odd_even_week',
            assignedChildren: rotation,
            anyoneCanTake: true,
          }),
          countStart,
        ],
      )
    ).rows[0].id as string;
  }

  async function insertTurn(taskId: string, childId: string) {
    return (
      await pool.query(
        `INSERT INTO task_assignments (household_id, task_id, child_id, date, status)
         VALUES ($1, $2, $3, $4, 'pending') RETURNING id`,
        [householdId, taskId, childId, today],
      )
    ).rows[0].id as string;
  }

  function complete(assignmentId: string, who: string) {
    return app.inject({
      method: 'POST',
      url: `/api/assignments/${assignmentId}/complete`,
      headers: { Authorization: `Bearer ${token[who]}` },
    });
  }

  async function counters(taskId: string) {
    const response = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/tasks/${taskId}/take-counters`,
      headers: { Authorization: `Bearer ${parentToken}` },
    });
    assert.strictEqual(response.statusCode, 200, response.body);
    const body = JSON.parse(response.body) as {
      total: number;
      rows: { name: string; counter: number }[];
    };
    return {
      total: body.total,
      byName: Object.fromEntries(body.rows.map((r) => [r.name, r.counter])),
    };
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
        `ST-3957 ${stamp}`,
      ])
    ).rows[0].id;
    const parentEmail = `test-st3957-parent-${stamp}@example.com`;
    parentToken = (await registerAndLogin(app, parentEmail, 'TestPass123!')).accessToken;
    await pool.query(
      `INSERT INTO household_members (household_id, user_id, role)
       SELECT $1, id, 'admin' FROM users WHERE email = $2`,
      [householdId, parentEmail],
    );
    for (const name of ['Emma', 'Jonas', 'Mathea', 'Ola']) {
      const email = `test-st3957-${name.toLowerCase()}-${stamp}@example.com`;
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

  test("Jonas does Emma's turn: he gets the points, she keeps the row", async () => {
    const taskId = await insertTask(
      'Tømme oppvaskmaskinen',
      [child.Emma, child.Jonas, child.Mathea],
      new Date(Date.now() - 60_000).toISOString(),
    );
    const assignmentId = await insertTurn(taskId, child.Emma);

    const response = await complete(assignmentId, 'Jonas');
    assert.strictEqual(response.statusCode, 200, response.body);

    const row = (
      await pool.query(
        'SELECT child_id, completed_by, status FROM task_assignments WHERE id = $1',
        [assignmentId],
      )
    ).rows[0];
    assert.strictEqual(row.child_id, child.Emma);
    assert.strictEqual(row.completed_by, child.Jonas);
    assert.strictEqual(row.status, 'completed');
    const done = (
      await pool.query(
        'SELECT child_id, points_earned FROM task_completions WHERE task_assignment_id = $1',
        [assignmentId],
      )
    ).rows;
    assert.deepStrictEqual(done, [{ child_id: child.Jonas, points_earned: 10 }]);

    // Jonas +1 - 1/3 ≈ +1, the two others -1/3 ≈ 0
    const { total, byName } = await counters(taskId);
    assert.strictEqual(total, 1);
    assert.deepStrictEqual(byName, { Jonas: 1, Emma: 0, Mathea: 0 });

    // Mathea's «I dag»: Emma's row, done by Jonas; Emma's own row says Jonas did it
    const mathea = await app.inject({
      method: 'GET',
      url: `/api/children/me/tasks?householdId=${householdId}`,
      headers: { Authorization: `Bearer ${token.Mathea}` },
    });
    assert.strictEqual(mathea.statusCode, 200, mathea.body);
    const theirs = JSON.parse(mathea.body).tasks.find((t: { id: string }) => t.id === assignmentId);
    assert.strictEqual(theirs.takeOpen, true);
    assert.strictEqual(theirs.turnChildName, 'Emma');
    assert.strictEqual(theirs.doneByName, 'Jonas');
    assert.strictEqual(theirs.takeCounter, 0);
    // «Hvem ligger foran?» on Hjem loads the chore's counters by its id
    assert.strictEqual(theirs.taskId, taskId);

    const emma = await app.inject({
      method: 'GET',
      url: `/api/children/me/tasks?householdId=${householdId}`,
      headers: { Authorization: `Bearer ${token.Emma}` },
    });
    const body = JSON.parse(emma.body);
    const own = body.tasks.find((t: { id: string }) => t.id === assignmentId);
    assert.strictEqual(own.takeOpen, false);
    assert.strictEqual(own.doneByName, 'Jonas');
    assert.strictEqual(body.completedPoints, 0);
  });

  test("an open turn shows on the others' «I dag» with their own counter", async () => {
    const taskId = await insertTask(
      'Dekke bord',
      [child.Emma, child.Jonas],
      new Date().toISOString(),
    );
    const assignmentId = await insertTurn(taskId, child.Emma);
    const response = await app.inject({
      method: 'GET',
      url: `/api/children/me/tasks?householdId=${householdId}`,
      headers: { Authorization: `Bearer ${token.Jonas}` },
    });
    const row = JSON.parse(response.body).tasks.find((t: { id: string }) => t.id === assignmentId);
    assert.ok(row, "Jonas sees Emma's open turn");
    assert.strictEqual(row.status, 'pending');
    assert.strictEqual(row.takeOpen, true);
    assert.strictEqual(row.turnChildName, 'Emma');
    assert.strictEqual(row.doneByName, null);
    assert.strictEqual(row.takeCounter, 0);

    // Ola is not in the rotation: he neither sees it nor may do it
    const ola = await app.inject({
      method: 'GET',
      url: `/api/children/me/tasks?householdId=${householdId}`,
      headers: { Authorization: `Bearer ${token.Ola}` },
    });
    assert.ok(!JSON.parse(ola.body).tasks.some((t: { id: string }) => t.id === assignmentId));
    const refused = await complete(assignmentId, 'Ola');
    assert.strictEqual(refused.statusCode, 403);
  });

  test('two at once: one wins, the other gets ALREADY_DONE with the winner', async () => {
    const taskId = await insertTask(
      'Støvsuge stua',
      [child.Emma, child.Jonas, child.Mathea],
      new Date().toISOString(),
    );
    const assignmentId = await insertTurn(taskId, child.Mathea);

    const [a, b] = await Promise.all([
      complete(assignmentId, 'Emma'),
      complete(assignmentId, 'Jonas'),
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    assert.deepStrictEqual(codes, [200, 409], `${a.body} / ${b.body}`);
    const winner = a.statusCode === 200 ? 'Emma' : 'Jonas';
    const loser = JSON.parse((a.statusCode === 409 ? a : b).body);
    assert.strictEqual(loser.code, 'ALREADY_DONE');
    assert.strictEqual(loser.doneByName, winner);

    const done = await pool.query(
      'SELECT child_id FROM task_completions WHERE task_assignment_id = $1',
      [assignmentId],
    );
    assert.deepStrictEqual(done.rows, [{ child_id: child[winner] }]);
  });

  test('counter after join, leave and «Nullstill»', async () => {
    const start = new Date(Date.now() - 10 * 86_400_000);
    const taskId = await insertTask(
      'Rydde rommet',
      [child.Emma, child.Jonas, child.Mathea],
      start.toISOString(),
    );
    // Jonas did it three times since the count started: fair share is one each
    for (let day = 1; day <= 3; day += 1) {
      const date = new Date(start.getTime() + day * 86_400_000);
      const assignmentId = (
        await pool.query(
          `INSERT INTO task_assignments (household_id, task_id, child_id, date, status, completed_by)
           VALUES ($1, $2, $3, $4, 'completed', $5) RETURNING id`,
          [householdId, taskId, child.Emma, date.toISOString().split('T')[0], child.Jonas],
        )
      ).rows[0].id;
      await pool.query(
        `INSERT INTO task_completions (household_id, task_assignment_id, child_id, points_earned, completed_at)
         VALUES ($1, $2, $3, 10, $4)`,
        [householdId, assignmentId, child.Jonas, date],
      );
    }
    assert.deepStrictEqual((await counters(taskId)).byName, { Jonas: 2, Emma: -1, Mathea: -1 });

    const update = (assignedChildren: string[]) =>
      app.inject({
        method: 'PUT',
        url: `/api/households/${householdId}/tasks/${taskId}`,
        headers: { Authorization: `Bearer ${parentToken}` },
        payload: {
          ruleConfig: { rotationType: 'odd_even_week', assignedChildren, anyoneCanTake: true },
        },
      });

    // Ola joins: he starts at 0, the others keep theirs
    const joined = await update([child.Emma, child.Jonas, child.Mathea, child.Ola]);
    assert.strictEqual(joined.statusCode, 200, joined.body);
    assert.deepStrictEqual((await counters(taskId)).byName, {
      Jonas: 2,
      Ola: 0,
      Emma: -1,
      Mathea: -1,
    });

    // Mathea leaves: the three completions are shared by Emma and Jonas (3 - 1.5, -1.5)
    const left = await update([child.Emma, child.Jonas, child.Ola]);
    assert.strictEqual(left.statusCode, 200, left.body);
    assert.deepStrictEqual((await counters(taskId)).byName, { Jonas: 2, Ola: 0, Emma: -2 });

    // A child may not reset; a parent may, and everyone starts at 0 again
    const childReset = await app.inject({
      method: 'POST',
      url: `/api/households/${householdId}/tasks/${taskId}/take-counters/reset`,
      headers: { Authorization: `Bearer ${token.Jonas}` },
    });
    assert.strictEqual(childReset.statusCode, 403);
    const reset = await app.inject({
      method: 'POST',
      url: `/api/households/${householdId}/tasks/${taskId}/take-counters/reset`,
      headers: { Authorization: `Bearer ${parentToken}` },
    });
    assert.strictEqual(reset.statusCode, 200, reset.body);
    const after = await counters(taskId);
    assert.strictEqual(after.total, 0);
    assert.deepStrictEqual(after.byName, { Emma: 0, Jonas: 0, Ola: 0 });
  });

  test('a taken turn is undone by the one who took it, and completed_by is cleared (ST-3971)', async () => {
    const taskId = await insertTask(
      'Bære ut søppel',
      [child.Emma, child.Jonas, child.Mathea],
      new Date(Date.now() - 60_000).toISOString(),
    );
    const assignmentId = await insertTurn(taskId, child.Emma);
    const done = await complete(assignmentId, 'Jonas');
    assert.strictEqual(done.statusCode, 200, done.body);

    const uncomplete = (who: string) =>
      app.inject({
        method: 'POST',
        url: `/api/assignments/${assignmentId}/uncomplete`,
        headers: { Authorization: `Bearer ${token[who]}` },
      });

    // Emma owns the turn but must not take Jonas's points away
    const byEmma = await uncomplete('Emma');
    assert.strictEqual(byEmma.statusCode, 403, byEmma.body);

    const byJonas = await uncomplete('Jonas');
    assert.strictEqual(byJonas.statusCode, 200, byJonas.body);

    const row = (
      await pool.query(
        'SELECT child_id, completed_by, status FROM task_assignments WHERE id = $1',
        [assignmentId],
      )
    ).rows[0];
    assert.deepStrictEqual(row, { child_id: child.Emma, completed_by: null, status: 'pending' });
    const completions = await pool.query(
      'SELECT 1 FROM task_completions WHERE task_assignment_id = $1',
      [assignmentId],
    );
    assert.strictEqual(completions.rows.length, 0);
  });

  test("a taken turn moves out of the owner's day total into the doer's (ST-3971)", async () => {
    const totals = async (who: string) => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/children/me/tasks?householdId=${householdId}`,
        headers: { Authorization: `Bearer ${token[who]}` },
      });
      const body = JSON.parse(response.body);
      return { total: body.totalPointsToday, completed: body.completedPoints };
    };
    const taskId = await insertTask(
      'Vanne blomstene',
      [child.Emma, child.Jonas, child.Mathea],
      new Date(Date.now() - 60_000).toISOString(),
    );
    const assignmentId = await insertTurn(taskId, child.Emma);
    const emmaBefore = await totals('Emma');
    const jonasBefore = await totals('Jonas');

    const done = await complete(assignmentId, 'Jonas');
    assert.strictEqual(done.statusCode, 200, done.body);

    const emmaAfter = await totals('Emma');
    const jonasAfter = await totals('Jonas');
    assert.strictEqual(emmaAfter.total, emmaBefore.total - 10);
    assert.strictEqual(emmaAfter.completed, emmaBefore.completed);
    assert.strictEqual(jonasAfter.total, jonasBefore.total + 10);
    assert.strictEqual(jonasAfter.completed, jonasBefore.completed + 10);
  });

  test("a child who takes an adult's turn gets the points (ST-3971)", async () => {
    const adultId = (
      await pool.query(
        `INSERT INTO children (household_id, name, birth_year, is_adult)
         VALUES ($1, 'Mamma', 1985, TRUE) RETURNING id`,
        [householdId],
      )
    ).rows[0].id;
    const taskId = await insertTask(
      'Handle mat',
      [adultId, child.Jonas],
      new Date(Date.now() - 60_000).toISOString(),
    );
    const assignmentId = await insertTurn(taskId, adultId);
    const done = await complete(assignmentId, 'Jonas');
    assert.strictEqual(done.statusCode, 200, done.body);
    const earned = (
      await pool.query(
        'SELECT child_id, points_earned FROM task_completions WHERE task_assignment_id = $1',
        [assignmentId],
      )
    ).rows;
    assert.deepStrictEqual(earned, [{ child_id: child.Jonas, points_earned: 10 }]);
  });

  test('someone outside the household is not told who took the turn', async () => {
    const taskId = await insertTask(
      'Rydde gangen',
      [child.Emma, child.Jonas, child.Mathea],
      new Date(Date.now() - 60_000).toISOString(),
    );
    const assignmentId = await insertTurn(taskId, child.Emma);
    const done = await complete(assignmentId, 'Jonas');
    assert.strictEqual(done.statusCode, 200, done.body);

    const outsider = await registerAndLogin(
      app,
      `test-st3957-outsider-${Date.now()}@example.com`,
      'TestPass123!',
    );
    const response = await app.inject({
      method: 'POST',
      url: `/api/assignments/${assignmentId}/complete`,
      headers: { Authorization: `Bearer ${outsider.accessToken}` },
    });
    assert.notStrictEqual(response.statusCode, 409, response.body);
    assert.ok(!response.body.includes('Jonas'), response.body);
  });
});
