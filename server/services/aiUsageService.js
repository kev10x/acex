/**
 * AI usage per organisation and feature (marketplace phase 3).
 *
 * Every AI completion is recorded with who asked for it (the request's user and organisation)
 * and which feature it served, so management can see what each add-on uses and its estimated
 * cost. The context comes from the request (AsyncLocalStorage), and follows the background
 * jobs a request starts; features inside a shared route tag themselves with withFeature().
 */

const { AsyncLocalStorage } = require('async_hooks');

const store = new AsyncLocalStorage();

// Feature of a request from its path (features inside other routes tag themselves).
const PATH_FEATURES = [
  [/\/(document-)?chat(\/|$)/, 'document_chat'],
  [/\/improvements(\/|$)/, 'improvement_table'],
  [/\/feedback-video/, 'feedback_videos'],
  [/^\/api\/revisions/, 'revision_tracker'],
  [/^\/api\/(slide-gen|pptx-jobs)/, 'presentation_studio'],
  [/^\/api\/video-gen/, 'video_generator'],
  [/^\/api\/(course-builder|content|modules)/, 'lesson_content'],
  [/^\/api\/assessments/, 'assessment_generator'],
  [/^\/api\/moodle/, 'moodle_integration'],
  [/^\/api\/marketplace/, 'marketplace_setup'],
  [/^\/api\/(mark|batches|mcq|rubrics|rubric-generator|results|upload)/, 'marking']
];

const featureForPath = (url) => {
  // Behind the proxy the path can carry a prefix (e.g. /tools/api/...).
  const path = String(url || '').split('?')[0].replace(/^.*?\/api(\/|$)/, '/api$1');
  if (!path) return null;
  const hit = PATH_FEATURES.find(([pattern]) => pattern.test(path));
  return hit ? hit[1] : 'other';
};

/** Express middleware: requests (and the jobs they start) carry their context. */
const middleware = (req, _res, next) => store.run({ req, feature: null, user: null }, next);

/** Run fn with a feature tag (e.g. thesis comments inside marking). Returns fn's result. */
const withFeature = (feature, fn) => store.run({ ...(store.getStore() || {}), feature }, fn);

/** Run fn as a given user (background work that did not start from a request). */
const asUser = (user, feature, fn) => store.run({ req: null, user, feature }, fn);

const currentContext = () => {
  const ctx = store.getStore();
  const user = ctx?.req?.user || ctx?.user || null;
  return {
    userId: user?.id ?? null,
    organisationId: user?.organisation_id ?? null,
    feature: ctx?.feature || featureForPath(ctx?.req?.originalUrl) || 'other'
  };
};

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
};

/** Record one AI call (never throws; nothing is recorded without a database). */
const recordUsage = ({ provider, model, usage, ok = true, durationMs = null }) => {
  if (!process.env.DATABASE_URL || process.env.AI_USAGE_RECORDING === 'off') return Promise.resolve(false);
  const ctx = currentContext();
  const promptTokens = num(usage?.prompt_tokens);
  const completionTokens = num(usage?.completion_tokens);
  return (async () => {
    try {
      const aiConfig = require('../config/ai-config');
      let cost = null;
      try { cost = aiConfig.estimateCost(promptTokens, completionTokens, provider || aiConfig.defaultProvider); } catch (e) { cost = null; }
      const { query } = require('../database/connection');
      await query(
        `INSERT INTO ai_usage_events (organisation_id, user_id, feature, provider, model, prompt_tokens, completion_tokens, cost_usd, status, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [ctx.organisationId, ctx.userId, String(ctx.feature).slice(0, 64), provider || null, model ? String(model).slice(0, 120) : null,
          promptTokens, completionTokens, Number.isFinite(Number(cost)) ? Number(cost) : null, ok ? 'ok' : 'error',
          durationMs == null ? null : num(durationMs)]
      );
      return true;
    } catch (error) {
      // Usage recording must never affect the feature itself.
      return false;
    }
  })();
};

const rowsOf = (result) => (Array.isArray(result) ? result : (result?.rows || []));

/** Usage summary for an organisation over the last `days` days. */
const summarise = async (organisationId, days = 30, { query } = require('../database/connection')) => {
  const span = Math.min(Math.max(Number.parseInt(days, 10) || 30, 1), 365);
  const since = new Date(Date.now() - span * 24 * 60 * 60 * 1000);
  const byFeature = rowsOf(await query(
    `SELECT feature, COUNT(*) AS calls, SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors,
            SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens, SUM(cost_usd) AS cost_usd
     FROM ai_usage_events WHERE organisation_id = ? AND created_at >= ?
     GROUP BY feature`,
    [organisationId, since]
  )).map((r) => ({
    feature: r.feature,
    calls: num(r.calls),
    errors: num(r.errors),
    tokens: num(r.prompt_tokens) + num(r.completion_tokens),
    cost_usd: Number(r.cost_usd || 0)
  })).sort((a, b) => b.cost_usd - a.cost_usd || b.calls - a.calls);

  const byUser = rowsOf(await query(
    `SELECT e.user_id, u.name, COUNT(*) AS calls, SUM(e.cost_usd) AS cost_usd
     FROM ai_usage_events e LEFT JOIN users u ON u.id = e.user_id
     WHERE e.organisation_id = ? AND e.created_at >= ?
     GROUP BY e.user_id, u.name`,
    [organisationId, since]
  )).map((r) => ({ user_id: r.user_id == null ? null : Number(r.user_id), name: r.name || (r.user_id == null ? 'Background tasks' : `User ${r.user_id}`), calls: num(r.calls), cost_usd: Number(r.cost_usd || 0) }))
    .sort((a, b) => b.cost_usd - a.cost_usd || b.calls - a.calls)
    .slice(0, 8);

  // Per day, counted in code (date functions differ between MySQL and Postgres).
  const events = rowsOf(await query(
    'SELECT created_at, cost_usd FROM ai_usage_events WHERE organisation_id = ? AND created_at >= ?',
    [organisationId, since]
  ));
  const daily = new Map();
  for (let i = span - 1; i >= 0; i -= 1) {
    daily.set(new Date(Date.now() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10), { calls: 0, cost_usd: 0 });
  }
  for (const event of events) {
    const day = new Date(event.created_at).toISOString().slice(0, 10);
    const entry = daily.get(day);
    if (entry) {
      entry.calls += 1;
      entry.cost_usd += Number(event.cost_usd || 0);
    }
  }

  const totals = byFeature.reduce((sum, f) => ({
    calls: sum.calls + f.calls, errors: sum.errors + f.errors, tokens: sum.tokens + f.tokens, cost_usd: sum.cost_usd + f.cost_usd
  }), { calls: 0, errors: 0, tokens: 0, cost_usd: 0 });

  return {
    days: span,
    since: since.toISOString(),
    totals,
    by_feature: byFeature,
    by_user: byUser,
    daily: [...daily.entries()].map(([date, v]) => ({ date, calls: v.calls, cost_usd: Math.round(v.cost_usd * 10000) / 10000 }))
  };
};

module.exports = { middleware, withFeature, asUser, currentContext, featureForPath, recordUsage, summarise };
