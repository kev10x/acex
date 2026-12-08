/**
 * Add-on marketplace (organisation level).
 *
 * Every organisation has the basic setup (marking, rubrics, results, ...). Add-ons are extra
 * features an organisation's management adds or removes; adding one switches it on and runs its
 * setup in the background, removing one switches it off. Each add-on declares what it needs
 * (other add-ons, keys, actions only a person can take) and health checks; checks run after setup,
 * on request and every few hours, fixing what is safe to fix and reporting the rest.
 *
 * Organisations that existed before the marketplace have no rows yet: everything stays on for
 * them (as before) until management first opens the marketplace, when their current state is
 * recorded. New organisations start with the basic setup only.
 */

const { query } = require('../database/connection');
const setup = require('./addonSetupService');

const rowsOf = (result) => (Array.isArray(result) ? result : (result?.rows || []));
const CORE_MARKER = '__core';
const CACHE_MS = 30 * 1000;
const HEALTH_INTERVAL_MS = 6 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Health check helpers
// ---------------------------------------------------------------------------

const aiProvider = () => process.env.AI_PROVIDER || 'openai';
const AI_KEYS = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' };

const checkAiKey = () => {
  const provider = aiProvider();
  const key = AI_KEYS[provider];
  if (!key) return { id: 'ai_key', ok: true, message: `AI provider: ${provider}` };
  return process.env[key]
    ? { id: 'ai_key', ok: true, message: `AI provider ${provider} is configured` }
    : { id: 'ai_key', ok: false, message: `No ${key} is set on the server, so AI features will fail. Ask your administrator to add it.` };
};

const checkEnv = (name, label) => () => (process.env[name]
  ? { id: `env_${name.toLowerCase()}`, ok: true, message: `${label} is configured` }
  : { id: `env_${name.toLowerCase()}`, ok: false, message: `${label} is not configured on the server (${name}).` });

// Self-healing for retired models: the models the server is set to use must still be offered by
// the provider (checked at most every few hours; a provider that cannot be reached is not a fault).
const MODEL_CHECK_MS = 6 * 60 * 60 * 1000;
let modelCheck = null;
const listProviderModels = async (provider) => {
  const aiService = require('./aiService');
  const client = provider === 'openai' ? aiService.openai : provider === 'anthropic' ? aiService.anthropic : null;
  if (!client?.models?.list) return null;
  const ids = new Set();
  for await (const model of client.models.list(provider === 'anthropic' ? { limit: 1000 } : undefined)) ids.add(model.id);
  return ids;
};
const checkModels = async () => {
  const provider = aiProvider();
  if (process.env.NODE_ENV === 'test' || !AI_KEYS[provider] || !process.env[AI_KEYS[provider]]) {
    return { id: 'ai_models', ok: true, message: 'Model availability not checked' };
  }
  if (!modelCheck || modelCheck.provider !== provider || Date.now() - modelCheck.at > MODEL_CHECK_MS) {
    const aiConfig = require('../config/ai-config');
    const configured = ['large', 'small', 'fast'].map((tier) => ({ tier, model: aiConfig.getTierModel(provider, tier) }));
    let result;
    try {
      const offered = await listProviderModels(provider);
      const missing = offered ? configured.filter(({ model }) => !offered.has(model)) : [];
      result = missing.length
        ? { id: 'ai_models', ok: false, message: `The provider no longer offers ${missing.map((m) => m.model).join(', ')}. Ask your administrator to set ${missing.map((m) => `${provider.toUpperCase()}_MODEL_${m.tier.toUpperCase()}`).join(', ')} to a current model and restart the server.` }
        : { id: 'ai_models', ok: true, message: 'The configured AI models are available' };
    } catch (error) {
      result = { id: 'ai_models', ok: true, message: 'Model availability could not be checked just now' };
    }
    modelCheck = { provider, at: Date.now(), result };
  }
  return modelCheck.result;
};
const AI_CHECKS = [checkAiKey, checkModels];

