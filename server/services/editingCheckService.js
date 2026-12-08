/**
 * Editing check: language and presentation only (spelling, grammar, punctuation, word choice,
 * consistency, referencing and formatting), with no rubric marking. Each issue quotes the text,
 * gives the correction and says which chapter and section it is in.
 *
 * Revisions can be compared deterministically: an earlier issue whose quoted text is gone was
 * corrected (or rewritten); one whose text is still there was not.
 */

const aiConfig = require('../config/ai-config');
const aiService = require('./aiService');
const { parseAiJsonResponse } = require('./markingService');
const { findHeadings, headingsAt, locateQuote } = require('./reviewCommentsService');

const ISSUE_TYPES = ['spelling', 'grammar', 'punctuation', 'word_choice', 'consistency', 'referencing', 'formatting'];
const PART_CHARS = 15000;
const MAX_PARTS = 40;
const MAX_ISSUES_PER_PART = 40;
const MAX_ISSUES = 600;
const CONCURRENCY = 4;
const BEFORE_FIRST_CHAPTER = 'Front matter';

/** Parts of about PART_CHARS (larger for very long documents), split on paragraph or line breaks. */
const splitParts = (text) => {
  const target = Math.max(PART_CHARS, Math.ceil(text.length / MAX_PARTS));
  const parts = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + target);
    if (end < text.length) {
      const breakAt = Math.max(text.lastIndexOf('\n\n', end), text.lastIndexOf('\n', end));
      if (breakAt > start + target * 0.6) end = breakAt;
    }
    parts.push({ offset: start, text: text.slice(start, end) });
    start = end;
  }
  while (parts.length > MAX_PARTS) {
    const last = parts.pop();
    parts[parts.length - 1].text += last.text;
  }
  return parts;
};

const buildPrompt = (part, index, total, houseStyle = null) => `You are a careful copy-editor checking part ${index + 1} of ${total} of a student's document.

Check ONLY language and presentation:
- spelling (including typos and wrong words that are real words, e.g. "there"/"their")
- grammar (agreement, tense, sentence fragments, run-on sentences)
- punctuation (commas, apostrophes, full stops, quotation marks, hyphens and dashes)
- word_choice (wrong or informal words, repetition, unclear wording)
- consistency (spelling variants, capitalisation, abbreviations, number formats used inconsistently)
- referencing (format of in-text citations and of reference-list entries, e.g. missing year, wrong punctuation)
- formatting (heading numbering, list formatting, spacing visible in the text)

Do NOT comment on the content, argument, structure, research or marks.
${houseStyle ? `${houseStyle}\n` : `Keep the document's own variety of English (for example British or South African spelling): never "correct" it to another variety, but do report inconsistent use.\n`}Ignore problems that are only artefacts of text extraction, such as broken line endings, page numbers, headers and footers.

For each issue:
- "quote": the exact words containing the error, copied verbatim from the text (3 to 15 words, enough to find it)
- "correction": the same words, corrected
- "type": one of ${ISSUE_TYPES.join(', ')}
- "explanation": a short reason (at most 15 words)
If the same mistake recurs, report its first occurrence and add "(recurs)" to the explanation.
Report at most ${MAX_ISSUES_PER_PART} issues, the most important first. If there are none, return an empty list.

Return ONLY this JSON:
{"issues":[{"quote":"…","correction":"…","type":"spelling","explanation":"…"}]}

