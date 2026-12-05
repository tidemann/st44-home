import { test, describe, before, after } from 'node:test';
import assert from 'node:assert';
import { build } from '../server.ts';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { registerAndLogin } from '../test-helpers/auth.ts';
import { ensureAdultProfile } from '../services/adult-profile.service.ts';

/**
 * Chores for parents (ST-3442): every parent/admin has one adult profile in `children`
 * (is_adult = TRUE). Adults can be given chores, earn no points, and stay out of the
 * child lists, points, rankings, rewards and QR login.
 */

describe('Adult profiles for parent chores (ST-3442)', () => {
  let app: FastifyInstance;
  let pool: pg.Pool;
  let parentToken: string;
  let parentId: string;
  let emmaToken: string;
  let householdId: string;
  let adultId: string;
  let emma: string;
  let dailyTaskId: string;
  let adultAssignmentId: string;
  let emmaAssignmentId: string;
  const userIds: string[] = [];
  const householdIds: string[] = [];

  const stamp = Date.now();
  const today = new Date().toISOString().split('T')[0];
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function adultRows(hid: string, uid: string) {
    const res = await pool.query(
      'SELECT id, name FROM children WHERE household_id = $1 AND user_id = $2 AND is_adult',
      [hid, uid],
    );
    return res.rows as Array<{ id: string; name: string }>;
  }

  async function balance(childId: string): Promise<number> {
    const res = await pool.query(
      'SELECT points_balance FROM child_points_balance WHERE child_id = $1',
      [childId],
    );
    return Number(res.rows[0]?.points_balance ?? 0);
  }

  async function register(label: string, firstName: string) {
    const email = `adult-chores-${label}-${stamp}@example.com`;
    const data = await registerAndLogin(app, email, 'TestPass123!', firstName, 'Test');
    const id = (await pool.query('SELECT id FROM users WHERE email = $1', [email])).rows[0]
      .id as string;
    userIds.push(id);
    const own = await pool.query('SELECT household_id FROM household_members WHERE user_id = $1', [
      id,
    ]);
    householdIds.push(...own.rows.map((r) => r.household_id as string));
    return { token: data.accessToken, id, email };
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

    const parent = await register('parent', 'Mor');
    parentToken = parent.token;
    parentId = parent.id;

    const hh = await app.inject({
      method: 'POST',
      url: '/api/households',
      headers: auth(parentToken),
      payload: { name: `Adult chores ${stamp}` },
    });
    assert.strictEqual(hh.statusCode, 201, hh.body);
    householdId = JSON.parse(hh.body).id;
    householdIds.push(householdId);

    emma = (
      await pool.query(
        `INSERT INTO children (household_id, name, birth_year) VALUES ($1, 'Emma', 2015) RETURNING id`,
        [householdId],
      )
    ).rows[0].id;
    const child = await register('emma', 'Emma');
    await pool.query(
      `INSERT INTO household_members (household_id, user_id, role) VALUES ($1, $2, 'child')`,
      [householdId, child.id],
    );
    await pool.query('UPDATE children SET user_id = $1 WHERE id = $2', [child.id, emma]);
    emmaToken = child.token;

    // A daily chore for the parent and one for Emma, today
    dailyTaskId = (
      await pool.query(
        `INSERT INTO tasks (household_id, name, points, rule_type, active)
         VALUES ($1, 'Støvsuge', 10, 'daily', true) RETURNING id`,
        [householdId],
      )
    ).rows[0].id;
  });

  after(async () => {
    await pool.query('DELETE FROM households WHERE id = ANY($1)', [householdIds]);
    await pool.query('DELETE FROM users WHERE id = ANY($1)', [userIds]);
    await pool.end();
    await app.close();
  });

  test('(a) creating a household gives the admin one adult profile; ensuring it again is a no-op', async () => {
    const rows = await adultRows(householdId, parentId);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].name, 'Mor');
    adultId = rows[0].id;

    await ensureAdultProfile(pool, householdId, parentId);
    await ensureAdultProfile(pool, householdId, parentId);
    assert.strictEqual((await adultRows(householdId, parentId)).length, 1);

    // The household made at sign-up has one too
    const all = await pool.query(
      'SELECT COUNT(*)::int AS n FROM children WHERE user_id = $1 AND is_adult',
      [parentId],
    );
    assert.strictEqual(all.rows[0].n, 2);

    // A child member never gets one
    const emmaUser = await pool.query('SELECT user_id FROM children WHERE id = $1', [emma]);
    await ensureAdultProfile(pool, householdId, emmaUser.rows[0].user_id);
    const emmaRows = await pool.query(
      'SELECT COUNT(*)::int AS n FROM children WHERE user_id = $1 AND household_id = $2',
      [emmaUser.rows[0].user_id, householdId],
    );
    assert.strictEqual(emmaRows.rows[0].n, 1);

    adultAssignmentId = (
      await pool.query(
        `INSERT INTO task_assignments (household_id, task_id, child_id, date, status)
         VALUES ($1, $2, $3, $4, 'pending') RETURNING id`,
        [householdId, dailyTaskId, adultId, today],
      )
    ).rows[0].id;
    emmaAssignmentId = (
      await pool.query(
        `INSERT INTO task_assignments (household_id, task_id, child_id, date, status)
         VALUES ($1, $2, $3, $4, 'pending') RETURNING id`,
        [householdId, dailyTaskId, emma, today],
      )
    ).rows[0].id;
  });

  test('(b) the children list leaves adults out unless includeAdults=true', async () => {
    const plain = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/children`,
      headers: auth(parentToken),
    });
    assert.strictEqual(plain.statusCode, 200, plain.body);
    const kids = JSON.parse(plain.body).children as Array<{ id: string; isAdult: boolean }>;
    assert.deepStrictEqual(
      kids.map((c) => c.id),
      [emma],
    );
    assert.strictEqual(kids[0].isAdult, false);

    const withAdults = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/children?includeAdults=true`,
      headers: auth(parentToken),
    });
    assert.strictEqual(withAdults.statusCode, 200, withAdults.body);
    const all = JSON.parse(withAdults.body).children as Array<{
      id: string;
      name: string;
      isAdult: boolean;
      userId: string | null;
    }>;
    assert.strictEqual(all.length, 2);
    const adult = all.find((c) => c.id === adultId);
    assert.ok(adult);
    assert.strictEqual(adult.isAdult, true);
    assert.strictEqual(adult.userId, parentId);
    assert.strictEqual(adult.name, 'Mor');
    assert.strictEqual(all.find((c) => c.id === emma)?.isAdult, false);

    // The household still counts one child
    const list = await app.inject({
      method: 'GET',
      url: '/api/households',
      headers: auth(parentToken),
    });
    const mine = JSON.parse(list.body).find((h: { id: string }) => h.id === householdId);
    assert.strictEqual(mine.childrenCount, 1);
    assert.strictEqual(mine.childName, null);

    // An adult profile cannot be deleted as a child
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/households/${householdId}/children/${adultId}`,
      headers: auth(parentToken),
    });
    assert.strictEqual(del.statusCode, 404);
  });

  test('(c) a parent completes and undoes their own chore with no points; rankings stay children only', async () => {
    const list = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/assignments?days=1`,
      headers: auth(parentToken),
    });
    assert.strictEqual(list.statusCode, 200, list.body);
    const rows = JSON.parse(list.body).assignments as Array<{
      id: string;
      childId: string;
      childName: string;
      childIsAdult: boolean;
    }>;
    const mine = rows.find((r) => r.id === adultAssignmentId);
    assert.ok(mine);
    assert.strictEqual(mine.childIsAdult, true);
    assert.strictEqual(mine.childName, 'Mor');
    assert.strictEqual(rows.find((r) => r.id === emmaAssignmentId)?.childIsAdult, false);

    const done = await app.inject({
      method: 'POST',
      url: `/api/assignments/${adultAssignmentId}/complete`,
      headers: auth(parentToken),
    });
    assert.strictEqual(done.statusCode, 200, done.body);
    assert.strictEqual(JSON.parse(done.body).completion.pointsEarned, 0);
    const tc = await pool.query(
      'SELECT points_earned FROM task_completions WHERE task_assignment_id = $1',
      [adultAssignmentId],
    );
    assert.strictEqual(tc.rows[0].points_earned, 0);
    assert.strictEqual(await balance(adultId), 0);
    assert.strictEqual(await balance(emma), 0);

    const board = await app.inject({
      method: 'GET',
      url: `/api/stats/leaderboard?period=week&householdId=${householdId}`,
      headers: auth(parentToken),
    });
    assert.strictEqual(board.statusCode, 200, board.body);
    const rankings = JSON.parse(board.body).rankings as Array<{ userId: string; points: number }>;
    assert.deepStrictEqual(
      rankings.map((r) => r.userId),
      [emma],
    );

    const undo = await app.inject({
      method: 'POST',
      url: `/api/assignments/${adultAssignmentId}/uncomplete`,
      headers: auth(parentToken),
    });
    assert.strictEqual(undo.statusCode, 200, undo.body);
    assert.strictEqual(JSON.parse(undo.body).pointsRemoved, 0);
    const status = await pool.query('SELECT status FROM task_assignments WHERE id = $1', [
      adultAssignmentId,
    ]);
    assert.strictEqual(status.rows[0].status, 'pending');
  });

  test('(d) a child can neither complete nor undo a parent chore', async () => {
    const tick = await app.inject({
      method: 'POST',
      url: `/api/assignments/${adultAssignmentId}/complete`,
      headers: auth(emmaToken),
    });
    assert.strictEqual(tick.statusCode, 403, tick.body);

    const parentTick = await app.inject({
      method: 'POST',
      url: `/api/assignments/${adultAssignmentId}/complete`,
      headers: auth(parentToken),
    });
    assert.strictEqual(parentTick.statusCode, 200, parentTick.body);
    const undo = await app.inject({
      method: 'POST',
      url: `/api/assignments/${adultAssignmentId}/uncomplete`,
      headers: auth(emmaToken),
    });
    assert.strictEqual(undo.statusCode, 403, undo.body);
    const status = await pool.query('SELECT status FROM task_assignments WHERE id = $1', [
      adultAssignmentId,
    ]);
    assert.strictEqual(status.rows[0].status, 'completed');

    // Emma's own chore still pays her
    const own = await app.inject({
      method: 'POST',
      url: `/api/assignments/${emmaAssignmentId}/complete`,
      headers: auth(emmaToken),
    });
    assert.strictEqual(own.statusCode, 200, own.body);
    assert.strictEqual(JSON.parse(own.body).completion.pointsEarned, 10);
    assert.strictEqual(await balance(emma), 10);
  });

  test('(e) «Etter tur» with a parent and a child: the turn passes both ways', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/households/${householdId}/tasks`,
      headers: auth(parentToken),
      payload: {
        name: 'Ta ut søpla',
        points: 5,
        ruleType: 'next_in_line',
        ruleConfig: { assignedChildren: [adultId, emma] },
      },
    });
    assert.strictEqual(res.statusCode, 201, res.body);
    const taskId = JSON.parse(res.body).id as string;

    const turnOf = async () => {
      const r = await app.inject({
        method: 'GET',
        url: `/api/households/${householdId}/turns`,
        headers: auth(parentToken),
      });
      assert.strictEqual(r.statusCode, 200, r.body);
      const turn = (
        JSON.parse(r.body).turns as Array<{
          taskId: string;
          assignmentId: string;
          turnChildId: string;
        }>
      ).find((t) => t.taskId === taskId);
      assert.ok(turn);
      return turn;
    };

    const first = await turnOf();
    assert.strictEqual(first.turnChildId, adultId);

    const tick = await app.inject({
      method: 'POST',
      url: `/api/assignments/${first.assignmentId}/complete`,
      headers: auth(parentToken),
    });
    assert.strictEqual(tick.statusCode, 200, tick.body);
    const body = JSON.parse(tick.body);
    assert.strictEqual(body.completion.pointsEarned, 0);
    assert.strictEqual(body.turn.nextChildName, 'Emma');

    const second = await turnOf();
    assert.strictEqual(second.turnChildId, emma);

    const before = await balance(emma);
    const emmaTick = await app.inject({
      method: 'POST',
      url: `/api/assignments/${second.assignmentId}/complete`,
      headers: auth(emmaToken),
    });
    assert.strictEqual(emmaTick.statusCode, 200, emmaTick.body);
    assert.strictEqual(JSON.parse(emmaTick.body).turn.nextChildName, 'Mor');
    assert.strictEqual(await balance(emma), before + 5);
    assert.strictEqual((await turnOf()).turnChildId, adultId);
  });

  test("(f) the child's my-tasks carries the parents' chores of the day, read-only", async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/children/me/tasks?date=${today}`,
      headers: auth(emmaToken),
    });
    assert.strictEqual(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.adultTasks));
    const parentChore = body.adultTasks.find((t: { id: string }) => t.id === adultAssignmentId);
    assert.deepStrictEqual(parentChore, {
      id: adultAssignmentId,
      title: 'Støvsuge',
      childName: 'Mor',
      date: today,
      status: 'completed',
    });
    // Emma's own list does not hold it
    assert.ok(!body.tasks.some((t: { id: string }) => t.id === adultAssignmentId));
    assert.ok(body.tasks.some((t: { id: string }) => t.id === emmaAssignmentId));
  });

  test('(g) no QR login for an adult profile', async () => {
    const adult = await app.inject({
      method: 'POST',
      url: `/api/qr-auth/generate/${adultId}`,
      headers: auth(parentToken),
    });
    assert.strictEqual(adult.statusCode, 404, adult.body);
    const token = await app.inject({
      method: 'GET',
      url: `/api/qr-auth/token/${adultId}`,
      headers: auth(parentToken),
    });
    assert.strictEqual(token.statusCode, 404, token.body);

    const child = await app.inject({
      method: 'POST',
      url: `/api/qr-auth/generate/${emma}`,
      headers: auth(parentToken),
    });
    assert.strictEqual(child.statusCode, 201, child.body);

    // Even a token planted on the adult row does not sign in
    await pool.query(`UPDATE children SET qr_token = $1 WHERE id = $2`, [
      `adult-${stamp}`,
      adultId,
    ]);
    const login = await app.inject({
      method: 'POST',
      url: '/api/qr-auth/login',
      payload: { token: `adult-${stamp}` },
    });
    assert.notStrictEqual(login.statusCode, 200, login.body);
    await pool.query(`UPDATE children SET qr_token = NULL WHERE id = $1`, [adultId]);
  });

  test('(h) a parent with an adult profile is still a parent, not a child', async () => {
    const rewards = await app.inject({
      method: 'GET',
      url: '/api/children/me/rewards',
      headers: auth(parentToken),
    });
    assert.strictEqual(rewards.statusCode, 404, rewards.body);

    const myTasks = await app.inject({
      method: 'GET',
      url: `/api/children/me/tasks?householdId=${householdId}`,
      headers: auth(parentToken),
    });
    assert.strictEqual(myTasks.statusCode, 403, myTasks.body);

    const myTurns = await app.inject({
      method: 'GET',
      url: '/api/children/me/turns',
      headers: auth(parentToken),
    });
    assert.strictEqual(myTurns.statusCode, 404, myTurns.body);

    // The parent sees the scan codes, as parents do
    const turns = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/turns`,
      headers: auth(parentToken),
    });
    assert.strictEqual(turns.statusCode, 200, turns.body);
    for (const t of JSON.parse(turns.body).turns as Array<{ scanCode: string | null }>) {
      assert.ok(t.scanCode, 'a parent gets the code');
    }

    // Members: the parent is not listed with child stats
    const members = await app.inject({
      method: 'GET',
      url: `/api/households/${householdId}/members`,
      headers: auth(parentToken),
    });
    assert.strictEqual(members.statusCode, 200, members.body);
    const memberRows = JSON.parse(members.body) as Array<Record<string, unknown>>;
    const list = Array.isArray(memberRows)
      ? memberRows
      : ((memberRows as { members: Array<Record<string, unknown>> }).members ?? []);
    const me = list.find((m) => m.userId === parentId);
    assert.ok(me, 'the parent is a member');
    assert.ok(me.role === 'admin');
    assert.ok(!list.some((m) => m.childId === adultId), 'no adult in the child rows');
  });

  test('a parent who joins by invitation gets a profile, and loses it on leaving', async () => {
    const far = await register('far', 'Far');
    const invite = await app.inject({
      method: 'POST',
      url: `/api/households/${householdId}/invitations`,
      headers: auth(parentToken),
      payload: { email: far.email, role: 'parent' },
    });
    assert.strictEqual(invite.statusCode, 201, invite.body);
    const accept = await app.inject({
      method: 'POST',
      url: `/api/invitations/${JSON.parse(invite.body).token}/accept`,
      headers: auth(far.token),
      payload: {},
    });
    assert.strictEqual(accept.statusCode, 200, accept.body);
    const rows = await adultRows(householdId, far.id);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].name, 'Far');

    const leave = await app.inject({
      method: 'DELETE',
      url: `/api/households/${householdId}/members/me`,
      headers: auth(far.token),
    });
    assert.strictEqual(leave.statusCode, 204, leave.body);
    assert.strictEqual((await adultRows(householdId, far.id)).length, 0);
  });
});
