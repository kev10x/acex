'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

// In-memory stand-in for the SQL the add-on service issues.
function setup({ organisations = { 5: { webcam_policy: null } }, stuckRevisions = [] } = {}) {
  const rows = new Map(); // `${org}:${addon}` -> row
  const statements = [];
  const query = async (sql, params = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    statements.push(q);
    if (q.startsWith('SELECT addon_id, status')) {
      return { rows: [...rows.values()].filter((r) => r.organisation_id === Number(params[0])) };
    }
    if (q.startsWith('INSERT INTO organisation_addons')) {
      const [org, addon, status, userId] = params;
      const key = `${org}:${addon}`;
      const existing = rows.get(key);
      rows.set(key, { ...(existing || { installed_at: new Date() }), organisation_id: Number(org), addon_id: addon, status, installed_by: userId ?? existing?.installed_by ?? null });
      return { rows: [] };
    }
    if (q.startsWith('UPDATE organisation_addons SET health_json = ?, checked_at')) {
      const [health, checkedAt, org, addon] = params;
      Object.assign(rows.get(`${org}:${addon}`), { health_json: health, checked_at: checkedAt });
      return { rows: [] };
    }
    if (q.startsWith('UPDATE organisation_addons SET health_json = ? WHERE')) return { rows: [] };
    if (q.includes('WHERE 1 = 0')) return { rows: [] };
    if (q.startsWith('SELECT webcam_policy FROM organisations')) return { rows: [organisations[params[0]] || {}] };
    if (q.startsWith('UPDATE organisations SET webcam_policy')) { organisations[params[1]].webcam_policy = params[0]; return { rows: [] }; }
    if (q.startsWith('SELECT rv.id FROM revision_submissions')) return { rows: stuckRevisions };
    if (q.startsWith("UPDATE revision_submissions SET status = 'failed'")) return { rows: [] };
    if (q.startsWith('SELECT mr.id, mr.improvement_plan')) return { rows: [] };
    throw new Error(`Unexpected SQL in test: ${q}`);
  };
  const { module: service, restore } = loadWithMocks(path.join(__dirname, 'addonService.js'), {
    '../database/connection': { query }
  });
  return { service, rows, organisations, statements, restore };
}

const statusOf = (rows, org, addon) => rows.get(`${org}:${addon}`)?.status;

