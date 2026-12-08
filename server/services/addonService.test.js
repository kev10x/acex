'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

// In-memory stand-in for the SQL the add-on service issues.
function setup({ organisations = { 5: { webcam_policy: null } }, heal = {}, courses = [], published = [] } = {}) {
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
    if (q.startsWith('UPDATE organisation_addons SET config_json = ?')) {
      const [config, org, addon] = params;
      Object.assign(rows.get(`${org}:${addon}`), { config_json: config });
      return { rows: [] };
    }
    if (q.startsWith('UPDATE organisation_addons SET access_json = ?')) {
      const [access, org, addon] = params;
      Object.assign(rows.get(`${org}:${addon}`), { access_json: access });
      return { rows: [] };
    }
    if (q.startsWith('SELECT id, name FROM departments WHERE organisation_id = ?')) return { rows: [{ id: 1, name: 'Law' }, { id: 2, name: 'Nursing' }] };
    if (q.startsWith('SELECT id, name, department_id FROM users WHERE organisation_id = ?')) {
      return { rows: [{ id: 20, name: 'Ada', department_id: 1 }, { id: 21, name: 'Ben', department_id: null }] };
    }
    if (q.startsWith('SELECT c.id, c.name, c.code, c.integrity_policy FROM courses')) return { rows: courses };
    if (q.startsWith('SELECT course_id, assessment_json FROM published_assessments')) return { rows: published.map((p) => ({ course_id: p.course_id, assessment_json: JSON.stringify({ title: p.title }) })) };
    if (q.startsWith('UPDATE courses SET integrity_policy = ?')) {
      courses.find((c) => c.id === Number(params[1])).integrity_policy = params[0];
      return { rows: [] };
    }
    if (q.startsWith('SELECT id, integrity_settings FROM published_assessments WHERE course_id')) {
      return { rows: published.filter((p) => p.course_id === Number(params[0])).map((p) => ({ id: p.id, integrity_settings: p.integrity_settings || null })) };
    }
    if (q.startsWith('UPDATE published_assessments SET integrity_settings')) {
      published.find((p) => p.id === Number(params[1])).integrity_settings = params[0];
      return { rows: [] };
    }
    if (q.includes('WHERE 1 = 0')) return { rows: [] };
    if (q.startsWith('SELECT webcam_policy FROM organisations')) return { rows: [organisations[params[0]] || {}] };
    if (q.startsWith('UPDATE organisations SET webcam_policy')) { organisations[params[1]].webcam_policy = params[0]; return { rows: [] }; }
    if (q.startsWith('SELECT mr.id, mr.improvement_plan')) return { rows: [] };
    throw new Error(`Unexpected SQL in test: ${q}`);
  };
  const connection = { '../database/connection': { query } };
  const policy = loadWithMocks(path.join(__dirname, 'courseIntegrityPolicyService.js'), connection);
  const setupService = loadWithMocks(path.join(__dirname, 'addonSetupService.js'), { ...connection, './courseIntegrityPolicyService': policy.module });
  // The healers live in the revisions route (they know which jobs are running).
  const healers = {
    healRevisions: async () => ({ released: 0, retried: 0, keeps_failing: 0, last_error: null, ...(heal.revisions || {}) }),
    healImprovementPlans: async () => ({ released: 0, retried: 0, keeps_failing: 0, last_error: null, ...(heal.plans || {}) })
  };
  const loaded = loadWithMocks(path.join(__dirname, 'addonService.js'), { ...connection, './addonSetupService': setupService.module, '../routes/revisions': healers });
  const restore = () => { loaded.restore(); setupService.restore(); policy.restore(); };
  return { service: loaded.module, rows, organisations, statements, courses, published, restore };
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

