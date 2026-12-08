'use strict';

/**
 * Revision comparison: sentence-level changes, and each piece of earlier feedback checked.
 *
 * Run:  node --test server/routes/revisions.comparison.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

const load = (reply, prompts) => loadWithMocks(path.join(__dirname, 'revisions.js'), {
  '../services/aiService': {
    createCompletionWithRetry: async ({ messages }) => {
      prompts.push(messages[0].content);
      return { content: JSON.stringify(reply) };
    }
  }
});

const PREV = 'Chapter 1 Introduction\nMany teachers leave rural schools within two years. Prior work focused on cities.';
const CURR = 'Chapter 1 Introduction\nMany teachers leave rural schools within two years (Dlamini, 2022). Prior work focused on cities.';

test('earlier review comments are checked against the sentence changes', async (t) => {
  const prompts = [];
  const { module: revisions, restore } = load({
    improved_criteria: [{ criterion: 'Evidence', detail: 'Added a citation.' }],
    previous_feedback: [
      { id: 1, status: 'addressed', note: 'Change 1 adds (Dlamini, 2022).' },
      { id: 2, status: 'bogus', note: 'ignored' }
    ],
    narrative_summary: 'Better.'
  }, prompts);
  t.after(restore);

  const items = revisions.previousFeedbackItems([
    { id: 1, section: 'Chapter 1 Introduction', page: 3, quote: 'within two years', comment: 'Cite a source for this figure.' },
    { id: 2, section: null, quote: null, comment: 'Define retention.' }
  ], []);
  assert.deepEqual(items[0], { id: 1, location: 'Chapter 1 Introduction, p. 3', comment: 'Cite a source for this figure.', quote: 'within two years' });

  const comparison = await revisions.generateRevisionComparison(PREV, CURR, [], [], { criteria: [{ name: 'Evidence' }] }, items);

  assert.match(prompts[0], /1\. \[Chapter 1 Introduction, p\. 3\] Cite a source for this figure\. \(on: "within two years"\)/);
  assert.match(prompts[0], /- Many teachers leave rural schools within two years\.\n\+ Many teachers leave rural schools within two years \(Dlamini, 2022\)\./);
  assert.match(prompts[0], /"previous_feedback"/);

  assert.deepEqual(comparison.previous_feedback.map((item) => [item.id, item.status, item.note]), [
    [1, 'addressed', 'Change 1 adds (Dlamini, 2022).'],
    [2, null, null]
  ]);
  assert.equal(comparison.changes.mode, 'diff');
  assert.deepEqual(comparison.changes.stats, { added: 1, removed: 1, unchanged: 2, change_density: 50 });
  assert.deepEqual(comparison.regressed_criteria, []);
});

test('without detailed comments, the previous criterion feedback is checked', async (t) => {
  const prompts = [];
  const { module: revisions, restore } = load({ narrative_summary: 'Same.' }, prompts);
  t.after(restore);
  const items = revisions.previousFeedbackItems(null, [
    { criterion_name: 'Evidence', feedback: 'Cite sources.' },
    { criterion_name: 'Structure', feedback: '' }
  ]);
  assert.deepEqual(items, [{ id: 1, location: 'Evidence', comment: 'Cite sources.', quote: null }]);

  const comparison = await revisions.generateRevisionComparison(PREV, PREV, [], [], { criteria: [] }, items);
  assert.match(prompts[0], /identical/);
  assert.equal(comparison.changes.mode, 'identical');
  assert.equal(comparison.previous_feedback[0].status, null);
});

test('a cut-off or empty AI reply is retried with more room, and a failure keeps the changes', async (t) => {
  const calls = [];
  const replies = ['', JSON.stringify({ narrative_summary: 'Second try worked.' })];
  const { module: revisions, restore } = loadWithMocks(path.join(__dirname, 'revisions.js'), {
    '../services/aiService': {
      createCompletionWithRetry: async (params) => {
        calls.push(params);
        return { content: replies.shift() ?? '', choices: [{ finish_reason: 'length' }] };
      }
    }
  });
  t.after(restore);

  const ok = await revisions.generateRevisionComparison(PREV, CURR, [], [], { criteria: [] }, []);
  assert.equal(ok.narrative_summary, 'Second try worked.');
  assert.deepEqual(calls.map((c) => c.maxTokens), [12000, 24000]);
  if (calls[0].provider === 'openai') assert.deepEqual(calls[0].response_format, { type: 'json_object' });
  assert.equal(ok.analysis_failed, undefined);

  calls.length = 0;
  const failed = await revisions.generateRevisionComparison(PREV, CURR, [], [], { criteria: [] }, []);
  assert.equal(calls.length, 2);
  assert.equal(failed.analysis_failed, true);
  assert.equal(failed.changes.mode, 'diff', 'the sentence changes are still saved');
});

test('re-running the comparison for a revision stores the new result', async (t) => {
  const express = require('express');
  const request = require('supertest');
  const updates = [];
  const revisionRows = {
    1: { id: 41, revision_number: 1, check_type: 'full', extracted_text: PREV, scores: '[]', review_comments: JSON.stringify([{ id: 1, comment: 'Cite a source.', quote: 'within two years' }]) },
    2: { id: 42, revision_number: 2, check_type: 'full', extracted_text: CURR, scores: '[]', review_comments: null },
    // The first draft of a chapter: nothing earlier in that chapter to compare with.
    3: { id: 43, revision_number: 3, check_type: 'full', track_id: 5, extracted_text: CURR, scores: '[]', review_comments: null }
  };
  const query = async (sql, params) => {
    if (sql.includes('FROM revision_series rs JOIN rubrics r')) return params[0] === 3 && params[1] === 7 ? [{ id: 3, criteria: '[]' }] : [];
    if (sql.includes('FROM revision_submissions rv')) {
      if (sql.includes('rv.revision_number < ?')) {
        const inTrack = (r) => (sql.includes('rv.track_id IS NULL') ? r.track_id == null : r.track_id === params[2]);
        const earlier = Object.values(revisionRows).filter((r) => r.revision_number < params[1] && inTrack(r)).sort((a, b) => b.revision_number - a.revision_number);
        return earlier.slice(0, 1);
      }
      return revisionRows[params[1]] ? [revisionRows[params[1]]] : [];
    }
    if (sql.startsWith('UPDATE revision_submissions SET comparison_json')) { updates.push(params); return []; }
    return [];
  };
  const prompts = [];
  const { module: router, restore } = loadWithMocks(path.join(__dirname, 'revisions.js'), {
    '../database/connection': { query, rowsOf: (r) => r, firstRow: (r) => (Array.isArray(r) ? r[0] : null) || null },
    '../middleware/auth': {
      requireAuth: (req, _res, next) => { req.user = { id: 7, role: 'lecturer' }; next(); },
      requireRoles: () => (_req, _res, next) => next(),
      normalizeRole: (role) => role
    },
    '../services/aiService': {
      createCompletionWithRetry: async ({ messages }) => {
        prompts.push(messages[0].content);
        return { content: JSON.stringify({ narrative_summary: 'Citation added.', previous_feedback: [{ id: 1, status: 'addressed', note: 'Change 1.' }] }) };
      }
    }
  });
  t.after(restore);
  const app = express();
  app.use(express.json());
  app.use('/revisions', router);

  const res = await request(app).post('/revisions/3/revisions/2/compare');
  assert.equal(res.status, 200);
  assert.equal(res.body.comparison.narrative_summary, 'Citation added.');
  assert.equal(res.body.comparison.previous_feedback[0].status, 'addressed');
  assert.match(prompts[0], /1\. Cite a source\. \(on: "within two years"\)/);
  assert.equal(updates.length, 1);
  assert.equal(updates[0][1], 42);
  assert.equal(JSON.parse(updates[0][0]).narrative_summary, 'Citation added.');

  assert.equal((await request(app).post('/revisions/3/revisions/1/compare')).status, 404, 'the first draft has nothing earlier');
  assert.equal((await request(app).post('/revisions/3/revisions/3/compare')).status, 404, 'only drafts in the same chapter are compared');
  assert.equal((await request(app).post('/revisions/3/revisions/5/compare')).status, 404);
  assert.equal((await request(app).post('/revisions/9/revisions/2/compare')).status, 404);
});
