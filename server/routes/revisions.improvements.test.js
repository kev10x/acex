'use strict';

/**
 * "Improvements to be made" for a marked revision, built in the background on request.
 *
 * Run:  node --test server/routes/revisions.improvements.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

function setup(aiReply, revisionRow) {
  const updates = [];
  const query = async (sql, params) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT id FROM revision_series')) return params[0] === 3 && params[1] === 7 ? [{ id: 3 }] : [];
    if (q.startsWith('SELECT rv.marking_result_id, rv.check_type')) return params[1] === 2 ? [revisionRow] : [];
    if (q.startsWith('UPDATE marking_results SET improvement_plan')) { updates.push(JSON.parse(params[0])); return {}; }
    return [];
  };
  delete require.cache[require.resolve('../services/improvementPlanService')];
  const { module: router, restore } = loadWithMocks(path.join(__dirname, 'revisions.js'), {
    '../database/connection': { query, rowsOf: (r) => r, firstRow: (r) => (Array.isArray(r) ? r[0] : null) || null },
    '../middleware/auth': {
      requireAuth: (req, _res, next) => { req.user = { id: 7, role: 'lecturer' }; next(); },
      requireRoles: () => (_req, _res, next) => next(),
      normalizeRole: (role) => role
    },
    '../services/aiService': { createCompletionWithRetry: async () => aiReply }
  });
  const app = express();
  app.use(express.json());
  app.use('/revisions', router);
  return { app, router, updates, restore: () => { restore(); delete require.cache[require.resolve('../services/improvementPlanService')]; } };
}

const ROW = {
  marking_result_id: 501, check_type: 'full', extracted_text: 'CHAPTER 1 INTRODUCTION\nText.',
  scores: JSON.stringify([{ criterion_name: 'Methodology', points_awarded: 10, max_points: 20, feedback: 'Weak.' }]),
  feedback: 'Overall.', review_comments: null, corrections: '[]', language_errors: '[]',
  comparison_json: JSON.stringify({ previous_feedback: [{ id: 1, comment: 'Justify sampling.', status: 'not_addressed' }] })
};

test('building the table returns at once and saves the rows when ready', async (t) => {
  const { app, router, updates, restore } = setup({ content: JSON.stringify({ improvements: [
    { section: 'CHAPTER 1 INTRODUCTION', issue: 'Aims unclear.', change: 'State three research questions.', priority: 'high', criterion: 'Methodology' }
  ] }) }, ROW);
  t.after(restore);

  const res = await request(app).post('/revisions/3/revisions/2/improvements');
  assert.equal(res.status, 202);
  assert.equal(res.body.improvement_plan.status, 'generating');
  await router.waitForRevisionJobs();
  assert.equal(updates[0].status, 'generating');
  assert.deepEqual(updates[1].rows.map((r) => [r.section, r.change, r.priority, r.criterion]), [
    ['CHAPTER 1 INTRODUCTION', 'State three research questions.', 'high', 'Methodology']
  ]);
});

test('a failure is saved with its reason; editing checks and unknown revisions are refused', async (t) => {
  const failing = setup({ content: '' }, ROW);
  t.after(failing.restore);
  assert.equal((await request(failing.app).post('/revisions/3/revisions/2/improvements')).status, 202);
  await failing.router.waitForRevisionJobs();
  assert.deepEqual(failing.updates[1], { status: 'failed', error: 'The AI returned an empty improvement plan.' });
  assert.equal((await request(failing.app).post('/revisions/3/revisions/9/improvements')).status, 404);
  assert.equal((await request(failing.app).post('/revisions/4/revisions/2/improvements')).status, 404);
  failing.restore();

  const editing = setup({ content: '' }, { ...ROW, check_type: 'editing' });
  assert.equal((await request(editing.app).post('/revisions/3/revisions/2/improvements')).status, 400);
  editing.restore();
});
