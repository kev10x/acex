const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const { query, rowsOf, firstRow } = require('../database/connection');
const { requireAuth, requireRoles, normalizeRole } = require('../middleware/auth');
const { extractTextFromDocument } = require('../services/documentExtractService');
const { generateMarking, parseMarkingResponsePayload, parseAiJsonResponse } = require('../services/markingService');
const aiConfig = require('../config/ai-config');
const aiService = require('../services/aiService');
const { diffRevisions } = require('../services/revisionDiffService');
const { attachReviewComments } = require('../services/reviewCommentsService');
const { answerDocumentQuestion } = require('../services/documentChatService');
const { generateEditingCheck, compareEditing, summaryText } = require('../services/editingCheckService');
const { generateImprovementPlan } = require('../services/improvementPlanService');
const addonService = require('../services/addonService');
const { findPhrasePages, reviewAnchorPhrase } = require('../services/pdfAnnotator');
const { sendDocumentPreview } = require('../services/documentPreviewService');
const aiUsage = require('../services/aiUsageService');

const router = express.Router();

const uploadDir = path.resolve(process.env.UPLOAD_DIR || './uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => cb(null, `${uuidv4()}-${file.originalname}`)
});

const upload = multer({
  storage,
  limits: { fileSize: parseInt(process.env.MAX_FILE_SIZE_BYTES || '50000000') },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowed = ['.pdf', '.doc', '.docx', '.txt'];
    if (allowed.includes(ext)) return cb(null, true);
    cb(new Error(`Unsupported file type: ${ext}`));
  }
});

const getInsertId = (result) => {
  if (result?.insertId != null) return result.insertId;
  if (result?.rows?.[0]?.id != null) return result.rows[0].id;
  return null;
};

const parseJson = (value, fallback) => {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch (e) { return fallback; }
};

// Revisions in the same chapter (track) as another: track_id NULL is the whole document.
const sameTrack = (alias, trackId) => (trackId == null
  ? { sql: `${alias}.track_id IS NULL`, params: [] }
  : { sql: `${alias}.track_id = ?`, params: [Number(trackId)] });

// The previous revision's feedback, as numbered comments to check against the changes: its
// detailed review comments (treatise, thesis, dissertation), else its per-criterion feedback.
const previousFeedbackItems = (reviewComments, scores) => {
  const review = Array.isArray(reviewComments) ? reviewComments : [];
  if (review.length) {
    return review.slice(0, 80).map((c) => ({
      id: Number(c.id),
      location: [c.section, c.page ? `p. ${c.page}` : null].filter(Boolean).join(', '),
      comment: String(c.comment || '').slice(0, 300),
      quote: c.quote ? String(c.quote).slice(0, 200) : null
    }));
  }
  return (Array.isArray(scores) ? scores : [])
    .filter((s) => s && s.feedback)
    .slice(0, 30)
    .map((s, index) => ({
      id: index + 1,
      location: s.criterion_name || '',
      comment: String(s.feedback).slice(0, 400),
      quote: null
    }));
};

const COMMENT_STATUSES = new Set(['addressed', 'partly_addressed', 'not_addressed']);

const generateRevisionComparison = async (prevText, currText, prevScores, currScores, rubric, previousItems = []) => {
  const config = aiConfig.getConfig('default');
  let criteria = rubric.criteria;
  if (typeof criteria === 'string') {
    try { criteria = JSON.parse(criteria); } catch (e) { criteria = []; }
  }

  const scoreTable = (Array.isArray(criteria) ? criteria : []).map(c => {
    const name = c.name || '';
    const prev = (prevScores || []).find(s => s.criterion_name === name);
    const curr = (currScores || []).find(s => s.criterion_name === name);
    const prevStr = prev ? `${prev.points_awarded}/${prev.max_points}` : '?/?';
    const currStr = curr ? `${curr.points_awarded}/${curr.max_points}` : '?/?';
    return `  - ${name}: ${prevStr} → ${currStr}`;
  }).join('\n');

  const diff = diffRevisions(prevText, currText);
  const changes = {
    mode: diff.mode,
    stats: diff.stats,
    blocks: diff.blocks,
    truncated: Boolean(diff.truncated)
  };

  let diffSection;
  if (diff.mode === 'identical') {
    diffSection = 'NOTE: The two revisions are identical: no sentences were added, removed or changed.';
  } else if (diff.mode === 'diff') {
    diffSection = `CHANGE STATISTICS (by sentence):
- Sentences added: ${diff.stats.added}
- Sentences removed: ${diff.stats.removed}
- Unchanged: ${diff.stats.unchanged} (${diff.stats.change_density}% of sentences changed)

CHANGES (lines starting with + were added, - were removed, other lines are unchanged context; a changed sentence shows as - then +):

${diff.prompt_text}`;
  } else {
    // Substantially rewritten: the sentence diff is still the best evidence, plus the start of the new text.
    const currExcerpt = String(currText || '').slice(0, 30000);
    diffSection = `NOTE: This revision is substantially rewritten (${diff.stats.change_density}% of sentences changed).

CHANGES (+ added, - removed):
${diff.prompt_text}

START OF THE CURRENT REVISION:
${currExcerpt}`;
  }

  const feedbackSection = previousItems.length
    ? `FEEDBACK GIVEN ON THE PREVIOUS REVISION (check each one against the changes):
${previousItems.map((item) => `${item.id}. ${item.location ? `[${item.location}] ` : ''}${item.comment}${item.quote ? ` (on: "${item.quote}")` : ''}`).join('\n')}
`
    : '';

  const prompt = `You are an academic evaluator comparing two revisions of a student submission.

RUBRIC CRITERIA SCORE CHANGES (previous revision → current revision):
${scoreTable || '  (no criteria data available)'}

${feedbackSection}
${diffSection}

Analyze what changed between these two revisions. Be specific: refer to the actual sentences shown above.${previousItems.length ? `
For EVERY numbered feedback item, decide from the changes whether the student addressed it: "addressed", "partly_addressed" or "not_addressed" (when nothing in the changes deals with it). Give a short note saying which change shows it, or what is still missing.` : ''}

Respond with ONLY this JSON (no markdown, no explanation):
{
  "improved_criteria": [{"criterion": "criterion name", "detail": "what specifically improved and how"}],
  "regressed_criteria": [{"criterion": "criterion name", "detail": "what got worse and why"}],
  "unchanged_criteria": [{"criterion": "criterion name", "detail": "still needs work on this specific issue"}],${previousItems.length ? `
  "previous_feedback": [{"id": 1, "status": "addressed|partly_addressed|not_addressed", "note": "short evidence"}],` : ''}
  "narrative_summary": "2-3 sentence overall summary of the revision quality and progress trajectory",
  "key_improvement": "The single most significant improvement made in this revision",
  "key_remaining_issue": "The most important issue still needing attention"
}`;

  // OpenAI reasoning models spend part of the token limit on hidden reasoning; too small a
  // limit leaves an empty or cut-off reply. Ask for strict JSON, and retry once with more room.
  const ask = (maxTokens) => aiService.createCompletionWithRetry({
    provider: config.provider,
    model: config.model,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.3,
    maxTokens,
    ...(config.provider === 'openai' || config.provider === 'ollama' ? { response_format: { type: 'json_object' } } : {})
  });
  const parseReply = (result) => {
    const content = String(result?.content || '').trim();
    if (!content) throw new Error(`empty reply (finish reason: ${result?.choices?.[0]?.finish_reason || 'unknown'})`);
    const value = parseAiJsonResponse(content).parsed;
    if (!value || typeof value !== 'object') throw new Error('reply is not a JSON object');
    return value;
  };

  let parsed;
  for (const maxTokens of [12000, 24000]) {
    try {
      parsed = parseReply(await ask(maxTokens));
      break;
    } catch (e) {
      console.warn(`Revision comparison could not be read (max ${maxTokens} tokens): ${e.message}`);
    }
  }
  if (!parsed) {
    parsed = {
      improved_criteria: [],
      regressed_criteria: [],
      unchanged_criteria: [],
      narrative_summary: '',
      key_improvement: '',
      key_remaining_issue: '',
      analysis_failed: true
    };
  }

  // Keep the original wording of each feedback item next to its status.
  const statuses = new Map((Array.isArray(parsed.previous_feedback) ? parsed.previous_feedback : [])
    .filter((entry) => entry && COMMENT_STATUSES.has(entry.status))
    .map((entry) => [Number(entry.id), entry]));
  const previousFeedback = previousItems.map((item) => ({
    ...item,
    status: statuses.get(item.id)?.status || null,
    note: statuses.get(item.id)?.note ? String(statuses.get(item.id).note).slice(0, 400) : null
  }));

  return {
    improved_criteria: Array.isArray(parsed.improved_criteria) ? parsed.improved_criteria : [],
    regressed_criteria: Array.isArray(parsed.regressed_criteria) ? parsed.regressed_criteria : [],
    unchanged_criteria: Array.isArray(parsed.unchanged_criteria) ? parsed.unchanged_criteria : [],
    narrative_summary: parsed.narrative_summary || '',
    key_improvement: parsed.key_improvement || '',
    key_remaining_issue: parsed.key_remaining_issue || '',
    previous_feedback: previousFeedback,
    changes,
    ...(parsed.analysis_failed ? { analysis_failed: true } : {})
  };
};

