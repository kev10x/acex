'use strict';

/**
 * Lecturer document chat on results and on revisions.
 *
 * Run:  node --test server/routes/documentChat.routes.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

const authAs = (user) => ({
  requireAuth: (req, _res, next) => { req.user = user; next(); },
  requireRoles: (roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Forbidden' })),
  requireFeature: () => (_req, _res, next) => next(),
  normalizeRole: (role) => role
});

const aiMock = (prompts) => ({
  createCompletionWithRetry: async ({ messages }) => {
    prompts.push(messages);
    return { content: 'Comment 3 is partly addressed: the new sentence in 3.2 gives a reason.' };
  }
});

const mount = (file, mocks, base) => {
  // The chat service must load the mocked aiService.
  delete require.cache[require.resolve('../services/documentChatService')];
  const { module: router, restore } = loadWithMocks(path.join(__dirname, file), mocks);
  const app = express();
  app.use(express.json());
  app.use(base, router);
  return { app, restore: () => { restore(); delete require.cache[require.resolve('../services/documentChatService')]; } };
};

test('results: lecturers ask about their own marked document', async (t) => {
  const prompts = [];
  const row = {
    id: 5, user_id: 7, filename: 'thesis.pdf', extracted_text: 'A purposive sample of 14 principals was interviewed.',
    rubric_name: 'Masters rubric', max_points: 100, total_score: 58, override_total_score: 61,
    feedback: 'AI feedback', custom_feedback: 'Lecturer feedback',
    scores: JSON.stringify([{ criterion_name: 'Methodology', points_awarded: 12, max_points: 20, feedback: 'Justify the sample.' }]),
    review_comments: JSON.stringify([{ id: 3, section: '3.2 Sampling', quote: 'purposive sample', comment: 'Justify the sample size.', severity: 'major' }]),
    corrections: '[]'
  };
  const query = async (sql, params) => {
    if (sql.includes('LEFT JOIN marking_result_moderation mm')) return { rows: Number(params[0]) === 5 && params[1] === 7 ? [row] : [] };
    return { rows: [] };
  };
  const lecturer = mount('results.js', {
    '../database/connection': { query },
    '../middleware/auth': authAs({ id: 7, role: 'lecturer' }),
    '../services/feedbackVideoService': {},
    '../services/aiService': aiMock(prompts)
  }, '/results');
  t.after(lecturer.restore);

  const res = await request(lecturer.app).post('/results/5/document-chat').send({
    question: 'Is the sample justified?',
    history: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }]
  });
  assert.equal(res.status, 200);
  assert.match(res.body.answer, /Comment 3/);
  assert.deepEqual(res.body.context, { mode: 'full', passages: null });
  const system = prompts[0][0].content;
  assert.match(system, /Total: 61\/100/, 'the lecturer\'s override mark');
  assert.match(system, /OVERALL FEEDBACK:\nLecturer feedback/);
  assert.match(system, /3\. \[3\.2 Sampling\] \(major\) Justify the sample size\./);
  assert.match(system, /A purposive sample of 14 principals was interviewed\./);
  assert.deepEqual(prompts[0].slice(1).map((m) => m.content), ['Hi', 'Hello', 'Is the sample justified?']);

  assert.equal((await request(lecturer.app).post('/results/6/document-chat').send({ question: 'x' })).status, 404);
  assert.equal((await request(lecturer.app).post('/results/5/document-chat').send({ question: '   ' })).status, 400);
  assert.equal((await request(lecturer.app).post('/results/5/document-chat').send({ question: 'x'.repeat(2001) })).status, 400);
});

test('results: students cannot use the document chat', async (t) => {
  const student = mount('results.js', {
    '../database/connection': { query: async () => ({ rows: [] }) },
    '../middleware/auth': authAs({ id: 9, role: 'student' }),
    '../services/feedbackVideoService': {},
    '../services/aiService': aiMock([])
  }, '/results');
  t.after(student.restore);
  assert.equal((await request(student.app).post('/results/5/document-chat').send({ question: 'Rewrite my chapter' })).status, 403);
});

test('revisions: questions about a revision include its changes and the feedback check', async (t) => {
  const prompts = [];
  const query = async (sql, params) => {
    const q = sql.replace(/\s+/g, ' ');
    if (q.includes('FROM revision_series rs JOIN rubrics r')) {
      return params[0] === 3 && params[1] === 7 ? [{ id: 3, rubric_name: 'Masters rubric', total_points: 100 }] : [];
    }
    if (q.includes('FROM revision_submissions rv')) {
      const revisions = {
        1: { revision_number: 1, comparison_json: null, filename: 'v1.docx', extracted_text: 'Old text.', scores: '[]', feedback: 'First.', total_score: 50, corrections: '[]', review_comments: null },
        2: {
          revision_number: 2,
          comparison_json: JSON.stringify({
            narrative_summary: 'Sampling now justified.',
            previous_feedback: [{ id: 3, location: '3.2 Sampling', comment: 'Justify the sample size.', status: 'partly_addressed', note: 'Change 1.' }],
            changes: { mode: 'diff', stats: { added: 1, removed: 0 }, blocks: [{ before_context: ['3.2 Sampling'], removed: [], added: ['Fourteen principals gave saturation.'], after_context: [] }] }
          }),
          filename: 'v2.docx', extracted_text: 'New text. Fourteen principals gave saturation.', scores: '[]', feedback: 'Better.', total_score: 64, corrections: '[]', review_comments: null
        }
      };
      const wanted = params.length > 1 ? params[1] : 2;
      return revisions[wanted] ? [revisions[wanted]] : [];
    }
    return [];
  };
  const app = mount('revisions.js', {
    '../database/connection': { query, rowsOf: (r) => (Array.isArray(r) ? r : r?.rows || []), firstRow: (r) => (Array.isArray(r) ? r[0] : r?.rows?.[0]) || null },
    '../middleware/auth': authAs({ id: 7, role: 'lecturer' }),
    '../services/aiService': aiMock(prompts)
  }, '/revisions');
  t.after(app.restore);

  const latest = await request(app.app).post('/revisions/3/chat').send({ question: 'Did they fix comment 3?' });
  assert.equal(latest.status, 200);
  assert.equal(latest.body.revision_number, 2);
  const system = prompts[0][0].content;
  assert.match(system, /This is revision 2/);
  assert.match(system, /Justify the sample size\. → partly addressed \(Change 1\.\)/);
  assert.match(system, /\+ Fourteen principals gave saturation\./);
  assert.match(system, /Total: 64\/100/);

  const first = await request(app.app).post('/revisions/3/chat').send({ question: 'Summarise it', revision_number: 1 });
  assert.equal(first.body.revision_number, 1);
  assert.match(prompts[1][0].content, /It is the first revision\./);

  assert.equal((await request(app.app).post('/revisions/4/chat').send({ question: 'x' })).status, 404);
  assert.equal((await request(app.app).post('/revisions/3/chat').send({ question: 'x', revision_number: 9 })).status, 404);
});
