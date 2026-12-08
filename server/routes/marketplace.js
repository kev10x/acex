/**
 * Add-on marketplace: management of an organisation (or the super admin, for any organisation)
 * sees the basic setup and the add-ons, adds and removes add-ons, and runs health checks.
 */

const express = require('express');
const { query } = require('../database/connection');
const { requireAuth, requireRoles } = require('../middleware/auth');
const addons = require('../services/addonService');
const addonSetup = require('../services/addonSetupService');
const aiUsage = require('../services/aiUsageService');
const { recordAuditEvent, getRequestMetadata } = require('../services/auditEventService');

const router = express.Router();
const rowsOf = (result) => (Array.isArray(result) ? result : (result?.rows || []));
const STALE_CHECK_MS = 10 * 60 * 1000;

// The organisation the request is about; the super admin may choose any.
const resolveOrganisation = async (req, requested) => {
  const isSuper = req.user?.is_super_admin === true;
  if (requested != null && requested !== '') {
    const id = Number.parseInt(requested, 10);
    if (!Number.isFinite(id)) return { status: 400, error: 'Invalid organisation' };
    if (!isSuper && id !== Number(req.user.organisation_id)) return { status: 404, error: 'Organisation not found' };
    const exists = rowsOf(await query('SELECT id FROM organisations WHERE id = ?', [id]))[0];
    return exists ? { id } : { status: 404, error: 'Organisation not found' };
  }
  if (req.user.organisation_id == null) {
    return isSuper
      ? { id: null }
      : { status: 400, error: 'Your account is not linked to an organisation.' };
  }
  return { id: Number(req.user.organisation_id) };
};

const audit = (req, action, organisationId, details) => recordAuditEvent({
  user_id: req.user.id,
  category: 'marketplace',
  action,
  organisation_id: organisationId,
  metadata: getRequestMetadata(req, details)
});

const view = async (req, organisationId) => {
  const organisations = req.user.is_super_admin === true
    ? rowsOf(await query('SELECT id, name FROM organisations ORDER BY name', [])).map((o) => ({ id: o.id, name: o.name }))
    : undefined;
  if (organisationId == null) return { organisation_id: null, organisations, core: addons.CORE_FEATURES, addons: null };
  return { organisation_id: organisationId, organisations, ...(await addons.describeOrganisation(organisationId)) };
};

router.get('/', requireAuth, requireRoles(['management']), async (req, res) => {
  try {
    const target = await resolveOrganisation(req, req.query.organisation_id);
    if (target.status) return res.status(target.status).json({ error: target.error });
    if (target.id != null) {
      await addons.recordLegacyOrganisation(target.id);
      const state = await addons.describeOrganisation(target.id);
      // Re-check in the background when the last checks are old (the page refreshes while it waits).
      const stale = state.addons.some((a) => ['active', 'needs_attention'].includes(a.status)
        && (!a.checked_at || Date.now() - new Date(a.checked_at).getTime() > STALE_CHECK_MS));
      if (stale) addons.checkOrganisation(target.id).catch((e) => console.warn('Add-on checks failed:', e.message));
    }
    res.json(await view(req, target.id));
  } catch (error) {
    console.error('Marketplace load error:', error);
    res.status(500).json({ error: 'Failed to load the marketplace' });
  }
});

router.post('/:addonId/install', requireAuth, requireRoles(['management']), async (req, res) => {
  try {
    const target = await resolveOrganisation(req, req.body?.organisation_id);
    if (target.status) return res.status(target.status).json({ error: target.error });
    if (target.id == null) return res.status(400).json({ error: 'Choose an organisation first.' });
    const installing = await addons.installAddon({
      organisationId: target.id, addonId: req.params.addonId, userId: req.user.id, setup: req.body?.setup || null
    });
    await audit(req, 'addon_added', target.id, { addon: req.params.addonId, installing });
    res.status(202).json({ success: true, installing, ...(await view(req, target.id)) });
  } catch (error) {
    if (error.status === 404) return res.status(404).json({ error: error.message });
    console.error('Add-on install error:', error);
    res.status(500).json({ error: 'Failed to add the add-on' });
  }
});

// Suggested setup answers for adding an add-on (with what it needs) or changing its settings.
// With ai: true the AI suggests them from management's description of the organisation.
router.post('/:addonId/suggest', requireAuth, requireRoles(['management']), async (req, res) => {
  try {
    const target = await resolveOrganisation(req, req.body?.organisation_id);
    if (target.status) return res.status(target.status).json({ error: target.error });
    if (target.id == null) return res.status(400).json({ error: 'Choose an organisation first.' });
    if (!addons.ADDONS.some((a) => a.id === req.params.addonId)) return res.status(404).json({ error: 'Unknown add-on' });
    await addons.recordLegacyOrganisation(target.id);
    const addonIds = req.body?.mode === 'configure'
      ? [req.params.addonId]
      : await addons.pendingAddonIds(target.id, req.params.addonId);
    const suggestion = await addonSetup.suggestSetup({
      organisationId: target.id,
      addonIds: addonIds.filter(addonSetup.hasSetup),
      description: typeof req.body?.description === 'string' ? req.body.description : '',
      current: req.body?.current && typeof req.body.current === 'object' ? req.body.current : {},
      useAi: req.body?.ai === true
    });
    if (req.body?.ai === true) await audit(req, 'addon_setup_suggested', target.id, { addon: req.params.addonId, ai: suggestion.ai });
    res.json({ success: true, addon_ids: addonIds, level_labels: addonSetup.LEVEL_LABELS, ...suggestion });
  } catch (error) {
    console.error('Add-on setup suggestion error:', error);
    res.status(500).json({ error: 'Failed to prepare the setup' });
  }
});