// Best-effort link to a student's own account, matched by display name
// (case-insensitive), preferring a match in the creator's own organisation.
// Returns null if no confident match is found — the series still works
// as free-text-only in that case.
async function findStudentUserId(studentName, requesterOrgId) {
  const name = String(studentName || '').trim();
  if (!name) return null;
  const rows = rowsOf(await query(
    `SELECT id, organisation_id FROM users WHERE role = 'student' AND LOWER(TRIM(name)) = LOWER(?)`,
    [name]
  ));
  if (rows.length === 0) return null;
  if (requesterOrgId != null) {
    const orgMatch = rows.find((r) => r.organisation_id === requesterOrgId);
    if (orgMatch) return orgMatch.id;
  }
  return rows.length === 1 ? rows[0].id : null;
}

// POST /api/revisions — create a new revision series
router.post('/', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    const { name, student_name, rubric_id } = req.body;
    if (!name || !student_name || !rubric_id) {
      return res.status(400).json({ error: 'name, student_name, and rubric_id are required' });
    }

    const rubric = firstRow(await query(
      'SELECT id FROM rubrics WHERE id = ? AND user_id = ?',
      [rubric_id, req.user.id]
    ));
    if (!rubric) return res.status(404).json({ error: 'Rubric not found' });

    const studentUserId = await findStudentUserId(student_name, req.user.organisation_id);

    const isMySQL = process.env.DATABASE_URL?.startsWith('mysql:');
    let seriesId;
    if (isMySQL) {
      const result = await query(
        'INSERT INTO revision_series (user_id, rubric_id, name, student_name, student_user_id) VALUES (?, ?, ?, ?, ?)',
        [req.user.id, rubric_id, name.trim(), student_name.trim(), studentUserId]
      );
      seriesId = getInsertId(result);
    } else {
      const result = await query(
        'INSERT INTO revision_series (user_id, rubric_id, name, student_name, student_user_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [req.user.id, rubric_id, name.trim(), student_name.trim(), studentUserId]
      );
      seriesId = result.rows[0].id;
    }

    const series = firstRow(await query(
      'SELECT rs.*, r.name AS rubric_name, r.total_points FROM revision_series rs JOIN rubrics r ON r.id = rs.rubric_id WHERE rs.id = ?',
      [seriesId]
    ));

    res.json({ success: true, series });
  } catch (err) {
    console.error('Error creating revision series:', err);
    res.status(500).json({ error: err.message });
  }
});

