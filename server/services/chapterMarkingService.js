/**
 * Chapter-by-chapter marking for theses, treatises and dissertations too long for one request.
 *
 * 1. The rubric becomes a checklist of concrete things to look for under each criterion (one AI
 *    call, saved per rubric content and reused for every student marked against it).
 * 2. Each chapter is read against the whole checklist (in parallel): which items it meets, with a
 *    verbatim quote, and a short summary of the chapter.
 * 3. The evidence is merged into an assessment dossier (front matter, chapter summaries and every
 *    checklist item with where it was found) that the usual marking call scores against the
 *    rubric. An item counts as missing only if no chapter found it.
 *
 * It never makes marking fail: a chapter that fails twice is reported as not assessed (its items
 * are not treated as missing), and if too many chapters fail, or the checklist cannot be used at
 * all, the caller marks the document in a single pass as before.
 */

const crypto = require('crypto');
const aiConfig = require('../config/ai-config');

const CHECKLIST_VERSION = 1;
const MIN_PART_CHARS = 15000; // shorter segments (e.g. table of contents lines) join the next one
const MAX_PART_CHARS = 120000; // longer chapters are split
const MAX_PARTS = 24;
const CONCURRENCY = 3;
const FRONT_MATTER_CHARS = 6000;
const MAX_FAILED_SHARE = 1 / 3;
const MAX_QUOTES_PER_ITEM = 3;

const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const rowsOf = (result) => (Array.isArray(result) ? result : (result?.rows || []));

// ---------------------------------------------------------------------------
// When to use it
// ---------------------------------------------------------------------------

const RESEARCH_TYPES = new Set(['treatise', 'thesis', 'dissertation']);

/** Characters the single-pass marking can send (as generateMarkingCore computes it). */
const singlePassCharLimit = (documentType, provider = null) => {
  const config = aiConfig.getConfig(documentType, provider);
  const requestMaxTokens = Math.min(config.maxTokens, 16000);
  const promptBudgetTokens = Math.max(1000, aiConfig.getContextWindowTokens(config.provider) - requestMaxTokens - 1000);
  return Math.min(config.maxTextLength, promptBudgetTokens * 4);
};

/**
 * Whether to mark chapter by chapter: research documents longer than the single pass can take
 * (or than CHAPTER_MARKING_MIN_CHARS, when set). CHAPTER_MARKING=off turns it off.
 */
const shouldMarkByChapter = (text, documentType, provider = null) => {
  if (String(process.env.CHAPTER_MARKING || '').toLowerCase() === 'off') return false;
  if (!RESEARCH_TYPES.has(String(documentType || '').toLowerCase())) return false;
  const length = String(text || '').length;
  const configured = Number.parseInt(process.env.CHAPTER_MARKING_MIN_CHARS || '', 10);
  const threshold = Number.isFinite(configured) && configured > 0 ? configured : singlePassCharLimit(documentType, provider);
  return length > threshold;
};

// ---------------------------------------------------------------------------
// Splitting into chapters
// ---------------------------------------------------------------------------

const CHAPTER_LABEL = /^(chapter|part)\s+([0-9]+|[ivxlc]+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i;
const TOP_LEVEL_NUMBERED = /^\d{1,2}\.?\s+[A-Za-z]/; // "3 Methodology", not "3.2 Sampling"
const END_MATTER = /^(references|bibliography|reference list|appendi(x|ces))\b/i;

const headingLines = (text) => {
  const found = [];
  let offset = 0;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    const start = offset;
    offset += raw.length + 1;
    if (line.length < 3 || line.length > 110 || /[.,;:]$/.test(line)) continue;
    if (CHAPTER_LABEL.test(line)) found.push({ offset: start, title: line, kind: 'chapter' });
    else if (TOP_LEVEL_NUMBERED.test(line) && line.split(/\s+/).length <= 12) found.push({ offset: start, title: line, kind: 'numbered' });
    else if (END_MATTER.test(line) && line.split(/\s+/).length <= 5) found.push({ offset: start, title: line, kind: 'end' });
  }
  return found;
};