TEXT (part ${index + 1} of ${total}):
${part.text}`;

const runWithConcurrency = async (items, limit, worker) => {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const current = next++;
      results[current] = await worker(items[current], current);
    }
  }));
  return results;
};

const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Check a document. Returns { issues, summary, parts_checked, parts_failed }. Each issue:
 * { id, type, error_text, correction, explanation, chapter, section, location, position }
 * (error_text/correction/explanation/location match the marking's language_errors shape).
 */
const generateEditingCheck = async ({ text, provider = null, complete = null, houseStyle = null }) => {
  const source = String(text || '');
  if (!source.trim()) return { issues: [], summary: summarize([]), parts_checked: 0, parts_failed: 0 };

  const headings = findHeadings(source);
  const parts = splitParts(source);
  const config = aiConfig.getTaskConfig('editingCheck', provider);
  const callModel = complete || ((prompt) => aiService.createCompletionWithRetry({
    provider: config.provider,
    model: config.model,
    messages: [{ role: 'user', content: prompt }],
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    ...(config.provider === 'openai' || config.provider === 'ollama' ? { response_format: { type: 'json_object' } } : {})
  }, 2));

  let failed = 0;
  const perPart = await runWithConcurrency(parts, CONCURRENCY, async (part, index) => {
    try {
      const response = await callModel(buildPrompt(part, index, parts.length, houseStyle));
      const content = String(response?.content ?? response ?? '').trim();
      if (!content) throw new Error('empty reply');
      const parsed = parseAiJsonResponse(content).parsed;
      return (Array.isArray(parsed?.issues) ? parsed.issues : []).slice(0, MAX_ISSUES_PER_PART).map((item) => ({ item, part }));
    } catch (error) {
      failed += 1;
      console.warn(`Editing check of part ${index + 1}/${parts.length} failed (non-fatal):`, error.message);
      return [];
    }
  });

  const seen = new Set();
  const issues = [];
  for (const { item, part } of perPart.flat()) {
    const quote = clean(item?.quote, 300);
    const correction = clean(item?.correction, 300);
    if (!quote || !correction || quote === correction) continue;
    const inPart = locateQuote(part.text, quote);
    // Quotes that are not in the document are model mistakes; drop them rather than mislead.
    if (inPart < 0) continue;
    const position = part.offset + inPart;
    const key = `${quote.toLowerCase()}|${position}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const type = String(item?.type || '').toLowerCase().replace(/\s+/g, '_');
    const { chapter, subsection } = headingsAt(headings, position);
    issues.push({
      type: ISSUE_TYPES.includes(type) ? type : 'grammar',
      error_text: quote,
      correction,
      explanation: clean(item?.explanation, 200),
      chapter: chapter || BEFORE_FIRST_CHAPTER,
      section: subsection,
      location: [chapter || BEFORE_FIRST_CHAPTER, subsection].filter(Boolean).join(' › '),
      position
    });
  }
  issues.sort((a, b) => a.position - b.position);
  const numbered = issues.slice(0, MAX_ISSUES).map((issue, index) => ({ id: index + 1, error_type: issue.type, ...issue }));
  return { issues: numbered, summary: summarize(numbered), parts_checked: parts.length - failed, parts_failed: failed };
};

/** Counts by type and by chapter (chapters in document order). */
function summarize(issues) {
  const byType = Object.fromEntries(ISSUE_TYPES.map((type) => [type, 0]));
  const byChapter = [];
  for (const issue of issues) {
    byType[issue.type] = (byType[issue.type] || 0) + 1;
    const last = byChapter[byChapter.length - 1];
    if (last && last.chapter === issue.chapter) last.count += 1;
    else byChapter.push({ chapter: issue.chapter, count: 1 });
  }
  return { total: issues.length, by_type: byType, by_chapter: byChapter };
}

/** One-line overview stored as the revision's feedback. */
const summaryText = (summary, partsFailed = 0) => {
  const types = Object.entries(summary.by_type).filter(([, count]) => count > 0)
    .map(([type, count]) => `${type.replace('_', ' ')} ${count}`).join(', ');
  return [
    `Editing check: ${summary.total} issue${summary.total === 1 ? '' : 's'}${types ? ` (${types})` : ''}.`,
    partsFailed ? `${partsFailed} part${partsFailed === 1 ? '' : 's'} of the document could not be checked.` : ''
  ].filter(Boolean).join(' ');
};

/**
 * Which editing issues from the previous revision are still in this one. An issue is
 * "corrected" when its text is gone and the correction is present, "changed" when its text is
 * gone (rewritten or removed), and "still_present" when its text is still there.
 */
const compareEditing = ({ previousIssues = [], previousRevisionNumber = null, currentText, currentIssues = [] }) => {
  const text = String(currentText || '');
  const items = (Array.isArray(previousIssues) ? previousIssues : [])
    .filter((issue) => issue && issue.error_text)
    .map((issue, index) => {
      const stillThere = locateQuote(text, issue.error_text) >= 0;
      const corrected = !stillThere && issue.correction && locateQuote(text, issue.correction) >= 0;
      return {
        id: issue.id ?? index + 1,
        type: issue.type || issue.error_type || 'grammar',
        error_text: issue.error_text,
        correction: issue.correction || null,
        chapter: issue.chapter || null,
        location: issue.location || null,
        status: stillThere ? 'still_present' : corrected ? 'corrected' : 'changed'
      };
    });
  const count = (status) => items.filter((item) => item.status === status).length;
  return {
    type: 'editing',
    previous_revision: previousRevisionNumber,
    previous_total: items.length,
    corrected: count('corrected'),
    changed: count('changed'),
    still_present: count('still_present'),
    current_total: currentIssues.length,
    items
  };
};

module.exports = {
  generateEditingCheck,
  compareEditing,
  summarize,
  summaryText,
  splitParts,
  ISSUE_TYPES,
  BEFORE_FIRST_CHAPTER
};

// Usage dashboard: AI calls made here count towards the "editing_check" add-on.
const { withFeature } = require('./aiUsageService');
for (const name of ['generateEditingCheck']) {
  const fn = module.exports[name];
  module.exports[name] = (...args) => withFeature('editing_check', () => fn(...args));
}
