'use strict';

/**
 * Revision tracker uploads: the request returns at once and the work runs in the background
 * ('processing' → 'completed' | 'failed'). Covers the editing-only check (no rubric marks),
 * failures with the reason, retry, and revisions interrupted by a restart.
 *
 * Run:  node --test server/routes/revisions.editing.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

const V2 = 'CHAPTER 1 INTRODUCTION\nTeachers leave rural schools within two years.\nCHAPTER 2 METHOD\nWe interviewd fourteen principals.';

function setup({ aiReply, extract = async () => V2 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-upload-'));
  const savedUploadDir = process.env.UPLOAD_DIR;
  process.env.UPLOAD_DIR = dir;

  const db = { marking: [], revisions: [], updates: [], retryRow: null };
  const query = async (sql, params) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT rs.id FROM revision_series rs')) return params[0] === 3 && params[1] === 7 ? [{ id: 3 }] : [];
    if (q.startsWith('SELECT id FROM revision_series')) return params[0] === 3 ? [{ id: 3 }] : [];
    if (q.startsWith('SELECT rs.*, r.criteria, r.total_points')) return [{ id: 3, rubric_id: 8, student_name: 'Pat', total_points: 100 }];
    if (q.startsWith('SELECT MAX(revision_number) AS max_number FROM revision_submissions')) return [{ max_number: 1 }];
    if (q.startsWith('INSERT INTO assignments')) return { insertId: 71, rows: [{ id: 71 }] };
    if (q.startsWith('UPDATE assignments')) return {};
    if (q.startsWith('SELECT * FROM rubrics')) return [{ id: 8, name: 'Rubric', criteria: '[]' }];
    if (q.startsWith('INSERT INTO marking_results')) { db.marking.push(params); return { insertId: 501, rows: [{ id: 501 }] }; }
    if (q.startsWith('SELECT rv.revision_number, mr.language_errors')) {
      return [{ revision_number: 1, language_errors: JSON.stringify([
        { id: 1, error_type: 'grammar', error_text: 'Teachers leaves rural schools', correction: 'Teachers leave rural schools' }
      ]) }];
    }
    if (q.startsWith('INSERT INTO revision_submissions')) { db.revisions.push(params); return { insertId: 601, rows: [{ id: 601 }] }; }
    if (q.startsWith('UPDATE revision_submissions')) { db.updates.push({ sql: q, params }); return {}; }
    if (q.startsWith('SELECT rv.id, rv.revision_number, rv.assignment_id')) return db.retryRow ? [db.retryRow] : [];
    if (q.startsWith('SELECT rs.*, r.name AS rubric_name, r.total_points, r.criteria')) return [{ id: 3, name: 'Thesis', student_name: 'Pat', rubric_id: 8, total_points: 100, criteria: '[]' }];
    if (q.startsWith('SELECT rv.id, rv.revision_number, rv.progress_score')) return db.listRows || [];
    return [];
  };
  delete require.cache[require.resolve('../services/editingCheckService')];
  const { module: router, restore } = loadWithMocks(path.join(__dirname, 'revisions.js'), {
    '../database/connection': { query, rowsOf: (r) => (Array.isArray(r) ? r : r?.rows || []), firstRow: (r) => (Array.isArray(r) ? r[0] : r?.rows?.[0]) || null },
    '../middleware/auth': {
      requireAuth: (req, _res, next) => { req.user = { id: 7, role: 'lecturer' }; next(); },
      requireRoles: () => (_req, _res, next) => next(),
      normalizeRole: (role) => role
    },
    '../services/documentExtractService': { extractTextFromDocument: extract },
    '../services/markingService': {
      generateMarking: async () => { throw new Error('AI marking failed: rate limited'); },
      parseMarkingResponsePayload: () => ({}),
      parseAiJsonResponse: (text) => ({ parsed: JSON.parse(text) })
    },
    '../services/aiService': { createCompletionWithRetry: async () => aiReply }
  });
  const app = express();
  app.use('/revisions', router);
  const cleanup = () => {
    restore();
    delete require.cache[require.resolve('../services/editingCheckService')];
    if (savedUploadDir === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = savedUploadDir;
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { app, db, router, dir, cleanup };
}

const editingReply = { content: JSON.stringify({ issues: [{ quote: 'We interviewd fourteen principals', correction: 'We interviewed fourteen principals', type: 'spelling' }] }) };

test('the upload returns at once; the editing check then completes in the background', async (t) => {
  const { app, db, router, cleanup } = setup({ aiReply: editingReply });
  t.after(cleanup);

  const res = await request(app).post('/revisions/3/upload').field('check_type', 'editing').attach('file', Buffer.from(V2), 'thesis-v2.txt');
  assert.equal(res.status, 202, JSON.stringify(res.body));
  assert.deepEqual([res.body.status, res.body.check_type, res.body.revision_number], ['processing', 'editing', 2]);
  assert.deepEqual(db.revisions[0].slice(1), [2, 71, null, null, null, 'editing', 'processing', null], 'saved as processing first, in the whole document');

  await router.waitForRevisionJobs();
  const [marking] = db.marking;
  assert.equal(marking[3], '[]', 'no rubric scores');
  assert.equal(marking[5], null, 'no total score');
  const issues = JSON.parse(marking[9]);
  assert.deepEqual(issues.map((i) => [i.chapter, i.correction]), [['CHAPTER 2 METHOD', 'We interviewed fourteen principals']]);

  const done = db.updates.find((u) => u.sql.includes('SET marking_result_id'));
  const [markingResultId, progress, comparisonJson, status, error, revisionId] = done.params;
  assert.deepEqual([markingResultId, progress, status, error, revisionId], [501, null, 'completed', null, 601]);
  const comparison = JSON.parse(comparisonJson);
  assert.equal(comparison.items[0].status, 'corrected');
});

test('a failure is recorded with its reason, can be retried, and an interrupted revision shows as failed', async (t) => {
  const { app, db, router, cleanup, dir } = setup({ aiReply: editingReply });
  t.after(cleanup);

  const res = await request(app).post('/revisions/3/upload').field('check_type', 'full').attach('file', Buffer.from(V2), 'essay.txt');
  assert.equal(res.status, 202);
  await router.waitForRevisionJobs();
  const failed = db.updates.find((u) => u.params[0] === 'failed');
  assert.deepEqual(failed.params, ['failed', 'AI marking failed: rate limited', 601]);

  // Retry runs it again from the stored file.
  const stored = path.join(dir, 'stored-essay.txt');
  fs.writeFileSync(stored, V2);
  db.retryRow = { id: 601, revision_number: 2, assignment_id: 71, check_type: 'editing', status: 'failed', file_path: stored, filename: 'essay.txt' };
  const retry = await request(app).post('/revisions/3/revisions/2/retry');
  assert.equal(retry.status, 202);
  await router.waitForRevisionJobs();
  assert.ok(db.updates.some((u) => u.params[0] === 'processing' && u.params[2] === 601), 'set back to processing');
  assert.ok(db.updates.some((u) => u.sql.includes('SET marking_result_id') && u.params[3] === 'completed'));

  db.retryRow = { ...db.retryRow, status: 'completed' };
  assert.equal((await request(app).post('/revisions/3/revisions/2/retry')).status, 409);
  db.retryRow = { ...db.retryRow, status: 'failed', file_path: path.join(dir, 'gone.txt') };
  assert.equal((await request(app).post('/revisions/3/revisions/2/retry')).status, 410);

  // A revision left 'processing' with no job running (server restart) reads as failed.
  db.listRows = [{ id: 999, revision_number: 3, status: 'processing', check_type: 'full', scores: '[]', uploaded_at: new Date().toISOString() }];
  const detail = await request(app).get('/revisions/3');
  assert.equal(detail.body.revisions[0].status, 'failed');
  assert.match(detail.body.revisions[0].error_message, /interrupted/);
});