// The database has what the add-on stores (added by the startup migrations).
const checkColumns = (table, columns) => async () => {
  try {
    await query(`SELECT ${columns.join(', ')} FROM ${table} WHERE 1 = 0`, []);
    return { id: `schema_${table}`, ok: true, message: 'Database is ready' };
  } catch (error) {
    return { id: `schema_${table}`, ok: false, message: 'The database is missing columns this add-on needs. Restarting the server applies the update.' };
  }
};


/**
 * A self-healing check: runs a healer from the revisions route (it knows which jobs are running),
 * which releases interrupted work and retries failures once; what still fails needs attention.
 */
const healCheck = (id, healer, noun) => async ({ organisationId }) => {
  const revisions = require('../routes/revisions');
  const { released = 0, retried = 0, keeps_failing: failing = 0, last_error: lastError = null } = await revisions[healer](organisationId);
  const count = (n) => `${n} ${n === 1 ? noun.one : noun.many}`;
  if (failing) {
    return {
      id: `failing_${id}`,
      ok: false,
      message: `${count(failing)} failed again after an automatic retry${lastError ? ` (latest: "${String(lastError).slice(0, 160)}")` : ''}. Lecturers can retry them in the revision tracker; if this continues, check the AI settings.`
    };
  }
  if (released || retried) {
    const parts = [];
    if (released) parts.push(`released ${count(released)} interrupted by a restart`);
    if (retried) parts.push(`retried ${count(retried)} that had failed`);
    return { id: `heal_${id}`, ok: true, fixed: true, message: `${parts.join(' and ').replace(/^./, (c) => c.toUpperCase())}.` };
  }
  return { id: `heal_${id}`, ok: true, message: `No failed ${noun.many}` };
};

// ---------------------------------------------------------------------------
// The catalogue
// ---------------------------------------------------------------------------

const CORE_FEATURES = [
  { id: 'marking', name: 'AI and manual marking', description: 'Upload scripts, mark against rubrics with AI or by hand.' },
  { id: 'rubrics', name: 'Rubrics and AI rubric generator', description: 'Create and manage the rubrics and memorandums you mark against.' },
  { id: 'results', name: 'Results', description: 'Review, moderate and export marked work.' },
  { id: 'batches', name: 'Batches and MCQ forms', description: 'Group uploads and process multiple-choice answer sheets.' },
  { id: 'courses', name: 'Courses, cohorts and learning modules', description: 'Enrol students, organise content and keep a gradebook.' }
];