// Split text at paragraph (or line) breaks into pieces of at most `size` characters.
const splitEvenly = (text, size) => {
  const pieces = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const paragraph = text.lastIndexOf('\n\n', end);
      const line = text.lastIndexOf('\n', end);
      if (paragraph > start + size * 0.6) end = paragraph;
      else if (line > start + size * 0.6) end = line;
    }
    pieces.push({ start, end });
    start = end;
  }
  return pieces;
};

/**
 * The document's chapters: [{ title, start, end }]. Uses "Chapter N" headings (else top-level
 * numbered ones), with end matter (references, appendices) as its own part; without either it
 * splits into even parts. Small segments join the next, long ones are split.
 */
const splitIntoChapters = (text) => {
  const source = String(text || '');
  const all = headingLines(source);
  let boundaries = all.filter((h) => h.kind === 'chapter');
  if (boundaries.length < 3) boundaries = all.filter((h) => h.kind === 'chapter' || h.kind === 'numbered');
  if (boundaries.length < 3) {
    return splitEvenly(source, Math.max(MIN_PART_CHARS, Math.min(MAX_PART_CHARS, Math.ceil(source.length / 8))))
      .map((p, i, list) => ({ title: `Part ${i + 1} of ${list.length}`, start: p.start, end: p.end }));
  }
  boundaries = [...boundaries, ...all.filter((h) => h.kind === 'end')].sort((a, b) => a.offset - b.offset);

  let segments = [{ title: 'Front matter', start: 0, end: boundaries[0].offset }]
    .concat(boundaries.map((h, i) => ({ title: clip(h.title, 100), start: h.offset, end: i + 1 < boundaries.length ? boundaries[i + 1].offset : source.length })))
    .filter((s) => s.end > s.start);

  // Small segments (table-of-contents lines, short headings) join the one after them.
  const merged = [];
  let carry = null;
  for (const segment of segments) {
    const current = carry ? { ...segment, start: carry.start, title: segment.title } : segment;
    if (current.end - current.start < MIN_PART_CHARS) { carry = current; continue; }
    merged.push(current);
    carry = null;
  }
  if (carry) {
    if (merged.length) merged[merged.length - 1].end = carry.end;
    else merged.push(carry);
  }

  // Long chapters are split.
  segments = merged.flatMap((s) => {
    if (s.end - s.start <= MAX_PART_CHARS) return [s];
    const pieces = splitEvenly(source.slice(s.start, s.end), MAX_PART_CHARS);
    return pieces.map((p, i) => ({ title: `${s.title} (part ${i + 1} of ${pieces.length})`, start: s.start + p.start, end: s.start + p.end }));
  });

  // At most MAX_PARTS: join the shortest neighbours.
  while (segments.length > MAX_PARTS) {
    let best = 0;
    for (let i = 1; i < segments.length - 1; i++) {
      if ((segments[i].end - segments[i].start) + (segments[i + 1].end - segments[i + 1].start)
        < (segments[best].end - segments[best].start) + (segments[best + 1].end - segments[best + 1].start)) best = i;
    }
    segments.splice(best, 2, { title: `${segments[best].title} + ${segments[best + 1].title}`, start: segments[best].start, end: segments[best + 1].end });
  }
  return segments;
};

// ---------------------------------------------------------------------------
// The rubric checklist (saved per rubric content)
// ---------------------------------------------------------------------------

const criteriaOf = (rubric) => {
  let criteria = rubric?.criteria;
  if (typeof criteria === 'string') { try { criteria = JSON.parse(criteria); } catch (e) { criteria = []; } }
  return (Array.isArray(criteria) ? criteria : []).map((c, i) => ({
    index: i + 1,
    name: clip(c.name || `Criterion ${i + 1}`, 160),
    max_points: Number(c.max_points ?? c.maxPoints ?? 0) || 0,
    description: clip(c.description, 1500),
    levels: (Array.isArray(c.levels) ? c.levels : []).map((l) => clip(`${l.name || l.label || ''} ${l.description || ''}`, 300)).filter(Boolean)
  }));
};

const rubricKey = (criteria) => crypto.createHash('sha256')
  .update(JSON.stringify({ v: CHECKLIST_VERSION, criteria: criteria.map(({ name, max_points, description, levels }) => ({ name, max_points, description, levels })) }))
  .digest('hex');

