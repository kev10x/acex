'use strict';

/**
 * Background marking jobs: POST /mark/jobs returns at once and the marking result is read back
 * from GET /mark/jobs/:id; errors, cancelling and interrupted jobs are reported.
 *
 * Run:  node --test server/routes/mark.jobs.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

function setup(handler) {
  const jobs = new Map();
  const statements = [];
  const query = async (sql, params = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    statements.push(q);
    if (q.startsWith('INSERT INTO marking_background_jobs')) {
      const [id, userId, kind, status] = params;
      jobs.set(id, { id, user_id: userId, kind, status, cancel_requested: 0, created_at: new Date() });
      return { rows: [] };
    }
    if (q.startsWith('UPDATE marking_background_jobs SET status = ?, http_status')) {
      const [status, httpStatus, responseJson, errorMessage, id] = params;
      Object.assign(jobs.get(id), { status, http_status: httpStatus, response_json: responseJson, error_message: errorMessage });
      return { rows: [] };
    }
    if (q.startsWith('UPDATE marking_background_jobs SET cancel_requested')) {
      const job = jobs.get(params[1]);
      if (job && job.user_id === params[2] && job.status === 'processing') job.cancel_requested = 1;
      return { rows: [] };
    }
    if (q.startsWith('SELECT cancel_requested FROM marking_background_jobs')) return { rows: jobs.has(params[0]) ? [jobs.get(params[0])] : [] };
    if (q.startsWith('SELECT id, kind, status')) {
      const job = jobs.get(params[0]);
      return { rows: job && job.user_id === params[1] ? [job] : [] };
    }
    return { rows: [] };
  };
  const { module: router, restore } = loadWithMocks(path.join(__dirname, 'mark.js'), {
    '../database/connection': { query },
    '../middleware/auth': { requireAuth: (req, _res, next) => { req.user = { id: Number(req.get('x-user') || 7), role: 'lecturer' }; next(); } }
  });
  // Stand-in for the real marking handler behind POST /mark/single.
  const layer = router.stack.find((l) => l.route && l.route.path === '/single');
  layer.route.stack[layer.route.stack.length - 1].handle = handler;
  const app = express();
  app.use(express.json());
  app.use('/mark', router);
  return { app, router, jobs, statements, restore };
}

const poll = (app, id, user = 7) => request(app).get(`/mark/jobs/${id}`).set('x-user', String(user));

test('a marking job returns at once and its result is read back later', async (t) => {
  let seen = null;
  const { app, router, restore } = setup(async (req, res) => {
    seen = { body: req.body, user: req.user.id };
    await new Promise((r) => setTimeout(r, 20));
    res.json({ success: true, result: { id: 55, total_score: 72 } });
  });
  t.after(restore);

  const started = await request(app).post('/mark/jobs').send({ kind: 'single', assignment_id: 3, rubric_id: 4 });
  assert.equal(started.status, 202);
  assert.equal((await poll(app, started.body.job_id)).body.status, 'processing');

  await router.waitForMarkingJobs();
  const done = await poll(app, started.body.job_id);
  assert.equal(done.body.status, 'completed');
  assert.equal(done.body.http_status, 200);
  assert.deepEqual(done.body.response, { success: true, result: { id: 55, total_score: 72 } });
  assert.deepEqual(seen, { body: { assignment_id: 3, rubric_id: 4 }, user: 7 }, 'the handler gets the same body and user');

  assert.equal((await poll(app, started.body.job_id, 8)).status, 404, 'other users cannot read it');
  assert.equal((await request(app).post('/mark/jobs').send({ kind: 'everything' })).status, 400);
});

test('errors are kept with their status and message; a thrown error is a failure too', async (t) => {
  let call = 0;
  const { app, router, restore } = setup(async (_req, res) => {
    call += 1;
    if (call === 1) return res.status(404).json({ error: 'Rubric not found' });
    throw new Error('AI provider unavailable');
  });
  t.after(restore);

  const first = await request(app).post('/mark/jobs').send({ kind: 'single' });
  const second = await request(app).post('/mark/jobs').send({ kind: 'single' });
  await router.waitForMarkingJobs();
  const a = (await poll(app, first.body.job_id)).body;
  const b = (await poll(app, second.body.job_id)).body;
  assert.deepEqual([a.status, a.http_status, a.error_message, a.response], ['failed', 404, 'Rubric not found', { error: 'Rubric not found' }]);
  assert.deepEqual([b.status, b.http_status, b.error_message], ['failed', 500, 'AI provider unavailable']);
});

test('cancelling makes the marking stop as if the browser had gone away', async (t) => {
  const { app, router, restore } = setup(async (req, res) => {
    // Like the real handlers: check between steps whether the client is still there.
    for (let i = 0; i < 100; i++) {
      if (req.aborted || req.socket.destroyed) return res.status(499).json({ success: false, cancelled: true, message: 'Marking request was cancelled' });
      await new Promise((r) => setTimeout(r, 100));
    }
    return res.json({ success: true });
  });
  t.after(restore);

  const started = await request(app).post('/mark/jobs').send({ kind: 'single' });
  assert.equal((await request(app).post(`/mark/jobs/${started.body.job_id}/cancel`)).status, 202);
  await router.waitForMarkingJobs();
  const job = (await poll(app, started.body.job_id)).body;
  assert.deepEqual([job.status, job.http_status], ['cancelled', 499]);
});

test('jobs left processing by an earlier server process are marked as interrupted', async (t) => {
  const { app, statements, restore } = setup(async (_req, res) => res.json({ success: true }));
  t.after(restore);
  await request(app).post('/mark/jobs').send({ kind: 'single' });
  assert.ok(statements.some((s) => s.startsWith("UPDATE marking_background_jobs SET status = 'failed', error_message = ? WHERE status = 'processing' AND created_at < ?")));
});