const ADDONS = [
  {
    id: 'assessment_generator',
    aiUse: 'AI: one call per generated assessment, plus marking of each submission.',
    name: 'Assessment Generator',
    category: 'Assessment',
    description: 'Generate and publish student assessments and practicals, with shareable links and automatic marking.',
    requires: [],
    legacyFeature: 'assessment_creation',
    checks: [...AI_CHECKS]
  },
  {
    id: 'monitored_assessments',
    aiUse: 'No AI use.',
    name: 'Monitored assessments',
    category: 'Integrity',
    description: 'Exam integrity for online assessments: full screen, tab switching, copy and paste, screenshots, warnings to students and integrity reports.',
    requires: ['assessment_generator'],
    checks: [checkColumns('assessment_attempts', ['id', 'status'])]
  },
  {
    id: 'webcam_monitoring',
    aiUse: 'No AI use.',
    name: 'Webcam monitoring',
    category: 'Integrity',
    description: 'Webcam snapshots or video during monitored assessments, with POPIA safeguards and automatic deletion.',
    requires: ['monitored_assessments'],
    setupNote: 'Management must accept the POPIA terms (Exam Integrity → Webcam monitoring) before webcam monitoring can be used.',
    checks: [
      checkColumns('organisations', ['webcam_policy']),
      async ({ organisationId }) => {
        const row = rowsOf(await query('SELECT webcam_policy FROM organisations WHERE id = ?', [organisationId]))[0];
        let policy = null;
        try { policy = typeof row?.webcam_policy === 'string' ? JSON.parse(row.webcam_policy) : row?.webcam_policy; } catch (e) { policy = null; }
        return policy?.allowed
          ? { id: 'popia', ok: true, message: 'POPIA terms accepted' }
          : { id: 'popia', ok: false, action: true, message: 'Waiting for management to accept the POPIA terms in Exam Integrity → Webcam monitoring.' };
      }
    ],
    // Removing it switches webcam capture off for the organisation's assessments.
    teardown: async ({ organisationId }) => {
      const row = rowsOf(await query('SELECT webcam_policy FROM organisations WHERE id = ?', [organisationId]))[0];
      let policy = {};
      try { policy = (typeof row?.webcam_policy === 'string' ? JSON.parse(row.webcam_policy) : row?.webcam_policy) || {}; } catch (e) { policy = {}; }
      if (policy.allowed) {
        await query('UPDATE organisations SET webcam_policy = ? WHERE id = ?', [JSON.stringify({ ...policy, allowed: false, allow_video: false }), organisationId]);
      }
    }
  },
  {
    id: 'revision_tracker',
    aiUse: 'AI: marking plus a comparison for each revision (about 2 to 4 calls).',
    name: 'Revision tracker',
    category: 'Feedback',
    description: 'Mark successive drafts of the same work, see the changes between them and whether earlier feedback was addressed.',
    requires: [],
    checks: [
      ...AI_CHECKS,
      checkColumns('revision_submissions', ['check_type', 'status', 'error_message']),
      // Self-healing: interrupted revisions are released, failed ones retried automatically once.
      healCheck('revisions', 'healRevisions', { one: 'revision', many: 'revisions' })
    ]
  },
  {
    id: 'editing_check',
    aiUse: 'AI: several calls per document, depending on its length.',
    name: 'Editing check',
    category: 'Feedback',
    description: 'Upload a revision for spelling, grammar, punctuation and referencing only, listed by chapter, with earlier issues checked off.',
    requires: ['revision_tracker'],
    checks: [...AI_CHECKS]
  },
  {
    id: 'improvement_table',
    aiUse: 'AI: one call per marked revision.',
    name: 'Improvements to be made',
    category: 'Feedback',
    description: 'A table of the changes to make in the next revision, by section, with priorities, for every marked revision.',
    requires: ['revision_tracker'],
    checks: [
      ...AI_CHECKS,
      checkColumns('marking_results', ['improvement_plan']),
      // Self-healing: interrupted tables are released, failed ones rebuilt automatically once.
      healCheck('plans', 'healImprovementPlans', { one: 'improvement table', many: 'improvement tables' })
    ]
  },
  {
    id: 'thesis_comments',
    aiUse: 'AI: several calls per thesis, depending on its length.',
    name: 'Detailed thesis comments',
    category: 'Feedback',
    description: 'Word-style comments tied to sections and pages for treatises, theses and dissertations, in the Word and PDF outputs.',
    requires: [],
    checks: [...AI_CHECKS, checkColumns('marking_results', ['review_comments'])]
  },
  {
    id: 'document_chat',
    aiUse: 'AI: one call per question.',
    name: 'Lecturer document chat',
    category: 'Feedback',
    description: 'Ask questions about a marked document and its revisions; answers quote the document and say where things are.',
    requires: [],
    checks: [...AI_CHECKS]
  },
  {
    id: 'feedback_videos',
    aiUse: 'AI: a script and narration for each video.',
    name: 'Feedback videos',
    category: 'Feedback',
    description: 'Short narrated feedback videos for students from their marked results.',
    requires: [],
    legacyFeature: 'feedback_video',
    checks: [...AI_CHECKS]
  },
  {
    id: 'lesson_content',
    aiUse: 'AI: one or more calls per lesson or course.',
    name: 'Lesson content and course builder',
    category: 'Content',
    description: 'Generate lesson materials and build whole courses with modules, lessons and quizzes.',
    requires: [],
    legacyFeature: 'content_creation',
    checks: [...AI_CHECKS]
  },
  {
    id: 'presentation_studio',
    aiUse: 'AI: one or more calls per presentation.',
    name: 'Presentation studio',
    category: 'Content',
    description: 'Generate PowerPoint presentations from topics or unit plans, with AI-designed slides.',
    requires: [],
    checks: [...AI_CHECKS]
  },
  {
    id: 'video_generator',
    aiUse: 'Video provider: charged per clip.',
    name: 'Video generator',
    category: 'Content',
    description: 'Short AI video clips from a text prompt.',
    requires: [],
    checks: [checkEnv('XAI_API_KEY', 'The video provider key')]
  },
  {
    id: 'moodle_integration',
    aiUse: 'No AI use.',
    name: 'Moodle integration',
    category: 'Integrations',
    description: 'Browse Moodle courses, push grades and import quiz questions.',
    requires: [],
    checks: []
  },
  {
    id: 'model_training',
    aiUse: 'No AI use.',
    name: 'Model training data',
    category: 'Labs',
    description: 'Export curated marking data for training and quality improvement.',
    requires: [],
    checks: []
  }
];