test.beforeEach(() => { process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test-key'; });

test('organisations from before the marketplace keep everything; new ones start with the basic setup', async (t) => {
  const { service, restore } = setup();
  t.after(restore);
  assert.equal(await service.activeAddonIds(5), null, 'no rows yet: everything available, as before');
  assert.equal(await service.isAddonActive(5, 'revision_tracker'), true);
  assert.equal(await service.activeAddonIds(null), null, 'users without an organisation are unaffected');

  await service.initialiseNewOrganisation(9);
  assert.deepEqual(await service.activeAddonIds(9), []);
  assert.equal(await service.isAddonActive(9, 'revision_tracker'), false);

  assert.equal(await service.recordLegacyOrganisation(5), true);
  service.invalidate(5);
  assert.deepEqual((await service.activeAddonIds(5)).sort(), service.ADDONS.map((a) => a.id).sort(), 'recorded with everything it had');
  assert.equal(await service.recordLegacyOrganisation(5), false, 'only once');
});

test('adding an add-on also adds what it needs, sets it up in the background and checks its health', async (t) => {
  const { service, rows, restore } = setup();
  t.after(restore);
  await service.initialiseNewOrganisation(5);

  const installing = await service.installAddon({ organisationId: 5, addonId: 'webcam_monitoring', userId: 7 });
  assert.deepEqual(installing, ['assessment_generator', 'monitored_assessments', 'webcam_monitoring'], 'requirements first');
  assert.equal(statusOf(rows, 5, 'webcam_monitoring'), 'installing');
  await service.waitForSetups();

  assert.equal(statusOf(rows, 5, 'assessment_generator'), 'active');
  assert.equal(statusOf(rows, 5, 'monitored_assessments'), 'active');
  assert.equal(statusOf(rows, 5, 'webcam_monitoring'), 'needs_attention', 'POPIA terms not yet accepted');
  assert.equal(rows.get('5:webcam_monitoring').installed_by, 7);
  const view = await service.describeOrganisation(5);
  const webcam = view.addons.find((a) => a.id === 'webcam_monitoring');
  assert.match(webcam.health.results.find((r) => r.id === 'popia').message, /accept the POPIA terms/);
  assert.equal(await service.isAddonActive(5, 'webcam_monitoring'), true, 'usable while it needs attention');
  assert.deepEqual(view.addons.find((a) => a.id === 'monitored_assessments').required_by, ['webcam_monitoring']);

  await assert.rejects(service.installAddon({ organisationId: 5, addonId: 'nonsense' }), /Unknown add-on/);
});

test('removing an add-on removes what depends on it and runs its teardown', async (t) => {
  const { service, rows, organisations, restore } = setup({ organisations: { 5: { webcam_policy: JSON.stringify({ allowed: true, allow_video: true, retention_days: 30 }) } } });
  t.after(restore);
  await service.initialiseNewOrganisation(5);
  await service.installAddon({ organisationId: 5, addonId: 'webcam_monitoring', userId: 7 });
  await service.waitForSetups();
  assert.equal(statusOf(rows, 5, 'webcam_monitoring'), 'active', 'POPIA terms accepted');

  const removed = await service.removeAddon({ organisationId: 5, addonId: 'monitored_assessments' });
  assert.deepEqual(removed, ['webcam_monitoring', 'monitored_assessments'], 'dependents first');
  assert.equal(statusOf(rows, 5, 'webcam_monitoring'), 'removed');
  assert.equal(statusOf(rows, 5, 'assessment_generator'), 'active', 'requirements stay');
  assert.deepEqual(JSON.parse(organisations[5].webcam_policy), { allowed: false, allow_video: false, retention_days: 30 }, 'webcam capture switched off');
  assert.equal(await service.isAddonActive(5, 'monitored_assessments'), false);
});

test('health checks fix what is safe (stuck revisions) and flag a missing AI key', async (t) => {
  const { service, rows, statements, restore } = setup({ stuckRevisions: [{ id: 41 }, { id: 42 }] });
  t.after(restore);
  await service.initialiseNewOrganisation(5);
  await service.installAddon({ organisationId: 5, addonId: 'revision_tracker', userId: 7 });
  await service.waitForSetups();
  const health = JSON.parse(rows.get('5:revision_tracker').health_json);
  const stuck = health.results.find((r) => r.id === 'stuck_revisions');
  assert.deepEqual([stuck.ok, stuck.fixed], [true, true]);
  assert.match(stuck.message, /Released 2 revisions/);
  assert.equal(statements.filter((s) => s.startsWith("UPDATE revision_submissions SET status = 'failed'")).length, 2);

  const savedKey = process.env.OPENAI_API_KEY;
  const savedProvider = process.env.AI_PROVIDER;
  delete process.env.OPENAI_API_KEY;
  delete process.env.AI_PROVIDER;
  try {
    await service.checkOrganisation(5);
  } finally {
    process.env.OPENAI_API_KEY = savedKey;
    if (savedProvider !== undefined) process.env.AI_PROVIDER = savedProvider;
  }
  assert.equal(statusOf(rows, 5, 'revision_tracker'), 'needs_attention');
  assert.match(JSON.parse(rows.get('5:revision_tracker').health_json).results[0].message, /No OPENAI_API_KEY/);
});

test('requirement and dependent ordering', (t) => {
  const { service, restore } = setup();
  t.after(restore);
  assert.deepEqual(service.withRequirements('editing_check', []), ['revision_tracker', 'editing_check']);
  assert.deepEqual(service.withRequirements('editing_check', ['revision_tracker']), ['editing_check']);
  assert.deepEqual(service.withDependents('revision_tracker', ['revision_tracker', 'editing_check', 'improvement_table']), ['editing_check', 'improvement_table', 'revision_tracker']);
});