// Change an added add-on's settings and apply them now.
router.post('/:addonId/configure', requireAuth, requireRoles(['management']), async (req, res) => {
  try {
    const target = await resolveOrganisation(req, req.body?.organisation_id);
    if (target.status) return res.status(target.status).json({ error: target.error });
    if (target.id == null) return res.status(400).json({ error: 'Choose an organisation first.' });
    const summary = await addons.configureAddon({ organisationId: target.id, addonId: req.params.addonId, setup: req.body?.setup || {} });
    await audit(req, 'addon_configured', target.id, { addon: req.params.addonId, answers: req.body?.setup?.answers || null });
    res.json({ success: true, summary, ...(await view(req, target.id)) });
  } catch (error) {
    if (error.status === 404 || error.status === 409) return res.status(error.status).json({ error: error.message });
    console.error('Add-on configure error:', error);
    res.status(500).json({ error: 'Failed to save the settings' });
  }
});

// AI usage and estimated cost by add-on, person and day (last `days` days).
router.get('/usage', requireAuth, requireRoles(['management']), async (req, res) => {
  try {
    const target = await resolveOrganisation(req, req.query.organisation_id);
    if (target.status) return res.status(target.status).json({ error: target.error });
    if (target.id == null) return res.status(400).json({ error: 'Choose an organisation first.' });
    const usage = await aiUsage.summarise(target.id, req.query.days);
    const names = new Map([...addons.ADDONS.map((a) => [a.id, a.name]), ...addons.CORE_FEATURES.map((f) => [f.id, f.name])]);
    names.set('marketplace_setup', 'Add-on setup suggestions');
    names.set('other', 'Other');
    usage.by_feature = usage.by_feature.map((f) => ({ ...f, name: names.get(f.feature) || f.feature }));
    res.json({ success: true, organisation_id: target.id, ...usage });
  } catch (error) {
    console.error('Marketplace usage error:', error);
    res.status(500).json({ error: 'Failed to load usage' });
  }
});

// Departments and lecturers, for choosing who may use an add-on.
router.get('/people', requireAuth, requireRoles(['management']), async (req, res) => {
  try {
    const target = await resolveOrganisation(req, req.query.organisation_id);
    if (target.status) return res.status(target.status).json({ error: target.error });
    if (target.id == null) return res.status(400).json({ error: 'Choose an organisation first.' });
    res.json({ success: true, ...(await addons.organisationPeople(target.id)) });
  } catch (error) {
    console.error('Marketplace people error:', error);
    res.status(500).json({ error: 'Failed to load departments and lecturers' });
  }
});

// Who may use an added add-on: { mode: 'everyone' } or { mode: 'selected', department_ids, user_ids }.
router.post('/:addonId/access', requireAuth, requireRoles(['management']), async (req, res) => {
  try {
    const target = await resolveOrganisation(req, req.body?.organisation_id);
    if (target.status) return res.status(target.status).json({ error: target.error });
    if (target.id == null) return res.status(400).json({ error: 'Choose an organisation first.' });
    const access = await addons.setAddonAccess({ organisationId: target.id, addonId: req.params.addonId, access: req.body?.access });
    await audit(req, 'addon_access_changed', target.id, { addon: req.params.addonId, access });
    res.json({ success: true, access, ...(await view(req, target.id)) });
  } catch (error) {
    if (error.status === 404 || error.status === 409) return res.status(error.status).json({ error: error.message });
    console.error('Add-on access error:', error);
    res.status(500).json({ error: 'Failed to save who can use the add-on' });
  }
});

router.post('/:addonId/remove', requireAuth, requireRoles(['management']), async (req, res) => {
  try {
    const target = await resolveOrganisation(req, req.body?.organisation_id);
    if (target.status) return res.status(target.status).json({ error: target.error });
    if (target.id == null) return res.status(400).json({ error: 'Choose an organisation first.' });
    const removed = await addons.removeAddon({ organisationId: target.id, addonId: req.params.addonId });
    await audit(req, 'addon_removed', target.id, { addon: req.params.addonId, removed });
    res.json({ success: true, removed, ...(await view(req, target.id)) });
  } catch (error) {
    if (error.status === 404) return res.status(404).json({ error: error.message });
    console.error('Add-on remove error:', error);
    res.status(500).json({ error: 'Failed to remove the add-on' });
  }
});

// Run every added add-on's health checks now (fixing what is safe to fix).
router.post('/check', requireAuth, requireRoles(['management']), async (req, res) => {
  try {
    const target = await resolveOrganisation(req, req.body?.organisation_id);
    if (target.status) return res.status(target.status).json({ error: target.error });
    if (target.id == null) return res.status(400).json({ error: 'Choose an organisation first.' });
    await addons.recordLegacyOrganisation(target.id);
    await addons.checkOrganisation(target.id);
    res.json(await view(req, target.id));
  } catch (error) {
    console.error('Add-on check error:', error);
    res.status(500).json({ error: 'Failed to run the checks' });
  }
});

module.exports = router;