const insertMarkingResult = async ({ isMySQL, assignmentId, series, scoresJson, feedback, totalScore, correctionsJson, languageErrorsJson, userId }) => {
  const result = isMySQL
    ? await query(
      `INSERT INTO marking_results (assignment_id, rubric_id, student_name, scores, feedback, total_score,
        version, is_current, corrections, language_errors, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [assignmentId, series.rubric_id, series.student_name, scoresJson, feedback, totalScore, 1, 1, correctionsJson, languageErrorsJson, userId]
    )
    : await query(
      `INSERT INTO marking_results (assignment_id, rubric_id, student_name, scores, feedback, total_score,
        version, is_current, corrections, language_errors, user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [assignmentId, series.rubric_id, series.student_name, scoresJson, feedback, totalScore, 1, true, correctionsJson, languageErrorsJson, userId]
    );
  return getInsertId(result);
};

// Editing check (language only, no rubric marks): issues by chapter, and which issues from the
// previous revision are still in this one. Returns what to store on the revision.
async function runEditingCheck({ series, seriesId, revisionNumber, trackId = null, assignmentId, extractedText, filePath, originalName, userId, user, isMySQL }) {
  if (!String(extractedText || '').trim()) {
    throw new Error('No text could be read from this document, so it cannot be checked.');
  }
  // The organisation's house style (spelling variety, referencing style), when management set one.
  const houseStyle = await addonService.houseStyleFor(user?.organisation_id);
  const check = await generateEditingCheck({ text: extractedText, houseStyle });
  if (check.parts_checked === 0) throw new Error('The editing check could not be completed. Please retry.');

  // Page numbers for PDFs.
  if (check.issues.length && /\.pdf$/i.test(originalName || '')) {
    try {
      const pages = await findPhrasePages(filePath, check.issues.map((issue) => reviewAnchorPhrase(issue.error_text)));
      for (const issue of check.issues) {
        const page = pages.get(reviewAnchorPhrase(issue.error_text));
        if (page) issue.page = page;
      }
    } catch (e) {
      console.warn('Could not find page numbers for editing issues (non-fatal):', e.message);
    }
  }

  const markingResultId = await insertMarkingResult({
    isMySQL, assignmentId, series, userId,
    scoresJson: '[]',
    feedback: summaryText(check.summary, check.parts_failed),
    totalScore: null,
    correctionsJson: '[]',
    languageErrorsJson: JSON.stringify(check.issues)
  });

  // Compare with the latest earlier revision (an editing check or a full marking, which also lists language errors).
  let comparison = null;
  if (revisionNumber > 1) {
    const track = sameTrack('rv', trackId);
    const previous = firstRow(await query(
      `SELECT rv.revision_number, mr.language_errors
       FROM revision_submissions rv LEFT JOIN marking_results mr ON mr.id = rv.marking_result_id
       WHERE rv.series_id = ? AND rv.revision_number < ? AND rv.marking_result_id IS NOT NULL AND ${track.sql}
       ORDER BY rv.revision_number DESC LIMIT 1`,
      [seriesId, revisionNumber, ...track.params]
    ));
    if (previous) {
      comparison = compareEditing({
        previousIssues: parseJson(previous.language_errors, []) || [],
        previousRevisionNumber: previous.revision_number,
        currentText: extractedText,
        currentIssues: check.issues
      });
    }
  }
  return { markingResultId, progressScore: null, comparison };
}

// Full marking against the rubric, compared with the previous full marking.
// Earlier feedback the student has not (fully) dealt with, from the revision comparison.
const outstandingFeedback = (comparison) => (Array.isArray(comparison?.previous_feedback) ? comparison.previous_feedback : [])
  .filter((item) => item.status === 'not_addressed' || item.status === 'partly_addressed');

// Stored as { rows, generated_at } when ready, or { status: 'generating' | 'failed', ... }.
async function saveImprovementPlan({ markingResultId, text, scores, overallFeedback, reviewComments, corrections, languageIssueCount, comparison, autoRetried = false }) {
  if (!markingResultId) return null;
  try {
    const plan = await generateImprovementPlan({
      text, scores, overallFeedback, reviewComments, corrections, languageIssueCount,
      outstanding: outstandingFeedback(comparison)
    });
    await query('UPDATE marking_results SET improvement_plan = ? WHERE id = ?', [JSON.stringify(plan), markingResultId]);
    return plan;
  } catch (error) {
    const failed = { status: 'failed', error: String(error?.message || 'The improvement plan could not be built.').slice(0, 500), ...(autoRetried ? { auto_retried: true } : {}) };
    await query('UPDATE marking_results SET improvement_plan = ? WHERE id = ?', [JSON.stringify(failed), markingResultId]).catch(() => {});
    throw error;
  }
}

const activePlanJobs = new Map();

// A plan left 'generating' by a job that is no longer running (e.g. after a restart) failed.
const improvementPlanView = (plan, markingResultId) => {
  if (plan?.status === 'generating' && !activePlanJobs.has(Number(markingResultId))) {
    return { status: 'failed', error: 'Building the table was interrupted. Please try again.' };
  }
  return plan || null;
};

async function runFullMarking({ series, seriesId, revisionNumber, trackId = null, assignmentId, extractedText, rubricObj, userId, user, isMySQL }) {
  const markingResult = await generateMarking(extractedText, rubricObj, null, null, null, 'strict', assignmentId);
  // Add-ons of the uploader's organisation (no user recorded: as before the marketplace).
  const allowed = (addonId) => (user ? addonService.addonAllowed(user, addonId) : Promise.resolve(true));

  // Treatise, thesis or dissertation: detailed comments tied to locations (checked on the next revision).
  if (await allowed('thesis_comments')) {
    await attachReviewComments({
      markingResult, text: extractedText, documentType: markingResult.document_type, rubric: rubricObj,
      houseStyle: await addonService.houseStyleFor(user?.organisation_id)
    });
  }

  const totalPoints = parseFloat(series.total_points) || 1;
  const progressScore = Math.min(100, Math.round((markingResult.total_score / totalPoints) * 100 * 10) / 10);

  const markingResultId = await insertMarkingResult({
    isMySQL, assignmentId, series, userId,
    scoresJson: JSON.stringify(markingResult.scores || []),
    feedback: markingResult.overall_feedback,
    totalScore: markingResult.total_score,
    correctionsJson: JSON.stringify(markingResult.corrections || []),
    languageErrorsJson: JSON.stringify(markingResult.language_errors || [])
  });
  if (markingResult.review_comments?.length && markingResultId) {
    await query('UPDATE marking_results SET review_comments = ? WHERE id = ?', [JSON.stringify(markingResult.review_comments), markingResultId]);
  }
  if (markingResult.chapter_assessment && markingResultId) {
    await query('UPDATE marking_results SET chapter_assessment = ? WHERE id = ?', [JSON.stringify(markingResult.chapter_assessment), markingResultId])
      .catch((e) => console.warn('Could not save the chapter checklist (non-fatal):', e.message));
  }

  let comparison = null;
  if (revisionNumber > 1) {
    try {
      const track = sameTrack('rs', trackId);
      const prevRevision = firstRow(await query(
        `SELECT rs.*, a.extracted_text, mr.scores AS prev_scores, mr.review_comments AS prev_review_comments
         FROM revision_submissions rs
         JOIN assignments a ON a.id = rs.assignment_id
         LEFT JOIN marking_results mr ON mr.id = rs.marking_result_id
         WHERE rs.series_id = ? AND rs.revision_number < ? AND rs.marking_result_id IS NOT NULL
           AND COALESCE(rs.check_type, 'full') = 'full' AND ${track.sql}
         ORDER BY rs.revision_number DESC LIMIT 1`,
        [seriesId, revisionNumber, ...track.params]
      ));
      if (prevRevision) {
        const prevScores = parseJson(prevRevision.prev_scores, []) || [];
        comparison = await generateRevisionComparison(
          prevRevision.extracted_text || '',
          extractedText,
          prevScores,
          markingResult.scores,
          rubricObj,
          previousFeedbackItems(parseJson(prevRevision.prev_review_comments, []), prevScores)
        );
      }
    } catch (e) {
      console.warn('Comparison generation failed:', e.message);
    }
  }
  // "Improvements to be made" table (non-fatal: it can be generated later from the tracker).
  if (await allowed('improvement_table')) await saveImprovementPlan({
    markingResultId,
    text: extractedText,
    scores: markingResult.scores || [],
    overallFeedback: markingResult.overall_feedback,
    reviewComments: markingResult.review_comments || [],
    corrections: markingResult.corrections || [],
    languageIssueCount: (markingResult.language_errors || []).length,
    comparison
  }).catch((e) => console.warn('Improvement plan failed (non-fatal):', e.message));

  return { markingResultId, progressScore, comparison };
}

// Background processing of an uploaded revision. Marking a long document takes minutes, longer
// than a web proxy waits, so the upload request returns at once and the revision moves from
// 'processing' to 'completed' or 'failed' (with the reason); the tracker refreshes until done.
const activeRevisionJobs = new Map();

async function processRevision({ revisionId, seriesId, revisionNumber, assignmentId, filePath, originalName, checkType, userId, user = null }) {
  const isMySQL = process.env.DATABASE_URL?.startsWith('mysql:');
  try {
    const series = firstRow(await query(
      'SELECT rs.*, r.criteria, r.total_points, r.name AS rubric_name FROM revision_series rs JOIN rubrics r ON r.id = rs.rubric_id WHERE rs.id = ?',
      [seriesId]
    ));
    if (!series) throw new Error('The revision series no longer exists.');
    const trackId = firstRow(await query('SELECT track_id FROM revision_submissions WHERE id = ?', [revisionId]))?.track_id ?? null;

    let extractedText = '';
    try {
      extractedText = await extractTextFromDocument(filePath, originalName);
      await query('UPDATE assignments SET extracted_text = ?, status = ? WHERE id = ?', [extractedText, 'completed', assignmentId]);
    } catch (e) {
      console.warn('Text extraction failed:', e.message);
      await query('UPDATE assignments SET status = ? WHERE id = ?', ['completed', assignmentId]);
    }

    const context = { series, seriesId, revisionNumber, trackId, assignmentId, extractedText, filePath, originalName, userId, user, isMySQL };
    let outcome;
    if (checkType === 'editing') {
      outcome = await runEditingCheck(context);
    } else {
      const rubricRow = firstRow(await query('SELECT * FROM rubrics WHERE id = ?', [series.rubric_id]));
      if (!rubricRow) throw new Error('The rubric for this series no longer exists.');
      outcome = await runFullMarking({ ...context, rubricObj: { ...rubricRow, criteria: parseJson(rubricRow.criteria, rubricRow.criteria) } });
    }

    await query(
      `UPDATE revision_submissions SET marking_result_id = ?, progress_score = ?, comparison_json = ?, status = ?, error_message = ? WHERE id = ?`,
      [outcome.markingResultId, outcome.progressScore, outcome.comparison ? JSON.stringify(outcome.comparison) : null, 'completed', null, revisionId]
    );
  } catch (error) {
    console.error(`Revision ${revisionId} (${checkType}) failed:`, error);
    const message = String(error?.message || 'Processing failed').slice(0, 1000);
    await query('UPDATE revision_submissions SET status = ?, error_message = ? WHERE id = ?', ['failed', message, revisionId])
      .catch((e) => console.error('Could not record the revision failure:', e.message));
  }
}

const startRevisionJob = (job) => {
  const promise = processRevision(job).finally(() => activeRevisionJobs.delete(job.revisionId));
  activeRevisionJobs.set(job.revisionId, promise);
  return promise;
};

// POST /api/revisions/:id/upload — save a new revision and start marking or the editing check.
router.post('/:id/upload', requireAuth, requireRoles(['management', 'lecturer']), upload.single('file'), async (req, res) => {
  const file = req.file;
  try {
    const seriesId = parseInt(req.params.id);
    if (!seriesId) return res.status(400).json({ error: 'Invalid series id' });

    const series = firstRow(await query(
      'SELECT rs.id FROM revision_series rs WHERE rs.id = ? AND rs.user_id = ?',
      [seriesId, req.user.id]
    ));
    if (!series) {
      if (file) fs.unlink(file.path, () => {});
      return res.status(404).json({ error: 'Revision series not found' });
    }
    if (!file) return res.status(400).json({ error: 'No file uploaded' });

    // Numbers stay unique in the series after a revision is deleted (MAX, not COUNT).
    const maxResult = firstRow(await query('SELECT MAX(revision_number) AS max_number FROM revision_submissions WHERE series_id = ?', [seriesId]));
    const revisionNumber = (parseInt(maxResult?.max_number || 0, 10) || 0) + 1;
    // The chapter this draft belongs to (none: the whole document).
    let trackId = null;
    if (req.body?.track_id != null && req.body.track_id !== '') {
      const track = firstRow(await query('SELECT id FROM revision_tracks WHERE id = ? AND series_id = ?', [parseInt(req.body.track_id, 10), seriesId]));
      if (!track) {
        fs.unlink(file.path, () => {});
        return res.status(404).json({ error: 'Chapter not found' });
      }
      trackId = Number(track.id);
    }
    const checkType = req.body?.check_type === 'editing' ? 'editing' : 'full';
    if (checkType === 'editing' && !(await addonService.addonAllowed(req.user, 'editing_check'))) {
      fs.unlink(file.path, () => {});
      return res.status(403).json(addonService.addonMissingError('editing_check'));
    }

    const isMySQL = process.env.DATABASE_URL?.startsWith('mysql:');
    const assignResult = isMySQL
      ? await query(
        'INSERT INTO assignments (filename, file_path, file_size, status, user_id) VALUES (?, ?, ?, ?, ?)',
        [file.originalname, file.path, file.size, 'processing', req.user.id]
      )
      : await query(
        'INSERT INTO assignments (filename, file_path, file_size, status, user_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [file.originalname, file.path, file.size, 'processing', req.user.id]
      );
    const assignmentId = getInsertId(assignResult);

    const rvResult = isMySQL
      ? await query(
        `INSERT INTO revision_submissions (series_id, revision_number, assignment_id, marking_result_id,
          progress_score, comparison_json, check_type, status, track_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [seriesId, revisionNumber, assignmentId, null, null, null, checkType, 'processing', trackId]
      )
      : await query(
        `INSERT INTO revision_submissions (series_id, revision_number, assignment_id, marking_result_id,
          progress_score, comparison_json, check_type, status, track_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [seriesId, revisionNumber, assignmentId, null, null, null, checkType, 'processing', trackId]
      );
    const revisionId = getInsertId(rvResult);

    startRevisionJob({
      revisionId, seriesId, revisionNumber, assignmentId,
      filePath: file.path, originalName: file.originalname, checkType, userId: req.user.id, user: req.user
    });

    res.status(202).json({
      success: true,
      status: 'processing',
      check_type: checkType,
      revision_number: revisionNumber,
      track_id: trackId,
      revision_submission_id: revisionId
    });
  } catch (err) {
    if (file) fs.unlink(file.path, () => {});
    console.error('Error uploading revision:', err);
    res.status(500).json({ error: err.message });
  }
});

// Build a revision's improvement table in the background (one long AI call can outlast the web
// proxy); the tracker refreshes. `revision` has the marked revision's text and marking.
async function startImprovementPlanJob(markingResultId, revision, { autoRetried = false } = {}) {
  const generating = { status: 'generating', started_at: new Date().toISOString(), ...(autoRetried ? { auto_retried: true } : {}) };
  await query('UPDATE marking_results SET improvement_plan = ? WHERE id = ?', [JSON.stringify(generating), markingResultId]);
  const job = saveImprovementPlan({
    markingResultId,
    text: revision.extracted_text || '',
    scores: parseJson(revision.scores, []) || [],
    overallFeedback: revision.feedback || '',
    reviewComments: parseJson(revision.review_comments, []) || [],
    corrections: parseJson(revision.corrections, []) || [],
    languageIssueCount: (parseJson(revision.language_errors, []) || []).length,
    comparison: parseJson(revision.comparison_json, null),
    autoRetried
  })
    .catch((e) => console.warn('Improvement plan failed:', e.message))
    .finally(() => activePlanJobs.delete(markingResultId));
  activePlanJobs.set(markingResultId, job);
  return generating;
}

// POST /api/revisions/:id/revisions/:number/improvements — (re)build the "Improvements to be
// made" table for a marked revision (e.g. one marked before the table existed).
router.post('/:id/revisions/:number/improvements', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    if (!(await addonService.addonAllowed(req.user, 'improvement_table'))) return res.status(403).json(addonService.addonMissingError('improvement_table'));
    const seriesId = parseInt(req.params.id, 10);
    const number = parseInt(req.params.number, 10);
    const series = firstRow(await query('SELECT id FROM revision_series WHERE id = ? AND user_id = ?', [seriesId, req.user.id]));
    if (!series) return res.status(404).json({ error: 'Series not found' });
    const revision = firstRow(await query(
      `SELECT rv.marking_result_id, rv.check_type, rv.comparison_json, a.extracted_text,
              mr.scores, mr.feedback, mr.review_comments, mr.corrections, mr.language_errors
       FROM revision_submissions rv
       JOIN assignments a ON a.id = rv.assignment_id
       LEFT JOIN marking_results mr ON mr.id = rv.marking_result_id
       WHERE rv.series_id = ? AND rv.revision_number = ?`,
      [seriesId, number]
    ));
    if (!revision || !revision.marking_result_id) return res.status(404).json({ error: 'Marked revision not found' });
    if (revision.check_type === 'editing') {
      return res.status(400).json({ error: 'An editing check has no rubric marking; its issues are already listed by chapter.' });
    }
    const markingResultId = Number(revision.marking_result_id);
    if (activePlanJobs.has(markingResultId)) return res.status(409).json({ error: 'The table is already being built' });
    const generating = await startImprovementPlanJob(markingResultId, revision);
    res.status(202).json({ success: true, improvement_plan: generating });
  } catch (error) {
    console.error('Improvement plan error:', error);
    res.status(500).json({ error: 'Could not start building the improvement plan' });
  }
});