const ADDON_BY_ID = new Map(ADDONS.map((addon) => [addon.id, addon]));
const ADDON_FOR_FEATURE = Object.fromEntries(ADDONS.filter((a) => a.legacyFeature).map((a) => [a.legacyFeature, a.id]));

// Statuses in which an add-on's features are available.
const USABLE = new Set(['active', 'needs_attention']);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const cache = new Map();
const invalidate = (organisationId) => cache.delete(Number(organisationId));

const loadRows = async (organisationId) => rowsOf(await query(
  'SELECT addon_id, status, installed_by, installed_at, updated_at, health_json, checked_at, config_json, access_json FROM organisation_addons WHERE organisation_id = ?',
  [organisationId]
));

// Who may use an add-on: everyone in the organisation (default), or only chosen departments and
// lecturers. Management and students are never limited (students reach features through their
// lecturers' work; management oversees everything).
const parseAccess = (value) => {
  let raw = value;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch (e) { raw = null; } }
  if (!raw || raw.mode !== 'selected') return { mode: 'everyone', department_ids: [], user_ids: [] };
  const ids = (list) => [...new Set((Array.isArray(list) ? list : []).map((v) => Number.parseInt(v, 10)).filter(Number.isFinite))];
  return { mode: 'selected', department_ids: ids(raw.department_ids), user_ids: ids(raw.user_ids) };
};

// Lecturers ('user' is an older name for the role) are the ones an add-on can be limited for.
const isLimitedRole = (user) => ['lecturer', 'user', ''].includes(String(user?.role || '').toLowerCase());

const accessAllows = (access, user) => {
  if (!access || access.mode !== 'selected' || !isLimitedRole(user)) return true;
  return access.user_ids.includes(Number(user?.id))
    || (user?.department_id != null && access.department_ids.includes(Number(user.department_id)));
};

/**
 * An organisation's add-on state: the active ids (null when everything is available: no
 * organisation, or one from before the marketplace whose state is not recorded yet) and who may
 * use each add-on.
 */
const organisationState = async (organisationId) => {
  if (organisationId == null) return { ids: null, access: new Map() };
  const key = Number(organisationId);
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  let value = { ids: null, access: new Map() };
  try {
    const rows = await loadRows(key);
    if (rows.length) {
      const usable = rows.filter((r) => r.addon_id !== CORE_MARKER && USABLE.has(r.status));
      value = { ids: usable.map((r) => r.addon_id), access: new Map(usable.map((r) => [r.addon_id, parseAccess(r.access_json)])) };
    }
  } catch (error) {
    // Table missing (server not migrated yet): behave as before the marketplace.
  }
  cache.set(key, { value, expires: Date.now() + CACHE_MS });
  return value;
};

/** Active add-on ids for an organisation, or null when everything is available. */
const activeAddonIds = async (organisationId) => (await organisationState(organisationId)).ids;

const isAddonActive = async (organisationId, addonId) => {
  const active = await activeAddonIds(organisationId);
  return active === null || active.includes(addonId);
};

/**
 * Whether a user may use an add-on: 'allowed', 'missing' (not added for the organisation) or
 * 'restricted' (added, but only for other lecturers). The super admin always may.
 */