// One item per criterion: used when the checklist cannot be built (still reads every chapter).
const fallbackChecklist = (criteria) => criteria.map((c) => ({
  criterion: c.name,
  max_points: c.max_points,
  items: [{ id: `C${c.index}.1`, look_for: clip(`Evidence for "${c.name}": ${c.description || c.name}`, 300), where: 'anywhere' }]
}));

const buildChecklistPrompt = (criteria) => `You turn a marking rubric for a thesis or dissertation into a checklist that examiners can tick off while reading the document one chapter at a time.

For each criterion, list 3 to 8 concrete, observable things to look for (e.g. "States the research questions", "Justifies the sample size", "Discusses findings against the literature"). Each item must be checkable from the text of one part of the document. Say where it usually appears (e.g. "introduction", "methodology", "any chapter").
Cover everything each criterion and its level descriptors ask for. Do not invent requirements the rubric does not state.

RUBRIC:
${criteria.map((c) => `${c.index}. ${c.name} (${c.max_points} points): ${c.description}${c.levels.length ? `\n   Levels: ${c.levels.join(' | ')}` : ''}`).join('\n')}

Return ONLY this JSON (ids are the criterion number, a dot and the item number):
{"criteria":[{"criterion":"exact criterion name","items":[{"id":"C1.1","look_for":"short item","where":"usual chapter"}]}]}`;

const normaliseChecklist = (parsed, criteria) => {
  const byName = new Map((Array.isArray(parsed?.criteria) ? parsed.criteria : []).map((c) => [String(c?.criterion || '').trim().toLowerCase(), c]));
  return criteria.map((c, index) => {
    const entry = byName.get(c.name.toLowerCase()) || (Array.isArray(parsed?.criteria) ? parsed.criteria[index] : null);
    const items = (Array.isArray(entry?.items) ? entry.items : [])
      .map((item, i) => ({ id: `C${c.index}.${i + 1}`, look_for: clip(item?.look_for, 300), where: clip(item?.where, 80) || 'any chapter' }))
      .filter((item) => item.look_for)
      .slice(0, 10);
    return { criterion: c.name, max_points: c.max_points, items: items.length ? items : fallbackChecklist([c])[0].items };
  });
};

const checklistCache = new Map();

/**
 * The checklist for a rubric: from memory, the database, or one AI call (then saved). Reused for
 * every document marked against the same rubric content; a rubric edit makes a new one.
 */
async function getRubricChecklist(rubric, { complete, query = null } = {}) {
  const criteria = criteriaOf(rubric);
  if (!criteria.length) return null;
  const key = rubricKey(criteria);
  if (checklistCache.has(key)) return checklistCache.get(key);
  const db = query || (() => { try { return require('../database/connection').query; } catch (e) { return null; } })();
  if (db) {
    try {
      const row = rowsOf(await db('SELECT checklist_json FROM rubric_checklists WHERE rubric_key = ?', [key]))[0];
      if (row?.checklist_json) {
        const stored = typeof row.checklist_json === 'string' ? JSON.parse(row.checklist_json) : row.checklist_json;
        checklistCache.set(key, stored);
        return stored;
      }
    } catch (error) { /* table missing or unreadable: build it */ }
  }
  let checklist;
  try {
    const { parseAiJsonResponse } = require('./markingService');
    const reply = await complete('rubricChecklist', buildChecklistPrompt(criteria));
    checklist = normaliseChecklist(parseAiJsonResponse(String(reply?.content ?? reply ?? '')).parsed, criteria);
  } catch (error) {
    console.warn('Rubric checklist could not be built; using one item per criterion:', error.message);
    return fallbackChecklist(criteria); // not saved: try again next time
  }
  checklistCache.set(key, checklist);
  if (db) {
    await db('INSERT INTO rubric_checklists (rubric_key, checklist_json) VALUES (?, ?)', [key, JSON.stringify(checklist)])
      .catch(() => { /* saved by a parallel marking, or no table: fine */ });
  }
  return checklist;
}

// ---------------------------------------------------------------------------
// Reading each chapter against the checklist
// ---------------------------------------------------------------------------