// POST /api/revisions/:id/revisions/:number/retry — run a failed (or interrupted) revision again
// from its stored file.
router.post('/:id/revisions/:number/retry', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    const seriesId = parseInt(req.params.id, 10);
    const number = parseInt(req.params.number, 10);
    const series = firstRow(await query('SELECT id FROM revision_series WHERE id = ? AND user_id = ?', [seriesId, req.user.id]));
    if (!series) return res.status(404).json({ error: 'Series not found' });
    const revision = firstRow(await query(
      `SELECT rv.id, rv.revision_number, rv.assignment_id, rv.check_type, rv.status, a.file_path, a.filename
       FROM revision_submissions rv JOIN assignments a ON a.id = rv.assignment_id
       WHERE rv.series_id = ? AND rv.revision_number = ?`,
      [seriesId, number]
    ));
    if (!revision) return res.status(404).json({ error: 'Revision not found' });
    if (activeRevisionJobs.has(revision.id)) return res.status(409).json({ error: 'This revision is still being processed' });
    if (revision.status === 'completed') return res.status(409).json({ error: 'This revision has already been processed' });
    if (!revision.file_path || !fs.existsSync(revision.file_path)) {
      return res.status(410).json({ error: 'The uploaded file is no longer on the server. Please upload it again.' });
    }

    await query('UPDATE revision_submissions SET status = ?, error_message = ? WHERE id = ?', ['processing', null, revision.id]);
    startRevisionJob({
      revisionId: revision.id, seriesId, revisionNumber: revision.revision_number, assignmentId: revision.assignment_id,
      filePath: revision.file_path, originalName: revision.filename,
      checkType: revision.check_type === 'editing' ? 'editing' : 'full', userId: req.user.id, user: req.user
    });
    res.status(202).json({ success: true, status: 'processing' });
  } catch (error) {
    console.error('Revision retry error:', error);
    res.status(500).json({ error: 'Failed to restart processing' });
  }
});