const addonAccess = async (user, addonId, organisationId = user?.organisation_id) => {
  if (user?.is_super_admin === true) return 'allowed';
  const state = await organisationState(organisationId);
  if (state.ids === null) return 'allowed';
  if (!state.ids.includes(addonId)) return 'missing';
  return accessAllows(state.access.get(addonId), user) ? 'allowed' : 'restricted';
};

/** Whether a user may use an add-on (the super admin always may). */
const addonAllowed = async (user, addonId, organisationId = user?.organisation_id) =>
  (await addonAccess(user, addonId, organisationId)) === 'allowed';

/** The add-ons a user may use (null: everything, as for the super admin or legacy organisations). */
const addonsForUser = async (user) => {
  if (!user || user.is_super_admin === true) return null;
  const state = await organisationState(user.organisation_id);
  if (state.ids === null) return null;
  return state.ids.filter((id) => accessAllows(state.access.get(id), user));
};

/** The error body when a user may not use an add-on. */
const addonDeniedError = (addonId, reason) => {
  if (reason !== 'restricted') return addonMissingError(addonId);
  const addon = ADDON_BY_ID.get(addonId);
  return {
    error: `${addon ? `"${addon.name}"` : 'This feature'} is available only to selected lecturers in your organisation. Ask management for access.`,
    addon: addonId,
    restricted: true
  };
};

/** Departments and lecturers of an organisation (for choosing who may use an add-on). */
const organisationPeople = async (organisationId) => {
  const departments = rowsOf(await query('SELECT id, name FROM departments WHERE organisation_id = ? ORDER BY name', [organisationId]))
    .map((d) => ({ id: Number(d.id), name: d.name }));
  const lecturers = rowsOf(await query(
    `SELECT id, name, department_id FROM users WHERE organisation_id = ? AND role IN ('lecturer', 'user') ORDER BY name`,
    [organisationId]
  )).map((u) => ({ id: Number(u.id), name: u.name || `User ${u.id}`, department_id: u.department_id == null ? null : Number(u.department_id) }));
  return { departments, lecturers };
};

/**
 * Limit an add-on to chosen departments and lecturers of the organisation, or open it to everyone.
 * Ids outside the organisation are dropped. Returns the stored access.
 */
const setAddonAccess = async ({ organisationId, addonId, access: input }) => {
  if (!ADDON_BY_ID.has(addonId)) {
    const error = new Error('Unknown add-on');
    error.status = 404;
    throw error;
  }
  const row = (await loadRows(organisationId)).find((r) => r.addon_id === addonId);
  if (!row || !USABLE.has(row.status)) {
    const error = new Error('Add this add-on first.');
    error.status = 409;
    throw error;
  }
  let access = parseAccess(input);
  if (access.mode === 'selected') {
    const people = await organisationPeople(organisationId);
    const departments = new Set(people.departments.map((d) => d.id));
    const staff = new Set(people.lecturers.map((u) => u.id));
    access = {
      mode: 'selected',
      department_ids: access.department_ids.filter((id) => departments.has(id)),
      user_ids: access.user_ids.filter((id) => staff.has(id))
    };
  }
  await query('UPDATE organisation_addons SET access_json = ? WHERE organisation_id = ? AND addon_id = ?',
    [access.mode === 'everyone' ? null : JSON.stringify(access), organisationId, addonId]);
  invalidate(organisationId);
  return access;
};

/** The error body for a feature whose add-on is not added. */
const addonMissingError = (addonId) => {
  const addon = ADDON_BY_ID.get(addonId);
  return {
    error: `${addon ? `"${addon.name}"` : 'This feature'} is not added for your organisation. Management can add it in the Add-on Marketplace.`,
    addon: addonId
  };
};

const isMySQL = () => (process.env.DATABASE_URL || '').startsWith('mysql');