test('health checks heal what is safe (interrupted and failed revisions), flag repeated failures and a missing AI key', async (t) => {
  const heal = { revisions: { released: 1, retried: 2 } };
  const { service, rows, restore } = setup({ heal });
  t.after(restore);
  await service.initialiseNewOrganisation(5);
  await service.installAddon({ organisationId: 5, addonId: 'revision_tracker', userId: 7 });
  await service.waitForSetups();
  let health = JSON.parse(rows.get('5:revision_tracker').health_json);
  const healed = health.results.find((r) => r.id === 'heal_revisions');
  assert.deepEqual([healed.ok, healed.fixed], [true, true]);
  assert.equal(healed.message, 'Released 1 revision interrupted by a restart and retried 2 revisions that had failed.');
  assert.equal(statusOf(rows, 5, 'revision_tracker'), 'active');

  heal.revisions = { keeps_failing: 3, last_error: 'AI marking failed: rate limited' };
  await service.checkOrganisation(5);
  health = JSON.parse(rows.get('5:revision_tracker').health_json);
  assert.match(health.results.find((r) => r.id === 'failing_revisions').message, /^3 revisions failed again after an automatic retry \(latest: "AI marking failed: rate limited"\)/);
  assert.equal(statusOf(rows, 5, 'revision_tracker'), 'needs_attention', 'repeated failures are reported to management');
  heal.revisions = {};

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

test('setup answers are stored and applied: course monitoring rules from the plan', async (t) => {
  const courses = [
    { id: 1, name: 'Accounting 101', code: 'ACC101', integrity_policy: null },
    { id: 2, name: 'Research Project', code: 'RP400', integrity_policy: null },
    { id: 3, name: 'Statistics', code: 'STA', integrity_policy: JSON.stringify({ settings: { enabled: true, preset: 'quiz' }, required: false }) }
  ];
  const published = [{ id: 11, course_id: 1, title: 'Final exam' }, { id: 12, course_id: 3, title: 'Quiz 1' }];
  const { service, rows, restore } = setup({ courses, published });
  t.after(restore);
  await service.initialiseNewOrganisation(5);

  await service.installAddon({
    organisationId: 5, addonId: 'monitored_assessments', userId: 7,
    setup: {
      answers: { course_rules: 'suggest', required: 'yes', warn_students: 'no', apply_existing: 'no', bogus: 'x' },
      courses: [{ id: 1, level: 'exam' }, { id: 2, level: 'none' }, { id: 3, level: 'exam' }, { id: 99, level: 'exam' }]
    }
  });
  await service.waitForSetups();

  const rule = JSON.parse(courses[0].integrity_policy);
  assert.equal(rule.settings.preset, 'exam');
  assert.equal(rule.required, true);
  assert.equal(rule.settings.warn_students, false);
  assert.equal(courses[1].integrity_policy, null, '"none" leaves the course alone');
  assert.equal(JSON.parse(courses[2].integrity_policy).settings.preset, 'quiz', 'an existing rule is never overwritten');
  assert.equal(JSON.parse(published[0].integrity_settings).preset, 'exam', 'required: published assessments are monitored too');

  const view = await service.describeOrganisation(5);
  const monitored = view.addons.find((a) => a.id === 'monitored_assessments');
  assert.equal(monitored.course_plan, true);
  assert.deepEqual(monitored.setup_questions.map((q) => q.id), ['course_rules', 'required', 'warn_students', 'apply_existing']);
  assert.deepEqual(monitored.config.answers, { course_rules: 'suggest', required: 'yes', warn_students: 'no', apply_existing: 'no' });
  assert.match(monitored.config.summary, /Monitoring rules set for 1 course; 1 published assessment now monitored/);
  assert.equal(JSON.parse(rows.get('5:monitored_assessments').config_json).courses, undefined, 'the plan is used once');
  assert.equal(view.addons.find((a) => a.id === 'assessment_generator').config, null, 'no setup questions: no config');
  assert.match(view.addons.find((a) => a.id === 'document_chat').ai_use, /one call per question/);
});

test('house style from the editing check setup reaches the prompts; settings can be changed later', async (t) => {
  const { service, restore } = setup();
  t.after(restore);
  await service.initialiseNewOrganisation(5);
  assert.equal(await service.houseStyleFor(5), null, 'not set');

  await service.installAddon({ organisationId: 5, addonId: 'editing_check', userId: 7, setup: { answers: { spelling: 'british', referencing: 'harvard' } } });
  await service.waitForSetups();
  const style = await service.houseStyleFor(5);
  assert.match(style, /British\/South African English spelling/);
  assert.match(style, /referencing style is Harvard/);

  const summary = await service.configureAddon({ organisationId: 5, addonId: 'editing_check', setup: { answers: { spelling: 'any', referencing: 'any' } } });
  assert.match(summary, /either spelling/);
  assert.equal(await service.houseStyleFor(5), null, 'no particular style: the AI follows the document');

  await assert.rejects(service.configureAddon({ organisationId: 5, addonId: 'thesis_comments', setup: {} }), /Add this add-on first/);
  await assert.rejects(service.configureAddon({ organisationId: 5, addonId: 'document_chat', setup: {} }), /no settings/);
  assert.equal(await service.houseStyleFor(null), null);
});

test('an add-on can be limited to chosen departments and lecturers; management and students are never limited', async (t) => {
  const { service, rows, restore } = setup();
  t.after(restore);
  await service.initialiseNewOrganisation(5);
  await service.installAddon({ organisationId: 5, addonId: 'document_chat', userId: 7 });
  await service.waitForSetups();
  const lecturer = (id, department) => ({ id, role: 'lecturer', organisation_id: 5, department_id: department });

  assert.equal(await service.addonAccess(lecturer(30, 2), 'document_chat'), 'allowed', 'everyone by default');
  const access = await service.setAddonAccess({ organisationId: 5, addonId: 'document_chat', access: { mode: 'selected', department_ids: [1, 99], user_ids: ['21', 500] } });
  assert.deepEqual(access, { mode: 'selected', department_ids: [1], user_ids: [21] }, 'ids outside the organisation are dropped');

  assert.equal(await service.addonAccess(lecturer(20, 1), 'document_chat'), 'allowed', 'in a chosen department');
  assert.equal(await service.addonAccess(lecturer(21, null), 'document_chat'), 'allowed', 'a chosen lecturer');
  assert.equal(await service.addonAccess(lecturer(30, 2), 'document_chat'), 'restricted');
  assert.equal(await service.addonAccess({ id: 31, role: 'user', organisation_id: 5 }, 'document_chat'), 'restricted', "'user' is a lecturer");
  assert.equal(await service.addonAccess({ id: 8, role: 'management', organisation_id: 5 }, 'document_chat'), 'allowed');
  assert.equal(await service.addonAccess({ id: 9, role: 'student', organisation_id: 5 }, 'document_chat'), 'allowed');
  assert.equal(await service.addonAccess(lecturer(30, 2), 'editing_check'), 'missing');
  assert.deepEqual(await service.addonsForUser(lecturer(30, 2)), [], 'the menus follow');
  assert.deepEqual(await service.addonsForUser(lecturer(20, 1)), ['document_chat']);
  assert.match(service.addonDeniedError('document_chat', 'restricted').error, /only to selected lecturers/);
  assert.equal((await service.describeOrganisation(5)).addons.find((a) => a.id === 'document_chat').access.mode, 'selected');

  await service.setAddonAccess({ organisationId: 5, addonId: 'document_chat', access: { mode: 'everyone' } });
  assert.equal(rows.get('5:document_chat').access_json, null);
  assert.equal(await service.addonAccess(lecturer(30, 2), 'document_chat'), 'allowed');
  await assert.rejects(service.setAddonAccess({ organisationId: 5, addonId: 'editing_check', access: { mode: 'everyone' } }), /Add this add-on first/);
});