const STATUSES = new Set(['met', 'partly']);

const buildChapterPrompt = ({ checklist, part, index, total, documentLabel }) => `You are an external examiner reading part ${index + 1} of ${total} of a ${documentLabel}: "${part.title}". Other examiners read the other parts, so judge only what is in THIS part.

Check this part against every checklist item below. Report only items this part addresses:
- "met": this part clearly does what the item asks;
- "partly": this part addresses it, but incompletely or weakly.
Leave out items this part does not address (other parts may).
For each reported item give a verbatim quote from the text below (5 to 30 words) as evidence, and a short note (at most 30 words) on how well it is done.
Also give a summary of this part (at most 120 words): what it covers, its main argument or findings, and its most important weaknesses.

CHECKLIST:
${checklist.map((c) => `${c.criterion}:\n${c.items.map((item) => `  ${item.id} ${item.look_for}${item.where ? ` (usually: ${item.where})` : ''}`).join('\n')}`).join('\n')}

Return ONLY this JSON:
{"summary":"...","items":[{"id":"C1.1","status":"met|partly","quote":"exact words from the text","note":"..."}]}

TEXT OF PART ${index + 1} ("${part.title}"):
${part.text}`;

async function assessPart({ checklist, part, index, total, documentLabel, complete }) {
  const { parseAiJsonResponse } = require('./markingService');
  const validIds = new Set(checklist.flatMap((c) => c.items.map((item) => item.id)));
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const reply = await complete('chapterAssessment', buildChapterPrompt({ checklist, part, index, total, documentLabel }));
      const parsed = parseAiJsonResponse(String(reply?.content ?? reply ?? '')).parsed;
      if (!parsed || typeof parsed !== 'object') throw new Error('reply is not JSON');
      const items = (Array.isArray(parsed.items) ? parsed.items : [])
        .filter((item) => validIds.has(String(item?.id)) && STATUSES.has(item?.status))
        .map((item) => ({ id: String(item.id), status: item.status, quote: clip(item.quote, 300), note: clip(item.note, 300) }));
      return { ok: true, summary: clip(parsed.summary, 1200), items };
    } catch (error) {
      lastError = error;
    }
  }
  console.warn(`Chapter assessment failed for "${part.title}":`, lastError?.message);
  return { ok: false, error: clip(lastError?.message, 300) };
}

const runWithConcurrency = async (items, limit, worker) => {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
};

// ---------------------------------------------------------------------------
// Merging into the checklist result and the dossier for scoring
// ---------------------------------------------------------------------------

/** The checklist with, per item, its best status, the parts it was found in and their quotes. */
const mergeAssessments = (checklist, parts, outcomes) => checklist.map((c) => ({
  criterion: c.criterion,
  max_points: c.max_points,
  items: c.items.map((item) => {
    const hits = [];
    outcomes.forEach((outcome, i) => {
      if (!outcome?.ok) return;
      for (const found of outcome.items) if (found.id === item.id) hits.push({ part: parts[i].title, status: found.status, quote: found.quote, note: found.note });
    });
    const status = hits.some((h) => h.status === 'met') ? 'met' : hits.length ? 'partly' : 'not_found';
    return {
      id: item.id,
      look_for: item.look_for,
      status,
      found_in: [...new Set(hits.map((h) => h.part))],
      evidence: hits.filter((h) => h.status === 'met').concat(hits.filter((h) => h.status === 'partly')).slice(0, MAX_QUOTES_PER_ITEM)
    };
  })
}));

const STATUS_LABEL = { met: 'MET', partly: 'PARTLY MET', not_found: 'NOT FOUND in any assessed part' };

