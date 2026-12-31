/**
 * Reviewer name: the name shown as the author of PDF annotations and Word comments. Each user
 * can set their own (e.g. "Dr A. Nkosi"); without one, their account name is used.
 */

const { query } = require('../database/connection');
const { currentContext } = require('./aiUsageService');

const rowsOf = (result) => (Array.isArray(result) ? result : (result?.rows || []));
const MAX_LENGTH = 120;
const FALLBACK = 'Reviewer';

const clean = (value) => String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LENGTH);

/** { reviewer_name (set by the user, or null), default_name (their account name), effective }. */
async function getReviewer(userId) {
  if (userId == null) return { reviewer_name: null, default_name: FALLBACK, effective: FALLBACK };
  let row = null;
  try {
    row = rowsOf(await query('SELECT name, reviewer_name FROM users WHERE id = ?', [userId]))[0] || null;
  } catch (error) {
    // Column missing (server not migrated yet): fall back to the account name.
    row = rowsOf(await query('SELECT name FROM users WHERE id = ?', [userId]).catch(() => []))[0] || null;
  }
  const reviewerName = clean(row?.reviewer_name) || null;
  const defaultName = clean(row?.name) || FALLBACK;
  return { reviewer_name: reviewerName, default_name: defaultName, effective: reviewerName || defaultName };
}

/** The author name for annotations made for this user (default: the current request's user). */
async function reviewerNameFor(userId = currentContext().userId) {
  try {
    return (await getReviewer(userId)).effective;
  } catch (error) {
    return FALLBACK;
  }
}

/** Set (or, with an empty value, clear) a user's reviewer name. */
async function setReviewerName(userId, value) {
  const name = clean(value) || null;
  await query('UPDATE users SET reviewer_name = ? WHERE id = ?', [name, userId]);
  return getReviewer(userId);
}

module.exports = { getReviewer, reviewerNameFor, setReviewerName, MAX_LENGTH };
