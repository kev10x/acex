'use strict';

/**
 * Add-on marketplace routes, and requireAddon in front of a section.
 *
 * Run:  node --test server/routes/marketplace.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

const USERS = {
  1: { id: 1, role: 'management', organisation_id: 5 },
  2: { id: 2, role: 'lecturer', organisation_id: 5 },
  3: { id: 3, role: 'management', organisation_id: null, is_super_admin: true }
};

function setupRoutes() {
  const calls = [];
  const addonStub = {
    CORE_FEATURES: [{ id: 'marking', name: 'Marking' }],
    recordLegacyOrganisation: async (org) => { calls.push(['legacy', org]); },
    describeOrganisation: async (org) => ({ core: [], addons: [{ id: 'revision_tracker', status: 'active', checked_at: new Date().toISOString() }], org }),
    checkOrganisation: async (org) => { calls.push(['check', org]); },
    ADDONS: [{ id: 'editing_check', name: 'Editing check' }, { id: 'monitored_assessments', name: 'Monitored assessments' }],
    organisationPeople: async (org) => ({ departments: [{ id: 1, name: 'Law' }], lecturers: [{ id: 20, name: 'Ada', department_id: 1 }], org }),
    setAddonAccess: async ({ organisationId, addonId, access }) => {
      if (addonId === 'document_chat') throw Object.assign(new Error('Add this add-on first.'), { status: 409 });
      calls.push(['access', organisationId, addonId, access]);
      return access;
    },
    pendingAddonIds: async (org, addonId) => (addonId === 'monitored_assessments' ? ['assessment_generator', 'monitored_assessments'] : [addonId]),
    configureAddon: async ({ organisationId, addonId, setup }) => {
      if (addonId === 'document_chat') throw Object.assign(new Error('This add-on has no settings'), { status: 404 });
      calls.push(['configure', organisationId, addonId, setup]);
      return 'House style: American spelling.';
    },
    installAddon: async ({ organisationId, addonId, userId, setup }) => {
      if (addonId === 'nonsense') throw Object.assign(new Error('Unknown add-on'), { status: 404 });
      calls.push(['install', organisationId, addonId, userId]);
      if (setup) calls.push(['install_setup', setup]);
      return [addonId];
    },
    removeAddon: async ({ organisationId, addonId }) => { calls.push(['remove', organisationId, addonId]); return [addonId]; }
  };
  const { module: router, restore } = loadWithMocks(path.join(__dirname, 'marketplace.js'), {
    '../database/connection': {
      query: async (sql, params) => {
        if (sql.startsWith('SELECT id FROM organisations WHERE id')) return { rows: [5, 9].includes(params[0]) ? [{ id: params[0] }] : [] };
        if (sql.startsWith('SELECT id, name FROM organisations')) return { rows: [{ id: 5, name: 'Org A' }, { id: 9, name: 'Org B' }] };
        return { rows: [] };
      }
    },
    '../middleware/auth': {
      requireAuth: (req, _res, next) => { req.user = USERS[Number(req.get('x-user'))]; next(); },
      requireRoles: (roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Forbidden' }))
    },
    '../services/addonService': addonStub,
    '../services/aiUsageService': {
      summarise: async (org, days) => {
        calls.push(['usage', org, days]);
        return { days: 30, totals: { calls: 2 }, by_feature: [{ feature: 'editing_check', calls: 2 }, { feature: 'marketplace_setup', calls: 1 }, { feature: 'zzz', calls: 1 }], by_user: [], daily: [] };
      }
    },
    '../services/addonSetupService': {
      LEVEL_LABELS: { none: 'Not monitored' },
      hasSetup: (id) => id !== 'assessment_generator',
      suggestSetup: async (args) => { calls.push(['suggest', args]); return { questions: [], answers: {}, reasons: {}, ai: args.useAi }; }
    },
    '../services/auditEventService': { recordAuditEvent: async () => {}, getRequestMetadata: () => ({}) }
  });
  const app = express();
  app.use(express.json());
  app.use('/marketplace', router);
  return { app, calls, restore };
}

test('management manage their own organisation; the super admin chooses one; lecturers cannot', async (t) => {
  const { app, calls, restore } = setupRoutes();
  t.after(restore);
  const as = (user, method, url) => request(app)[method](url).set('x-user', String(user));

  const mine = await as(1, 'get', '/marketplace');
  assert.equal(mine.status, 200);
  assert.equal(mine.body.organisation_id, 5);
  assert.equal(mine.body.organisations, undefined);
  assert.deepEqual(calls[0], ['legacy', 5], 'existing organisations are recorded on first visit');

  assert.equal((await as(1, 'get', '/marketplace?organisation_id=9')).status, 404, 'not another organisation');
  assert.equal((await as(2, 'get', '/marketplace')).status, 403, 'lecturers cannot manage add-ons');

  const added = await as(1, 'post', '/marketplace/editing_check/install').send({});
  assert.equal(added.status, 202);
  assert.deepEqual(added.body.installing, ['editing_check']);
  assert.deepEqual(calls.find((c) => c[0] === 'install'), ['install', 5, 'editing_check', 1]);
  assert.equal((await as(1, 'post', '/marketplace/nonsense/install').send({})).status, 404);

  const removed = await as(1, 'post', '/marketplace/editing_check/remove').send({});
  assert.deepEqual(removed.body.removed, ['editing_check']);

  const superView = await as(3, 'get', '/marketplace');
  assert.equal(superView.body.organisation_id, null, 'the super admin picks an organisation first');
  assert.deepEqual(superView.body.organisations.map((o) => o.id), [5, 9]);
  assert.equal((await as(3, 'post', '/marketplace/editing_check/install').send({})).status, 400);
  assert.equal((await as(3, 'post', '/marketplace/editing_check/install').send({ organisation_id: 9 })).status, 202);
  assert.deepEqual(calls.filter((c) => c[0] === 'install').pop(), ['install', 9, 'editing_check', 3]);

  assert.equal((await as(1, 'post', '/marketplace/check').send({})).status, 200);
  assert.ok(calls.some((c) => c[0] === 'check' && c[1] === 5));
});

test('requireAddon blocks a section when its add-on is not added, and lets public requests through', async (t) => {
  // Org 5 has it; org 9 has not; org 7 has it for other lecturers only.
  const access = { 5: 'allowed', 9: 'missing', 7: 'restricted' };
  const realAddons = require('../services/addonService');
  const { module: auth, restore } = loadWithMocks(path.join(__dirname, '..', 'middleware', 'auth.js'), {
    '../database/connection': { query: async () => ({ rows: [] }) },
    '../services/addonService': {
      ADDONS: [{ id: 'revision_tracker', name: 'Revision tracker' }],
      ADDON_FOR_FEATURE: {},
      addonAccess: async (user) => access[user.organisation_id],
      addonDeniedError: realAddons.addonDeniedError
    }
  });
  t.after(restore);
  const app = express();
  app.use((req, _res, next) => { if (req.get('x-org')) req.user = { id: 1, email: 'lecturer@uni.test', organisation_id: Number(req.get('x-org')) }; next(); });
  app.use('/revisions', auth.requireAddon('revision_tracker'), (_req, res) => res.json({ ok: true }));

  assert.equal((await request(app).get('/revisions').set('x-org', '5')).status, 200);
  const blocked = await request(app).get('/revisions').set('x-org', '9');
  assert.equal(blocked.status, 403);
  assert.deepEqual(blocked.body, { error: '"Revision tracker" is not added for your organisation. Management can add it in the Add-on Marketplace.', addon: 'revision_tracker' });
  assert.equal((await request(app).get('/revisions')).status, 200, 'no user: the route decides');
  const restricted = await request(app).get('/revisions').set('x-org', '7');
  assert.equal(restricted.status, 403);
  assert.match(restricted.body.error, /available only to selected lecturers/);
});

test('suggest and configure: setup answers for an add-on and what it needs', async (t) => {
  const { app, calls, restore } = setupRoutes();
  t.after(restore);
  const as = (user, url, body) => request(app).post(url).set('x-user', String(user)).send(body);

  const adding = await as(1, '/marketplace/monitored_assessments/suggest', { description: 'A university', ai: true });
  assert.equal(adding.status, 200);
  assert.deepEqual(adding.body.addon_ids, ['assessment_generator', 'monitored_assessments']);
  const suggestCall = calls.find((c) => c[0] === 'suggest')[1];
  assert.deepEqual(suggestCall.addonIds, ['monitored_assessments'], 'only add-ons with a setup');
  assert.equal(suggestCall.useAi, true);
  assert.equal(suggestCall.description, 'A university');
  assert.equal((await as(1, '/marketplace/nonsense/suggest', {})).status, 404);
  assert.equal((await as(2, '/marketplace/editing_check/suggest', {})).status, 403);

  const configuring = await as(1, '/marketplace/editing_check/suggest', { mode: 'configure', current: { spelling: 'american' } });
  assert.deepEqual(configuring.body.addon_ids, ['editing_check']);
  assert.deepEqual(calls.filter((c) => c[0] === 'suggest').pop()[1].current, { spelling: 'american' });

  const saved = await as(1, '/marketplace/editing_check/configure', { setup: { answers: { spelling: 'american' } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.summary, 'House style: American spelling.');
  assert.deepEqual(calls.find((c) => c[0] === 'configure'), ['configure', 5, 'editing_check', { answers: { spelling: 'american' } }]);
  assert.equal((await as(1, '/marketplace/document_chat/configure', {})).status, 404);

  await as(1, '/marketplace/editing_check/install', { setup: { answers: { spelling: 'british' } } });
  assert.deepEqual(calls.find((c) => c[0] === 'install_setup'), ['install_setup', { answers: { spelling: 'british' } }]);
});

test('usage, people and who can use an add-on', async (t) => {
  const { app, calls, restore } = setupRoutes();
  t.after(restore);
  const usage = await request(app).get('/marketplace/usage?days=7').set('x-user', '1');
  assert.equal(usage.status, 200);
  assert.deepEqual(calls.find((c) => c[0] === 'usage'), ['usage', 5, '7']);
  assert.deepEqual(usage.body.by_feature.map((f) => f.name), ['Editing check', 'Add-on setup suggestions', 'zzz']);
  assert.equal((await request(app).get('/marketplace/usage').set('x-user', '2')).status, 403, 'management only');
  assert.equal((await request(app).get('/marketplace/usage').set('x-user', '3')).status, 400, 'the super admin picks an organisation');

  const people = await request(app).get('/marketplace/people').set('x-user', '1');
  assert.deepEqual(people.body.lecturers.map((u) => u.name), ['Ada']);

  const saved = await request(app).post('/marketplace/editing_check/access').set('x-user', '1').send({ access: { mode: 'selected', user_ids: [20] } });
  assert.equal(saved.status, 200);
  assert.deepEqual(calls.find((c) => c[0] === 'access'), ['access', 5, 'editing_check', { mode: 'selected', user_ids: [20] }]);
  assert.equal((await request(app).post('/marketplace/document_chat/access').set('x-user', '1').send({})).status, 409);
});