const upsertRow = async (organisationId, addonId, status, userId = null) => {
  if (isMySQL()) {
    await query(
      `INSERT INTO organisation_addons (organisation_id, addon_id, status, installed_by) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE status = VALUES(status), installed_by = COALESCE(VALUES(installed_by), installed_by), updated_at = CURRENT_TIMESTAMP`,
      [organisationId, addonId, status, userId]
    );
  } else {
    await query(
      `INSERT INTO organisation_addons (organisation_id, addon_id, status, installed_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (organisation_id, addon_id) DO UPDATE SET status = EXCLUDED.status,
         installed_by = COALESCE(EXCLUDED.installed_by, organisation_addons.installed_by), updated_at = CURRENT_TIMESTAMP`,
      [organisationId, addonId, status, userId]
    );
  }
  invalidate(organisationId);
};

/** New organisations: the basic setup only. */
const initialiseNewOrganisation = async (organisationId) => {
  await upsertRow(organisationId, CORE_MARKER, 'active');
};

/** Organisations from before the marketplace: record that they have everything, as before. */
const recordLegacyOrganisation = async (organisationId) => {
  const rows = await loadRows(organisationId);
  if (rows.length) return false;
  await upsertRow(organisationId, CORE_MARKER, 'active');
  for (const addon of ADDONS) await upsertRow(organisationId, addon.id, 'active');
  return true;
};

const parseHealth = (value) => {
  if (!value) return null;
  try { return typeof value === 'string' ? JSON.parse(value) : value; } catch (e) { return null; }
};

// What the marketplace shows of an add-on's setup: the answers and what was done.
const publicConfig = (value) => {
  const config = parseHealth(value);
  return config ? { answers: config.answers || {}, summary: config.summary || null, applied_at: config.applied_at || null } : null;
};

const saveConfig = async (organisationId, addonId, config) => {
  await query('UPDATE organisation_addons SET config_json = ? WHERE organisation_id = ? AND addon_id = ?',
    [JSON.stringify(config), organisationId, addonId]);
};

/** The add-on's stored config (answers, course plan) for one organisation, or null. */
const loadConfig = async (organisationId, addonId) => {
  const row = (await loadRows(organisationId)).find((r) => r.addon_id === addonId);
  return parseHealth(row?.config_json);
};

/** Store an add-on's answers (recommended defaults for anything missing) before applying them. */
const configFromSetup = (addonId, input = {}) => ({
  answers: setup.normaliseAnswers(addonId, input?.answers),
  ...(setup.hasCoursePlan(addonId) ? { courses: setup.normaliseCourses(input?.courses) } : {})
});

/** Apply a stored config; records what was done (the course plan is used once, then dropped). */
const applyConfig = async (organisationId, addonId, config) => {
  const summary = await setup.applySetup({ organisationId, addonId, config });
  const stored = { answers: config.answers, summary, applied_at: new Date().toISOString() };
  await saveConfig(organisationId, addonId, stored);
  return summary;
};

/** The marketplace view for an organisation. */
const describeOrganisation = async (organisationId) => {
  const rows = new Map((await loadRows(organisationId)).map((r) => [r.addon_id, r]));
  return {
    core: CORE_FEATURES,
    addons: ADDONS.map((addon) => {
      const row = rows.get(addon.id);
      const status = row && row.status !== 'removed' ? row.status : 'available';
      return {
        id: addon.id,
        name: addon.name,
        category: addon.category,
        description: addon.description,
        requires: addon.requires,
        required_by: ADDONS.filter((other) => other.requires.includes(addon.id)).map((other) => other.id),
        setup_note: addon.setupNote || null,
        ai_use: addon.aiUse || null,
        setup_questions: setup.questionsOf(addon.id),
        course_plan: setup.hasCoursePlan(addon.id),
        config: status === 'available' ? null : publicConfig(row?.config_json),
        access: status === 'available' ? null : parseAccess(row?.access_json),
        status,
        installed_at: row && status !== 'available' ? row.installed_at : null,
        health: status === 'available' ? null : parseHealth(row?.health_json),
        checked_at: status === 'available' ? null : row?.checked_at || null
      };
    })
  };
};

// ---------------------------------------------------------------------------
// Health checks and self-healing
// ---------------------------------------------------------------------------

