'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

function load() {
  const inserted = [];
  const events = [];
  const query = async (sql, params) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('INSERT INTO ai_usage_events')) { inserted.push(params); return { rows: [] }; }
    if (q.startsWith('SELECT feature, COUNT(*)')) return { rows: [{ feature: 'document_chat', calls: 3, errors: 1, prompt_tokens: 900, completion_tokens: 300, cost_usd: '0.0125' }, { feature: 'revision_tracker', calls: 2, errors: 0, prompt_tokens: 4000, completion_tokens: 1000, cost_usd: '0.0500' }] };
    if (q.startsWith('SELECT e.user_id, u.name')) return { rows: [{ user_id: 7, name: 'Ada', calls: 4, cost_usd: '0.06' }, { user_id: null, name: null, calls: 1, cost_usd: '0.0025' }] };
    if (q.startsWith('SELECT created_at, cost_usd FROM ai_usage_events')) return { rows: events };
    throw new Error(`Unexpected SQL: ${q}`);
  };
  const loaded = loadWithMocks(path.join(__dirname, 'aiUsageService.js'), { '../database/connection': { query } });
  return { usage: loaded.module, inserted, events, restore: loaded.restore };
}

test('each AI call is recorded with the request\'s user, organisation and feature', async (t) => {
  const { usage, inserted, restore } = load();
  const savedUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'mysql://test';
  t.after(() => { restore(); if (savedUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = savedUrl; });

  const req = { originalUrl: '/tools/api/revisions/3/upload', user: null };
  await new Promise((resolve) => usage.middleware(req, {}, resolve));
  // The middleware's context follows async work started in the request, also after auth sets req.user.
  await new Promise((resolve) => usage.middleware(req, {}, async () => {
    req.user = { id: 7, organisation_id: 5 };
    await new Promise((r) => setTimeout(r, 1));
    await usage.recordUsage({ provider: 'openai', model: 'gpt-x', usage: { prompt_tokens: 1000, completion_tokens: 200 } });
    await usage.withFeature('editing_check', () => usage.recordUsage({ provider: 'openai', model: 'gpt-x', usage: null, ok: false }));
    resolve();
  }));
  assert.equal(inserted.length, 2);
  const [org, user, feature, provider, model, prompt, completion, cost, status] = inserted[0];
  assert.deepEqual([org, user, feature, provider, model, prompt, completion, status], [5, 7, 'revision_tracker', 'openai', 'gpt-x', 1000, 200, 'ok']);
  assert.ok(cost > 0, 'estimated cost');
  assert.deepEqual([inserted[1][2], inserted[1][8]], ['editing_check', 'error']);

  // Background work with no request: as a given user.
  await usage.asUser({ id: 9, organisation_id: 6 }, 'improvement_table', () => usage.recordUsage({ provider: 'anthropic', usage: { prompt_tokens: 10, completion_tokens: 5 } }));
  assert.deepEqual(inserted[2].slice(0, 3), [6, 9, 'improvement_table']);

  assert.equal(usage.featureForPath('/api/results/12/document-chat'), 'document_chat');
  assert.equal(usage.featureForPath('/api/mark/single'), 'marking');
  assert.equal(usage.featureForPath('/api/system/health'), 'other');
});

test('the summary totals usage by add-on, person and day', async (t) => {
  const { usage, events, restore } = load();
  t.after(restore);
  const today = new Date();
  events.push({ created_at: today, cost_usd: '0.01' }, { created_at: today, cost_usd: '0.02' }, { created_at: new Date(Date.now() - 40 * 864e5), cost_usd: '1' });
  const summary = await usage.summarise(5, 7);
  assert.equal(summary.days, 7);
  assert.deepEqual(summary.by_feature.map((f) => [f.feature, f.calls, f.tokens]), [['revision_tracker', 2, 5000], ['document_chat', 3, 1200]], 'most expensive first');
  assert.deepEqual(summary.totals, { calls: 5, errors: 1, tokens: 6200, cost_usd: 0.0625 });
  assert.deepEqual(summary.by_user.map((u) => u.name), ['Ada', 'Background tasks']);
  assert.equal(summary.daily.length, 7);
  assert.deepEqual(summary.daily[6], { date: today.toISOString().slice(0, 10), calls: 2, cost_usd: 0.03 });
});
