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

// The database has what the add-on stores (added by the startup migrations).
const checkColumns = (table, columns) => async () => {
  try {
    await query(`SELECT ${columns.join(', ')} FROM ${table} WHERE 1 = 0`, []);
    return { id: `schema_${table}`, ok: true, message: 'Database is ready' };
  } catch (error) {
    return { id: `schema_${table}`, ok: false, message: 'The database is missing columns this add-on needs. Restarting the server applies the update.' };
  }
};

const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60 * 1000);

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
    name: 'Assessment Generator',
    category: 'Assessment',
    description: 'Generate and publish student assessments and practicals, with shareable links and automatic marking.',
    requires: [],
    legacyFeature: 'assessment_creation',
    checks: [checkAiKey]
  },
  {
    id: 'monitored_assessments',
    name: 'Monitored assessments',
    category: 'Integrity',
    description: 'Exam integrity for online assessments: full screen, tab switching, copy and paste, screenshots, warnings to students and integrity reports.',
    requires: ['assessment_generator'],
    checks: [checkColumns('assessment_attempts', ['id', 'status'])]
  },
  {
    id: 'webcam_monitoring',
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
    name: 'Revision tracker',
    category: 'Feedback',
    description: 'Mark successive drafts of the same work, see the changes between them and whether earlier feedback was addressed.',
    requires: [],
    checks: [
      checkAiKey,
      checkColumns('revision_submissions', ['check_type', 'status', 'error_message']),
      // Self-healing: revisions left "processing" by an interrupted job are marked failed (they can be retried).
      async ({ organisationId }) => {
        const stuck = rowsOf(await query(
          `SELECT rv.id FROM revision_submissions rv
           JOIN revision_series rs ON rs.id = rv.series_id
           JOIN users u ON u.id = rs.user_id
           WHERE u.organisation_id = ? AND rv.status = 'processing' AND rv.uploaded_at < ?`,
          [organisationId, minutesAgo(180)]
        ));
        if (!stuck.length) return { id: 'stuck_revisions', ok: true, message: 'No stuck revisions' };
        for (const { id } of stuck) {
          await query("UPDATE revision_submissions SET status = 'failed', error_message = ? WHERE id = ?",
            ['Processing was interrupted. Use Retry to run it again.', id]);
        }
        return { id: 'stuck_revisions', ok: true, fixed: true, message: `Released ${stuck.length} revision${stuck.length === 1 ? '' : 's'} stuck in processing; they can now be retried.` };
      }
    ]
  },
  {
    id: 'editing_check',
    name: 'Editing check',
    category: 'Feedback',
    description: 'Upload a revision for spelling, grammar, punctuation and referencing only, listed by chapter, with earlier issues checked off.',
    requires: ['revision_tracker'],
    checks: [checkAiKey]
  },
  {
    id: 'improvement_table',
    name: 'Improvements to be made',
    category: 'Feedback',
    description: 'A table of the changes to make in the next revision, by section, with priorities, for every marked revision.',
    requires: ['revision_tracker'],
    checks: [
      checkAiKey,
      checkColumns('marking_results', ['improvement_plan']),
      async ({ organisationId }) => {
        // JSON text formatting differs by database, so match loosely and check each plan here.
        const candidates = rowsOf(await query(
          `SELECT mr.id, mr.improvement_plan FROM marking_results mr JOIN users u ON u.id = mr.user_id
           WHERE u.organisation_id = ? AND mr.improvement_plan LIKE ?`,
          [organisationId, '%generating%']
        ));
        const cutoff = minutesAgo(60).getTime();
        const stuck = candidates.filter((row) => {
          const plan = parseHealth(row.improvement_plan);
          return plan?.status === 'generating' && (!plan.started_at || new Date(plan.started_at).getTime() < cutoff);
        });
        if (!stuck.length) return { id: 'stuck_plans', ok: true, message: 'No stuck tables' };
        for (const { id } of stuck) {
          await query('UPDATE marking_results SET improvement_plan = ? WHERE id = ?',
            [JSON.stringify({ status: 'failed', error: 'Building the table was interrupted. Please try again.' }), id]);
        }
        return { id: 'stuck_plans', ok: true, fixed: true, message: `Released ${stuck.length} table${stuck.length === 1 ? '' : 's'} stuck while building; they can be rebuilt.` };
      }
    ]
  },
  {
    id: 'thesis_comments',
    name: 'Detailed thesis comments',
    category: 'Feedback',
    description: 'Word-style comments tied to sections and pages for treatises, theses and dissertations, in the Word and PDF outputs.',
    requires: [],
    checks: [checkAiKey, checkColumns('marking_results', ['review_comments'])]
  },
  {
    id: 'document_chat',
    name: 'Lecturer document chat',
    category: 'Feedback',
    description: 'Ask questions about a marked document and its revisions; answers quote the document and say where things are.',
    requires: [],
    checks: [checkAiKey]
  },
  {
    id: 'feedback_videos',
    name: 'Feedback videos',
    category: 'Feedback',
    description: 'Short narrated feedback videos for students from their marked results.',
    requires: [],
    legacyFeature: 'feedback_video',
    checks: [checkAiKey]
  },
  {
    id: 'lesson_content',
    name: 'Lesson content and course builder',
    category: 'Content',
    description: 'Generate lesson materials and build whole courses with modules, lessons and quizzes.',
    requires: [],
    legacyFeature: 'content_creation',
    checks: [checkAiKey]
  },
  {
    id: 'presentation_studio',
    name: 'Presentation studio',
    category: 'Content',
    description: 'Generate PowerPoint presentations from topics or unit plans, with AI-designed slides.',
    requires: [],
    checks: [checkAiKey]
  },
  {
    id: 'video_generator',
    name: 'Video generator',
    category: 'Content',
    description: 'Short AI video clips from a text prompt.',
    requires: [],
    checks: [checkEnv('XAI_API_KEY', 'The video provider key')]
  },
  {
    id: 'moodle_integration',
    name: 'Moodle integration',
    category: 'Integrations',
    description: 'Browse Moodle courses, push grades and import quiz questions.',
    requires: [],
    checks: []
  },
  {
    id: 'model_training',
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
  'SELECT addon_id, status, installed_by, installed_at, updated_at, health_json, checked_at FROM organisation_addons WHERE organisation_id = ?',
  [organisationId]
));

