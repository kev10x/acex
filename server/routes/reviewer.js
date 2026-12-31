/**
 * The signed-in user's reviewer name (author of PDF annotations and Word comments).
 */

const express = require('express');
const { requireAuth, requireRoles } = require('../middleware/auth');
const reviewer = require('../services/reviewerService');

const router = express.Router();

router.get('/', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    res.json({ success: true, ...(await reviewer.getReviewer(req.user.id)) });
  } catch (error) {
    console.error('Reviewer name load error:', error);
    res.status(500).json({ error: 'Failed to load the reviewer name' });
  }
});

// { reviewer_name } — empty to use the account name again.
router.post('/', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    const value = req.body?.reviewer_name;
    if (value != null && typeof value !== 'string') return res.status(400).json({ error: 'reviewer_name must be text' });
    res.json({ success: true, ...(await reviewer.setReviewerName(req.user.id, value)) });
  } catch (error) {
    console.error('Reviewer name save error:', error);
    res.status(500).json({ error: 'Failed to save the reviewer name' });
  }
});

module.exports = router;
