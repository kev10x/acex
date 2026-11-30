'use strict';

/**
 * Revision tracker: an editing-only check (no rubric marks), compared with the revision before it.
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

const V1 = 'CHAPTER 1 INTRODUCTION\nTeachers leaves rural schools within two years.\nCHAPTER 2 METHOD\nWe interviewd fourteen principals.';
const V2 = 'CHAPTER 1 INTRODUCTION\nTeachers leave rural schools within two years.\nCHAPTER 2 METHOD\nWe interviewd fourteen principals.';

test('an editing check is stored without marks, listed by chapter and compared with the previous revision', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-editing-'));
  const savedUploadDir = process.env.UPLOAD_DIR;
  process.env.UPLOAD_DIR = dir;

  const inserts = { marking: [], revisions: [] };
  const query = async (sql, params) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT rs.*, r.criteria, r.total_points')) return params[0] === 3 ? [{ id: 3, rubric_id: 8, student_name: 'Pat', total_points: 100 }] : [];
    if (q.startsWith('SELECT COUNT(*) AS cnt FROM revision_submissions')) return [{ cnt: 1 }];
    if (q.startsWith('INSERT INTO assignments')) return { insertId: 71, rows: [{ id: 71 }] };
    if (q.startsWith('UPDATE assignments')) return {};
    if (q.startsWith('SELECT * FROM rubrics')) return [{ id: 8, name: 'Rubric', criteria: '[]' }];
    if (q.startsWith('INSERT INTO marking_results')) { inserts.marking.push(params); return { insertId: 501, rows: [{ id: 501 }] }; }
    if (q.startsWith('SELECT rv.revision_number, mr.language_errors')) {
      return [{ revision_number: 1, language_errors: JSON.stringify([
        { id: 1, error_type: 'grammar', error_text: 'Teachers leaves rural schools', correction: 'Teachers leave rural schools', location: 'Chapter 1' }
      ]) }];
    }
    if (q.startsWith('INSERT INTO revision_submissions')) { inserts.revisions.push({ sql: q, params }); return { insertId: 601, rows: [{ id: 601 }] }; }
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
    '../services/documentExtractService': { extractTextFromDocument: async () => V2 },
    '../services/markingService': {
      generateMarking: async () => { throw new Error('an editing check must not mark against the rubric'); },
      parseMarkingResponsePayload: () => ({}),
      parseAiJsonResponse: (text) => ({ parsed: JSON.parse(text) })
    },
    '../services/aiService': {
      createCompletionWithRetry: async () => ({
        content: JSON.stringify({ issues: [{ quote: 'We interviewd fourteen principals', correction: 'We interviewed fourteen principals', type: 'spelling', explanation: 'Spelling.' }] })
      })
    }
  });
  t.after(() => {
    restore();
    delete require.cache[require.resolve('../services/editingCheckService')];
    if (savedUploadDir === undefined) delete process.env.UPLOAD_DIR; else process.env.UPLOAD_DIR = savedUploadDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const app = express();
  app.use('/revisions', router);

  const res = await request(app)
    .post('/revisions/3/upload')
    .field('check_type', 'editing')
    .attach('file', Buffer.from(V2), 'thesis-v2.txt');

  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.check_type, 'editing');
  assert.equal(res.body.revision_number, 2);
  assert.deepEqual(res.body.language_errors.map((i) => [i.chapter, i.error_text, i.correction]), [
    ['CHAPTER 2 METHOD', 'We interviewd fourteen principals', 'We interviewed fourteen principals']
  ]);
  assert.deepEqual(res.body.summary.by_chapter, [{ chapter: 'CHAPTER 2 METHOD', count: 1 }]);
  assert.equal(res.body.comparison.items[0].status, 'corrected');
  assert.equal(res.body.comparison.corrected, 1);

  const [marking] = inserts.marking;
  assert.equal(marking[3], '[]', 'no rubric scores');
  assert.equal(marking[5], null, 'no total score');
  assert.equal(JSON.parse(marking[9]).length, 1, 'issues stored as language errors');
  const [revision] = inserts.revisions;
  assert.match(revision.sql, /check_type/);
  assert.equal(revision.params[4], null, 'no progress score');
  assert.equal(revision.params[6], 'editing');
});