// A revision still 'processing' with no job running here (e.g. the server restarted) was interrupted.
const revisionStatus = (row) => {
  const status = row.status || 'completed';
  if (status === 'processing' && !activeRevisionJobs.has(row.id)) {
    return { status: 'failed', error_message: 'Processing was interrupted (the server may have restarted). Use Retry to run it again.' };
  }
  return { status, error_message: status === 'failed' ? (row.error_message || 'Processing failed.') : null };
};

// GET /api/revisions — list revision series. Staff see series they created;
// students see only series linked to their own account (their own uploads).
router.get('/', requireAuth, async (req, res) => {
  try {
    const isStudent = normalizeRole(req.user.role) === 'student';
    const whereClause = isStudent ? 'rs.student_user_id = ?' : 'rs.user_id = ?';
    const rows = rowsOf(await query(
      `SELECT rs.id, rs.name, rs.student_name, rs.created_at,
              r.id AS rubric_id, r.name AS rubric_name, r.total_points,
              COUNT(rv.id) AS revision_count,
              MAX(rv.progress_score) AS latest_progress,
              MAX(rv.uploaded_at) AS last_uploaded
       FROM revision_series rs
       JOIN rubrics r ON r.id = rs.rubric_id
       LEFT JOIN revision_submissions rv ON rv.series_id = rs.id
       WHERE ${whereClause}
       GROUP BY rs.id, rs.name, rs.student_name, rs.created_at, r.id, r.name, r.total_points
       ORDER BY MAX(rv.uploaded_at) DESC, rs.created_at DESC`,
      [req.user.id]
    ));

    // Group by student name
    const byStudent = {};
    for (const row of rows) {
      const key = row.student_name;
      if (!byStudent[key]) byStudent[key] = [];
      byStudent[key].push({
        id: row.id,
        name: row.name,
        rubric_id: row.rubric_id,
        rubric_name: row.rubric_name,
        total_points: row.total_points,
        revision_count: parseInt(row.revision_count || 0),
        latest_progress: parseFloat(row.latest_progress || 0),
        last_uploaded: row.last_uploaded,
        created_at: row.created_at
      });
    }

    res.json({ series: rows, by_student: byStudent });
  } catch (err) {
    console.error('Error listing revision series:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/revisions/:id/revisions/:number/document — preview of an uploaded draft (a PDF inline,
// other documents as text). Staff see their own series; students the series linked to them.
router.get('/:id/revisions/:number/document', requireAuth, async (req, res) => {
  try {
    const isStudent = normalizeRole(req.user.role) === 'student';
    const series = firstRow(await query(
      `SELECT id FROM revision_series WHERE id = ? AND ${isStudent ? 'student_user_id' : 'user_id'} = ?`,
      [parseInt(req.params.id, 10), req.user.id]
    ));
    if (!series) return res.status(404).json({ error: 'Series not found' });
    const revision = firstRow(await query(
      `SELECT a.filename, a.file_path, a.extracted_text
       FROM revision_submissions rv JOIN assignments a ON a.id = rv.assignment_id
       WHERE rv.series_id = ? AND rv.revision_number = ?`,
      [series.id, parseInt(req.params.number, 10)]
    ));
    if (!revision) return res.status(404).json({ error: 'Revision not found' });
    return await sendDocumentPreview(res, {
      filePath: revision.file_path,
      filename: revision.filename,
      extractedText: revision.extracted_text,
      extract: extractTextFromDocument
    });
  } catch (error) {
    console.error('Revision document preview error:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to load the document preview' });
  }
});

// GET /api/revisions/:id — get full detail for a single series.
// Staff can view series they created; students can view series linked to
// their own account (read-only — enforced client-side and by the
// staff-only create/upload/delete routes above).
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const seriesId = parseInt(req.params.id);
    const isStudent = normalizeRole(req.user.role) === 'student';
    const whereClause = isStudent ? 'rs.id = ? AND rs.student_user_id = ?' : 'rs.id = ? AND rs.user_id = ?';
    const series = firstRow(await query(
      `SELECT rs.*, r.name AS rubric_name, r.total_points, r.criteria
       FROM revision_series rs JOIN rubrics r ON r.id = rs.rubric_id
       WHERE ${whereClause}`,
      [seriesId, req.user.id]
    ));
    if (!series) return res.status(404).json({ error: 'Series not found' });

    const revisions = rowsOf(await query(
      `SELECT rv.id, rv.revision_number, rv.progress_score, rv.comparison_json, rv.uploaded_at, rv.check_type, rv.marking_result_id,
              rv.status, rv.error_message, rv.track_id,
              mr.scores, mr.feedback AS overall_feedback, mr.total_score, mr.corrections, mr.review_comments,
              mr.language_errors, mr.improvement_plan, mr.chapter_assessment,
              a.filename, a.file_path
       FROM revision_submissions rv
       JOIN assignments a ON a.id = rv.assignment_id
       LEFT JOIN marking_results mr ON mr.id = rv.marking_result_id
       WHERE rv.series_id = ?
       ORDER BY rv.revision_number ASC`,
      [seriesId]
    ));

    const tracks = rowsOf(await query(
      'SELECT id, name, position FROM revision_tracks WHERE series_id = ? ORDER BY position ASC, id ASC',
      [seriesId]
    )).map((t) => ({ id: Number(t.id), name: t.name, position: Number(t.position || 0) }));
    // Drafts are numbered within their chapter (1, 2, ...).
    const draftCounts = new Map();
    const draftNumber = (trackId) => {
      const key = trackId == null ? 'whole' : Number(trackId);
      draftCounts.set(key, (draftCounts.get(key) || 0) + 1);
      return draftCounts.get(key);
    };

    const parsedRevisions = revisions.map(r => {
      let scores = r.scores;
      if (typeof scores === 'string') { try { scores = JSON.parse(scores); } catch (e) { scores = []; } }
      let corrections = r.corrections;
      if (typeof corrections === 'string') { try { corrections = JSON.parse(corrections); } catch (e) { corrections = []; } }
      let comparison = r.comparison_json;
      if (typeof comparison === 'string') { try { comparison = JSON.parse(comparison); } catch (e) { comparison = null; } }

      return {
        id: r.id,
        revision_number: r.revision_number,
        track_id: r.track_id == null ? null : Number(r.track_id),
        draft_number: draftNumber(r.track_id),
        check_type: r.check_type === 'editing' ? 'editing' : 'full',
        ...revisionStatus(r),
        progress_score: r.progress_score == null ? null : parseFloat(r.progress_score),
        overall_feedback: r.overall_feedback,
        total_score: r.total_score == null ? null : parseFloat(r.total_score),
        language_errors: parseJson(r.language_errors, []) || [],
        scores: scores || [],
        corrections: corrections || [],
        review_comments: parseJson(r.review_comments, null),
        improvement_plan: improvementPlanView(parseJson(r.improvement_plan, null), r.marking_result_id),
        chapter_assessment: parseJson(r.chapter_assessment, null),
        comparison,
        filename: r.filename,
        uploaded_at: r.uploaded_at
      };
    });

    let criteria = series.criteria;
    if (typeof criteria === 'string') { try { criteria = JSON.parse(criteria); } catch (e) { criteria = []; } }

    res.json({
      series: {
        id: series.id,
        name: series.name,
        student_name: series.student_name,
        student_linked: series.student_user_id != null,
        rubric_id: series.rubric_id,
        rubric_name: series.rubric_name,
        total_points: series.total_points,
        criteria,
        created_at: series.created_at
      },
      tracks,
      revisions: parsedRevisions
    });
  } catch (err) {
    console.error('Error fetching revision series:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/revisions/:id/revisions/:number/compare — compare a revision with the one before it
// again (e.g. when the comparison failed), using the stored texts and marks.
router.post('/:id/revisions/:number/compare', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    const seriesId = parseInt(req.params.id, 10);
    const number = parseInt(req.params.number, 10);
    const series = firstRow(await query(
      `SELECT rs.*, r.criteria
       FROM revision_series rs JOIN rubrics r ON r.id = rs.rubric_id
       WHERE rs.id = ? AND rs.user_id = ?`,
      [seriesId, req.user.id]
    ));
    if (!series) return res.status(404).json({ error: 'Series not found' });
    if (!Number.isFinite(number) || number < 1) return res.status(400).json({ error: 'Invalid revision' });

    const columns = `rv.id, rv.revision_number, rv.check_type, rv.track_id, a.extracted_text, mr.scores, mr.review_comments, mr.language_errors
       FROM revision_submissions rv
       JOIN assignments a ON a.id = rv.assignment_id
       LEFT JOIN marking_results mr ON mr.id = rv.marking_result_id`;
    const current = firstRow(await query(`SELECT ${columns} WHERE rv.series_id = ? AND rv.revision_number = ?`, [seriesId, number]));
    if (!current) return res.status(404).json({ error: 'Revision not found' });
    const editing = current.check_type === 'editing';
    // An editing check is compared with the revision before it; a full marking with the previous full
    // marking; both within the same chapter.
    const track = sameTrack('rv', current.track_id);
    const previous = firstRow(await query(
      `SELECT ${columns} WHERE rv.series_id = ? AND rv.revision_number < ? AND ${track.sql}${editing ? '' : " AND COALESCE(rv.check_type, 'full') = 'full'"}
       ORDER BY rv.revision_number DESC LIMIT 1`,
      [seriesId, number, ...track.params]
    ));
    if (!previous) return res.status(404).json({ error: 'There is no earlier revision to compare with' });

    let comparison;
    if (editing) {
      comparison = compareEditing({
        previousIssues: parseJson(previous.language_errors, []) || [],
        previousRevisionNumber: previous.revision_number,
        currentText: current.extracted_text || '',
        currentIssues: parseJson(current.language_errors, []) || []
      });
    } else {
      const prevScores = parseJson(previous.scores, []) || [];
      comparison = await generateRevisionComparison(
        previous.extracted_text || '',
        current.extracted_text || '',
        prevScores,
        parseJson(current.scores, []) || [],
        { criteria: parseJson(series.criteria, []) },
        previousFeedbackItems(parseJson(previous.review_comments, []), prevScores)
      );
    }
    await query('UPDATE revision_submissions SET comparison_json = ? WHERE id = ?', [JSON.stringify(comparison), current.id]);
    res.json({ success: true, comparison });
  } catch (error) {
    console.error('Revision re-compare error:', error);
    res.status(500).json({ error: 'Failed to compare the revisions' });
  }
});

// POST /api/revisions/:id/chat — lecturer questions about one revision: its text, its marking,
// the changes from the previous revision and whether earlier feedback was addressed.
router.post('/:id/chat', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    if (!(await addonService.addonAllowed(req.user, 'document_chat'))) return res.status(403).json(addonService.addonMissingError('document_chat'));
    const seriesId = parseInt(req.params.id, 10);
    const series = firstRow(await query(
      `SELECT rs.*, r.name AS rubric_name, r.total_points
       FROM revision_series rs JOIN rubrics r ON r.id = rs.rubric_id
       WHERE rs.id = ? AND rs.user_id = ?`,
      [seriesId, req.user.id]
    ));
    if (!series) return res.status(404).json({ error: 'Series not found' });

    const revisionNumber = parseInt(req.body?.revision_number, 10);
    const revision = firstRow(await query(
      `SELECT rv.revision_number, rv.comparison_json, rv.check_type, a.filename, a.extracted_text,
              mr.scores, mr.feedback, mr.total_score, mr.corrections, mr.review_comments, mr.language_errors
       FROM revision_submissions rv
       JOIN assignments a ON a.id = rv.assignment_id
       LEFT JOIN marking_results mr ON mr.id = rv.marking_result_id
       WHERE rv.series_id = ?${Number.isFinite(revisionNumber) ? ' AND rv.revision_number = ?' : ' AND rv.marking_result_id IS NOT NULL'}
       ORDER BY rv.revision_number DESC LIMIT 1`,
      Number.isFinite(revisionNumber) ? [seriesId, revisionNumber] : [seriesId]
    ));
    if (!revision) return res.status(404).json({ error: 'Revision not found' });

    const { answer, context } = await answerDocumentQuestion({
      question: req.body?.question,
      history: req.body?.history,
      documentText: revision.extracted_text || '',
      filename: revision.filename,
      marking: {
        rubricName: series.rubric_name,
        totalScore: revision.total_score,
        maxPoints: series.total_points,
        overallFeedback: revision.feedback,
        scores: parseJson(revision.scores, []),
        reviewComments: parseJson(revision.review_comments, []) || [],
        corrections: parseJson(revision.corrections, []) || [],
        languageErrors: parseJson(revision.language_errors, []) || [],
        editingOnly: revision.check_type === 'editing'
      },
      revision: { number: revision.revision_number, comparison: parseJson(revision.comparison_json, null) }
    });
    res.json({ answer, context, revision_number: revision.revision_number });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    console.error('Revision chat error:', error);
    res.status(500).json({ error: 'Failed to answer the question' });
  }
});