/**
 * Active add-on ids for an organisation, or null when everything is available (no organisation,
 * or an organisation from before the marketplace whose state has not been recorded yet).
 */
const activeAddonIds = async (organisationId) => {
  if (organisationId == null) return null;
  const key = Number(organisationId);
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  let value = null;
  try {
    const rows = await loadRows(key);
    value = rows.length === 0 ? null : rows.filter((r) => r.addon_id !== CORE_MARKER && USABLE.has(r.status)).map((r) => r.addon_id);
  } catch (error) {
    // Table missing (server not migrated yet): behave as before the marketplace.
    value = null;
  }
  cache.set(key, { value, expires: Date.now() + CACHE_MS });
  return value;
};

const isAddonActive = async (organisationId, addonId) => {
  const active = await activeAddonIds(organisationId);
  return active === null || active.includes(addonId);
};

/** Whether a user may use an add-on (the super admin always may). */
const addonAllowed = async (user, addonId, organisationId = user?.organisation_id) =>
  user?.is_super_admin === true || isAddonActive(organisationId, addonId);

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
const installAddon = async ({ organisationId, addonId, userId }) => {
  if (!ADDON_BY_ID.has(addonId)) {
    const error = new Error('Unknown add-on');
    error.status = 404;
    throw error;
  }
  await recordLegacyOrganisation(organisationId);
  const ids = withRequirements(addonId, await installedIds(organisationId));
  for (const id of ids) await upsertRow(organisationId, id, 'installing', userId);

  const job = (async () => {
    for (const id of ids) {
      try {
        const addon = ADDON_BY_ID.get(id);
        if (addon.setup) await addon.setup({ organisationId, userId });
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
  addonAllowed,
  addonMissingError,
  describeOrganisation,
  installAddon,
  removeAddon,
  checkOrganisation,
  recordLegacyOrganisation,
  initialiseNewOrganisation,
  withRequirements,
  withDependents,
  startHealthChecks,
  invalidate,
  // Tests
  waitForSetups: () => Promise.all(Array.from(runningSetups.values()))
};