/** Run an add-on's checks (fixing what is safe to fix); store and return the results. */
const runChecks = async (organisationId, addonId) => {
  const addon = ADDON_BY_ID.get(addonId);
  const results = [];
  for (const check of addon?.checks || []) {
    try {
      results.push(await check({ organisationId }));
    } catch (error) {
      results.push({ id: 'check_error', ok: false, message: `A check could not run: ${error.message}` });
    }
  }
  const health = { ok: results.every((r) => r.ok), results };
  await query('UPDATE organisation_addons SET health_json = ?, checked_at = ? WHERE organisation_id = ? AND addon_id = ?',
    [JSON.stringify(health), new Date(), organisationId, addonId]);
  return health;
};

/** Health status from check results: a failed check means "needs attention" (still usable). */
const statusFromHealth = (health) => (health.ok ? 'active' : 'needs_attention');

const checkOrganisation = async (organisationId) => {
  const rows = await loadRows(organisationId);
  for (const row of rows) {
    if (row.addon_id === CORE_MARKER || !USABLE.has(row.status) || !ADDON_BY_ID.has(row.addon_id)) continue;
    const health = await runChecks(organisationId, row.addon_id);
    const status = statusFromHealth(health);
    if (status !== row.status) await upsertRow(organisationId, row.addon_id, status);
  }
  invalidate(organisationId);
};

// ---------------------------------------------------------------------------
// Adding and removing
// ---------------------------------------------------------------------------

/** The add-on and everything it needs that is not yet added, requirements first. */
const withRequirements = (addonId, activeIds) => {
  const order = [];
  const visit = (id) => {
    const addon = ADDON_BY_ID.get(id);
    if (!addon || order.includes(id)) return;
    addon.requires.forEach(visit);
    if (!activeIds.includes(id)) order.push(id);
  };
  visit(addonId);
  return order;
};

/** The add-on and everything that depends on it that is added, dependents first. */
const withDependents = (addonId, activeIds) => {
  const order = [];
  const visit = (id) => {
    if (order.includes(id)) return;
    ADDONS.filter((other) => other.requires.includes(id) && activeIds.includes(other.id)).forEach((other) => visit(other.id));
    order.push(id);
  };
  visit(addonId);
  return order.filter((id) => activeIds.includes(id) || id === addonId);
};

const installedIds = async (organisationId) => (await loadRows(organisationId))
  .filter((r) => r.addon_id !== CORE_MARKER && r.status !== 'removed' && r.status !== 'failed')
  .map((r) => r.addon_id);

const runningSetups = new Map();

/**
 * Add an add-on (and what it needs). Returns the ids being set up; setup and the first health
 * checks run in the background (status 'installing' → 'active' | 'needs_attention' | 'failed').
 */
const installAddon = async ({ organisationId, addonId, userId, setup: setupInput = null }) => {
  if (!ADDON_BY_ID.has(addonId)) {
    const error = new Error('Unknown add-on');
    error.status = 404;
    throw error;
  }
  await recordLegacyOrganisation(organisationId);
  const ids = withRequirements(addonId, await installedIds(organisationId));
  for (const id of ids) {
    await upsertRow(organisationId, id, 'installing', userId);
    if (setup.hasSetup(id)) await saveConfig(organisationId, id, configFromSetup(id, setupInput));
  }

  const job = (async () => {
    for (const id of ids) {
      try {
        const addon = ADDON_BY_ID.get(id);
        if (addon.setup) await addon.setup({ organisationId, userId });
        if (setup.hasSetup(id)) await applyConfig(organisationId, id, (await loadConfig(organisationId, id)) || configFromSetup(id));
        const health = await runChecks(organisationId, id);
        await upsertRow(organisationId, id, statusFromHealth(health));
      } catch (error) {
        console.error(`Add-on ${id} setup failed for organisation ${organisationId}:`, error);
        await query('UPDATE organisation_addons SET health_json = ? WHERE organisation_id = ? AND addon_id = ?',
          [JSON.stringify({ ok: false, results: [{ id: 'setup', ok: false, message: `Setup failed: ${error.message}` }] }), organisationId, id]).catch(() => {});
        await upsertRow(organisationId, id, 'failed').catch(() => {});
      }
    }
  })().finally(() => runningSetups.delete(`${organisationId}:${addonId}`));
  runningSetups.set(`${organisationId}:${addonId}`, job);
  return ids;
};