// POST /api/revisions/:id/update — edit a series: name, student (and the link to the student's
// account, matched by name), and the rubric used for future revisions.
router.post('/:id/update', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    const seriesId = parseInt(req.params.id, 10);
    const series = firstRow(await query('SELECT * FROM revision_series WHERE id = ? AND user_id = ?', [seriesId, req.user.id]));
    if (!series) return res.status(404).json({ error: 'Series not found' });

    const name = req.body?.name === undefined ? series.name : String(req.body.name || '').trim().slice(0, 255);
    const studentName = req.body?.student_name === undefined ? series.student_name : String(req.body.student_name || '').trim().slice(0, 255);
    if (!name || !studentName) return res.status(400).json({ error: 'The series name and student name are required' });

    let rubricId = Number(series.rubric_id);
    if (req.body?.rubric_id !== undefined && Number(req.body.rubric_id) !== rubricId) {
      const rubric = firstRow(await query('SELECT id FROM rubrics WHERE id = ? AND user_id = ?', [parseInt(req.body.rubric_id, 10), req.user.id]));
      if (!rubric) return res.status(404).json({ error: 'Rubric not found' });
      rubricId = Number(rubric.id);
    }

    // Link to the student's account: re-matched by (new) name, or removed.
    let studentUserId = series.student_user_id ?? null;
    if (req.body?.link_student === false) studentUserId = null;
    else if (req.body?.link_student === true || studentName !== series.student_name) {
      studentUserId = await findStudentUserId(studentName, req.user.organisation_id);
    }

    await query(
      'UPDATE revision_series SET name = ?, student_name = ?, rubric_id = ?, student_user_id = ? WHERE id = ?',
      [name, studentName, rubricId, studentUserId, seriesId]
    );
    res.json({
      success: true,
      series: { id: seriesId, name, student_name: studentName, rubric_id: rubricId, student_linked: studentUserId != null },
      link_requested: req.body?.link_student === true,
      link_found: studentUserId != null
    });
  } catch (error) {
    console.error('Revision series update error:', error);
    res.status(500).json({ error: 'Failed to update the series' });
  }
});