const buildDossier = ({ text, documentLabel, parts, outcomes, merged }) => {
  const unassessed = parts.filter((p, i) => !outcomes[i]?.ok).map((p) => p.title);
  return `[ASSESSMENT DOSSIER. This ${documentLabel} (${text.length.toLocaleString('en')} characters) is too long to read in one pass, so it was read in ${parts.length} parts by examiners who ticked off a checklist built from the rubric. Below are the front matter, a summary of each part and every checklist item with the evidence found and where. Mark the whole document from this evidence.

RULES FOR MARKING FROM THIS DOSSIER:
- An item is missing only if it is marked NOT FOUND. Never say something is absent because it is not quoted here: the dossier holds summaries and short quotes, not the full text.
${unassessed.length ? `- These parts could not be assessed: ${unassessed.join('; ')}. Do NOT treat items that could be in them as missing, and say in the overall feedback that they were not assessed.\n` : ''}- Judge quality from the examiners' notes, quotes and summaries; judge coherence and argument across the document from the part summaries.
- In feedback, say which chapter or part an issue is in.
- Do not report language errors or corrections from the dossier text itself (return an empty language_errors list); the full document is checked for language separately.]

FRONT MATTER (start of the document):
${text.slice(0, FRONT_MATTER_CHARS)}

PART SUMMARIES:
${parts.map((p, i) => `${i + 1}. ${p.title} (${(p.end - p.start).toLocaleString('en')} characters): ${outcomes[i]?.ok ? (outcomes[i].summary || '(no summary)') : 'NOT ASSESSED (the examiner could not read this part)'}`).join('\n')}

CHECKLIST WITH EVIDENCE:
${merged.map((c) => `${c.criterion} (${c.max_points} points):\n${c.items.map((item) => `  - [${STATUS_LABEL[item.status]}${item.found_in.length ? ` in ${item.found_in.join(', ')}` : ''}] ${item.look_for}${item.evidence.map((e) => `\n      "${e.quote}" (${e.part}${e.note ? `; ${e.note}` : ''})`).join('')}`).join('\n')}`).join('\n')}`;
};

const defaultComplete = (provider) => (task, prompt) => {
  const aiService = require('./aiService');
  const config = aiConfig.getTaskConfig(task, provider);
  return aiService.createCompletionWithRetry({
    provider: config.provider,
    model: config.model,
    messages: [{ role: 'user', content: prompt }],
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    ...(config.provider === 'openai' || config.provider === 'ollama' ? { response_format: { type: 'json_object' } } : {})
  }, 2);
};

/**
 * Read a long document chapter by chapter. Returns { dossier, assessment } for the scoring call,
 * or null when single-pass marking should be used instead (no rubric, too many parts failed).
 */
async function assessByChapter({ text, rubric, documentType, provider = null, complete = null, query = null }) {
  const run = complete || defaultComplete(provider);
  const source = String(text || '');
  const documentLabel = documentType === 'thesis' ? 'doctoral thesis' : 'treatise or dissertation';
  const checklist = await getRubricChecklist(rubric, { complete: run, query });
  if (!checklist?.length) return null;

  const parts = splitIntoChapters(source).map((p) => ({ ...p, text: source.slice(p.start, p.end) }));
  console.log(`📚 Marking chapter by chapter: ${parts.length} parts, ${checklist.reduce((n, c) => n + c.items.length, 0)} checklist items`);
  const outcomes = await runWithConcurrency(parts, CONCURRENCY, (part, index) =>
    assessPart({ checklist, part, index, total: parts.length, documentLabel, complete: run }));

  const failed = outcomes.filter((o) => !o.ok).length;
  if (failed > parts.length * MAX_FAILED_SHARE) {
    console.warn(`Chapter marking: ${failed} of ${parts.length} parts failed; marking in a single pass instead.`);
    return null;
  }
  const merged = mergeAssessments(checklist, parts, outcomes);
  return {
    dossier: buildDossier({ text: source, documentLabel, parts, outcomes, merged }),
    assessment: {
      version: CHECKLIST_VERSION,
      generated_at: new Date().toISOString(),
      parts: parts.map((p, i) => ({
        title: p.title,
        characters: p.end - p.start,
        assessed: Boolean(outcomes[i]?.ok),
        summary: outcomes[i]?.ok ? outcomes[i].summary : null
      })),
      checklist: merged
    }
  };
}

module.exports = {
  shouldMarkByChapter,
  singlePassCharLimit,
  splitIntoChapters,
  getRubricChecklist,
  assessByChapter,
  mergeAssessments,
  // Tests
  _clearChecklistCache: () => checklistCache.clear()
};