/** Change an added add-on's setup answers and apply them now. Returns the summary. */
const configureAddon = async ({ organisationId, addonId, setup: setupInput }) => {
  if (!ADDON_BY_ID.has(addonId) || !setup.hasSetup(addonId)) {
    const error = new Error('This add-on has no settings');
    error.status = 404;
    throw error;
  }
  const row = (await loadRows(organisationId)).find((r) => r.addon_id === addonId);
  if (!row || !USABLE.has(row.status)) {
    const error = new Error('Add this add-on first.');
    error.status = 409;
    throw error;
  }
  return applyConfig(organisationId, addonId, configFromSetup(addonId, setupInput));
};

/**
 * The organisation's house style for the editing check and thesis comments (from either add-on's
 * setup), as prompt instructions; null when none is set (the AI then follows the document).
 */
const houseStyleFor = async (organisationId) => {
  if (organisationId == null) return null;
  try {
    const rows = (await loadRows(organisationId)).filter((r) => USABLE.has(r.status) && ['editing_check', 'thesis_comments'].includes(r.addon_id));
    const config = rows.map((r) => parseHealth(r.config_json)).find((c) => c?.answers);
    return setup.houseStyleInstructions(config?.answers);
  } catch (error) {
    return null;
  }
};

/** Remove an add-on and the add-ons that depend on it. Returns the removed ids. */
const removeAddon = async ({ organisationId, addonId }) => {
  if (!ADDON_BY_ID.has(addonId)) {
    const error = new Error('Unknown add-on');
    error.status = 404;
    throw error;
  }
  await recordLegacyOrganisation(organisationId);
  const ids = withDependents(addonId, await installedIds(organisationId));
  for (const id of ids) {
    const addon = ADDON_BY_ID.get(id);
    try {
      if (addon.teardown) await addon.teardown({ organisationId });
    } catch (error) {
      console.error(`Add-on ${id} teardown failed for organisation ${organisationId}:`, error.message);
    }
    await upsertRow(organisationId, id, 'removed');
  }
  return ids;
};

// ---------------------------------------------------------------------------
// Background health checks
// ---------------------------------------------------------------------------

let healthTimer = null;
const startHealthChecks = () => {
  if (healthTimer || process.env.NODE_ENV === 'test') return;
  healthTimer = setInterval(async () => {
    try {
      const organisations = rowsOf(await query('SELECT DISTINCT organisation_id FROM organisation_addons', []));
      for (const { organisation_id: organisationId } of organisations) {
        await checkOrganisation(organisationId).catch((e) => console.warn(`Add-on checks failed for organisation ${organisationId}:`, e.message));
      }
    } catch (error) {
      console.warn('Add-on health checks failed:', error.message);
    }
  }, HEALTH_INTERVAL_MS);
  healthTimer.unref?.();
};

module.exports = {
  ADDONS,
  CORE_FEATURES,
  ADDON_FOR_FEATURE,
  activeAddonIds,
  isAddonActive,
  addonAccess,
  addonAllowed,
  addonsForUser,
  addonDeniedError,
  setAddonAccess,
  organisationPeople,
  addonMissingError,
  describeOrganisation,
  installAddon,
  configureAddon,
  houseStyleFor,
  removeAddon,
  checkOrganisation,
  recordLegacyOrganisation,
  initialiseNewOrganisation,
  withRequirements,
  withDependents,
  // The add-ons adding `addonId` would set up (it and its requirements not yet added).
  pendingAddonIds: async (organisationId, addonId) => withRequirements(addonId, await installedIds(organisationId)),
  startHealthChecks,
  invalidate,
  // Tests
  waitForSetups: () => Promise.all(Array.from(runningSetups.values()))
};