// Delete one revision: its marking, its uploaded document and file. The next draft in the same
// chapter loses its comparison (it was with this one) and can be compared again.
async function deleteRevisionRow(row) {
  await query('DELETE FROM revision_submissions WHERE id = ?', [row.id]);
  if (row.marking_result_id) await query('DELETE FROM marking_results WHERE id = ?', [row.marking_result_id]).catch((e) => console.warn('Could not delete marking result:', e.message));
  await query('DELETE FROM assignments WHERE id = ?', [row.assignment_id]).catch((e) => console.warn('Could not delete revision document:', e.message));
  if (row.file_path) fs.unlink(row.file_path, () => {});
}

// POST /api/revisions/:id/revisions/:number/delete — delete one revision (e.g. a wrong upload).
router.post('/:id/revisions/:number/delete', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    const seriesId = parseInt(req.params.id, 10);
    const number = parseInt(req.params.number, 10);
    const series = firstRow(await query('SELECT id FROM revision_series WHERE id = ? AND user_id = ?', [seriesId, req.user.id]));
    if (!series) return res.status(404).json({ error: 'Series not found' });
    const row = firstRow(await query(
      `SELECT rv.id, rv.revision_number, rv.track_id, rv.marking_result_id, rv.assignment_id, a.file_path
       FROM revision_submissions rv JOIN assignments a ON a.id = rv.assignment_id
       WHERE rv.series_id = ? AND rv.revision_number = ?`,
      [seriesId, number]
    ));
    if (!row) return res.status(404).json({ error: 'Revision not found' });
    if (activeRevisionJobs.has(row.id)) return res.status(409).json({ error: 'This revision is still being processed. Delete it when it has finished.' });

    const track = sameTrack('rv', row.track_id);
    const next = firstRow(await query(
      `SELECT rv.id FROM revision_submissions rv WHERE rv.series_id = ? AND rv.revision_number > ? AND ${track.sql}
       ORDER BY rv.revision_number ASC LIMIT 1`,
      [seriesId, number, ...track.params]
    ));
    await deleteRevisionRow(row);
    if (next) await query('UPDATE revision_submissions SET comparison_json = NULL WHERE id = ?', [next.id]);
    res.json({ success: true, deleted: number, comparison_cleared: next ? Number(next.id) : null });
  } catch (error) {
    console.error('Revision delete error:', error);
    res.status(500).json({ error: 'Failed to delete the revision' });
  }
});

// Chapters: assess a document chapter by chapter, each chapter with its own drafts.
const cleanTrackName = (value) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 160);

// POST /api/revisions/:id/tracks — add a chapter
router.post('/:id/tracks', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    const series = firstRow(await query('SELECT id FROM revision_series WHERE id = ? AND user_id = ?', [parseInt(req.params.id, 10), req.user.id]));
    if (!series) return res.status(404).json({ error: 'Series not found' });
    const name = cleanTrackName(req.body?.name);
    if (!name) return res.status(400).json({ error: 'Give the chapter a name' });
    const existing = rowsOf(await query('SELECT id, name, position FROM revision_tracks WHERE series_id = ?', [series.id]));
    if (existing.some((t) => String(t.name).toLowerCase() === name.toLowerCase())) return res.status(409).json({ error: 'There is already a chapter with that name' });
    if (existing.length >= 50) return res.status(400).json({ error: 'A series can have at most 50 chapters' });
    const position = existing.reduce((max, t) => Math.max(max, Number(t.position || 0)), 0) + 1;
    const isMySQL = process.env.DATABASE_URL?.startsWith('mysql:');
    const result = await query(
      `INSERT INTO revision_tracks (series_id, name, position) VALUES (?, ?, ?)${isMySQL ? '' : ' RETURNING id'}`,
      [series.id, name, position]
    );
    res.status(201).json({ success: true, track: { id: Number(getInsertId(result)), name, position } });
  } catch (error) {
    console.error('Chapter create error:', error);
    res.status(500).json({ error: 'Failed to add the chapter' });
  }
});

// POST /api/revisions/:id/tracks/:trackId/update — rename a chapter
router.post('/:id/tracks/:trackId/update', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    const series = firstRow(await query('SELECT id FROM revision_series WHERE id = ? AND user_id = ?', [parseInt(req.params.id, 10), req.user.id]));
    if (!series) return res.status(404).json({ error: 'Series not found' });
    const trackId = parseInt(req.params.trackId, 10);
    const track = firstRow(await query('SELECT id FROM revision_tracks WHERE id = ? AND series_id = ?', [trackId, series.id]));
    if (!track) return res.status(404).json({ error: 'Chapter not found' });
    const name = cleanTrackName(req.body?.name);
    if (!name) return res.status(400).json({ error: 'Give the chapter a name' });
    const clash = rowsOf(await query('SELECT id, name FROM revision_tracks WHERE series_id = ? AND id <> ?', [series.id, trackId]))
      .some((t) => String(t.name).toLowerCase() === name.toLowerCase());
    if (clash) return res.status(409).json({ error: 'There is already a chapter with that name' });
    await query('UPDATE revision_tracks SET name = ? WHERE id = ?', [name, trackId]);
    res.json({ success: true, track: { id: trackId, name } });
  } catch (error) {
    console.error('Chapter rename error:', error);
    res.status(500).json({ error: 'Failed to rename the chapter' });
  }
});

// POST /api/revisions/:id/tracks/:trackId/delete — delete a chapter and its drafts
router.post('/:id/tracks/:trackId/delete', requireAuth, requireRoles(['management', 'lecturer']), async (req, res) => {
  try {
    const series = firstRow(await query('SELECT id FROM revision_series WHERE id = ? AND user_id = ?', [parseInt(req.params.id, 10), req.user.id]));
    if (!series) return res.status(404).json({ error: 'Series not found' });
    const trackId = parseInt(req.params.trackId, 10);
    const track = firstRow(await query('SELECT id FROM revision_tracks WHERE id = ? AND series_id = ?', [trackId, series.id]));
    if (!track) return res.status(404).json({ error: 'Chapter not found' });
    const rows = rowsOf(await query(
      `SELECT rv.id, rv.marking_result_id, rv.assignment_id, a.file_path
       FROM revision_submissions rv JOIN assignments a ON a.id = rv.assignment_id
       WHERE rv.series_id = ? AND rv.track_id = ?`,
      [series.id, trackId]
    ));
    if (rows.some((row) => activeRevisionJobs.has(row.id))) return res.status(409).json({ error: 'A draft in this chapter is still being processed. Delete it when it has finished.' });
    for (const row of rows) await deleteRevisionRow(row);
    await query('DELETE FROM revision_tracks WHERE id = ?', [trackId]);
    res.json({ success: true, deleted_revisions: rows.length });
  } catch (error) {
    console.error('Chapter delete error:', error);
    res.status(500).json({ error: 'Failed to delete the chapter' });
  }
});

// Delete a series and all its revisions (POST for proxies that block DELETE).
const deleteSeries = async (req, res) => {
  try {
    const seriesId = parseInt(req.params.id);
    const series = firstRow(await query(
      'SELECT id FROM revision_series WHERE id = ? AND user_id = ?',
      [seriesId, req.user.id]
    ));
    if (!series) return res.status(404).json({ error: 'Series not found' });

    // Cascade deletes revision_submissions and related assignments
    await query('DELETE FROM revision_series WHERE id = ?', [seriesId]);
    res.json({ success: true });
  } catch (err) {
    console.error('Error deleting revision series:', err);
    res.status(500).json({ error: err.message });
  }
};
router.delete('/:id', requireAuth, requireRoles(['management', 'lecturer']), deleteSeries);
router.post('/:id/delete', requireAuth, requireRoles(['management', 'lecturer']), deleteSeries);

// ---------------------------------------------------------------------------
// Self-healing (run by the add-on health checks): work left behind by a restart is released,
// and work that failed for a passing reason (rate limits, timeouts, an AI hiccup) is retried
// automatically once. What keeps failing after that is reported to management.
// ---------------------------------------------------------------------------

// Failures a retry cannot fix (the lecturer has to act).
const PERMANENT_FAILURE = /no text could be read|no longer exists|not added for your organisation|unsupported file|no longer on the server/i;
const STUCK_MINUTES = 180;
const RETRY_WINDOW_DAYS = 7;
const PLAN_STUCK_MINUTES = 60;

async function healRevisions(organisationId) {
  const since = new Date(Date.now() - RETRY_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const stuckBefore = new Date(Date.now() - STUCK_MINUTES * 60 * 1000);
  const rows = rowsOf(await query(
    `SELECT rv.id, rv.series_id, rv.revision_number, rv.assignment_id, rv.check_type, rv.status, rv.error_message,
            rv.auto_retries, rv.uploaded_at, rs.user_id, a.file_path, a.filename
     FROM revision_submissions rv
     JOIN revision_series rs ON rs.id = rv.series_id
     JOIN users u ON u.id = rs.user_id
     JOIN assignments a ON a.id = rv.assignment_id
     WHERE u.organisation_id = ? AND (rv.status = 'failed' OR rv.status = 'processing') AND rv.uploaded_at >= ?`,
    [organisationId, since]
  ));
  const result = { released: 0, retried: 0, keeps_failing: 0, last_error: null };
  const owners = new Map();
  for (const row of rows) {
    if (activeRevisionJobs.has(row.id)) continue;
    let error = row.error_message;
    if (row.status === 'processing') {
      // Not running here: interrupted (e.g. a restart). Give a recent upload a little time.
      if (new Date(row.uploaded_at) > stuckBefore && Number(row.auto_retries || 0) === 0) continue;
      error = 'Processing was interrupted. Use Retry to run it again.';
      await query("UPDATE revision_submissions SET status = 'failed', error_message = ? WHERE id = ?", [error, row.id]);
      result.released += 1;
    }
    if (PERMANENT_FAILURE.test(error || '')) continue;
    if (Number(row.auto_retries || 0) >= 1 || !row.file_path || !fs.existsSync(row.file_path)) {
      result.keeps_failing += 1;
      result.last_error = result.last_error || error || 'Processing failed';
      continue;
    }
    await query("UPDATE revision_submissions SET status = 'processing', error_message = NULL, auto_retries = auto_retries + 1 WHERE id = ?", [row.id]);
    if (!owners.has(row.user_id)) {
      owners.set(row.user_id, firstRow(await query('SELECT id, role, organisation_id, department_id FROM users WHERE id = ?', [row.user_id]))
        || { id: row.user_id, organisation_id: organisationId });
    }
    const owner = owners.get(row.user_id);
    aiUsage.asUser(owner, null, () => startRevisionJob({
      revisionId: row.id, seriesId: row.series_id, revisionNumber: row.revision_number, assignmentId: row.assignment_id,
      filePath: row.file_path, originalName: row.filename,
      checkType: row.check_type === 'editing' ? 'editing' : 'full', userId: row.user_id, user: owner
    }));
    result.retried += 1;
  }
  return result;
}

async function healImprovementPlans(organisationId) {
  // JSON text formatting differs by database, so match loosely and check each plan here.
  const rows = rowsOf(await query(
    `SELECT mr.id, mr.improvement_plan, mr.scores, mr.feedback, mr.review_comments, mr.corrections, mr.language_errors,
            rv.comparison_json, rs.user_id, a.extracted_text
     FROM marking_results mr
     JOIN revision_submissions rv ON rv.marking_result_id = mr.id
     JOIN revision_series rs ON rs.id = rv.series_id
     JOIN users u ON u.id = rs.user_id
     JOIN assignments a ON a.id = rv.assignment_id
     WHERE u.organisation_id = ? AND (mr.improvement_plan LIKE ? OR mr.improvement_plan LIKE ?)`,
    [organisationId, '%generating%', '%failed%']
  ));
  const cutoff = Date.now() - PLAN_STUCK_MINUTES * 60 * 1000;
  const result = { released: 0, retried: 0, keeps_failing: 0, last_error: null };
  for (const row of rows) {
    const id = Number(row.id);
    if (activePlanJobs.has(id)) continue;
    let plan = parseJson(row.improvement_plan, null);
    if (plan?.status === 'generating') {
      if (plan.started_at && new Date(plan.started_at).getTime() >= cutoff) continue;
      plan = { status: 'failed', error: 'Building the table was interrupted. Please try again.', ...(plan.auto_retried ? { auto_retried: true } : {}) };
      await query('UPDATE marking_results SET improvement_plan = ? WHERE id = ?', [JSON.stringify(plan), id]);
      result.released += 1;
    }
    if (plan?.status !== 'failed') continue;
    if (plan.auto_retried) {
      result.keeps_failing += 1;
      result.last_error = result.last_error || plan.error || 'Building the table failed';
      continue;
    }
    const owner = firstRow(await query('SELECT id, role, organisation_id, department_id FROM users WHERE id = ?', [row.user_id]))
      || { id: row.user_id, organisation_id: organisationId };
    await aiUsage.asUser(owner, 'improvement_table', () => startImprovementPlanJob(id, row, { autoRetried: true }));
    result.retried += 1;
  }
  return result;
}

module.exports = router;
module.exports.healRevisions = healRevisions;
module.exports.healImprovementPlans = healImprovementPlans;
// For tests.
module.exports.generateRevisionComparison = generateRevisionComparison;
module.exports.previousFeedbackItems = previousFeedbackItems;
// Wait for background revision processing (tests).
module.exports.waitForRevisionJobs = () => Promise.all([...activeRevisionJobs.values(), ...activePlanJobs.values()]);
