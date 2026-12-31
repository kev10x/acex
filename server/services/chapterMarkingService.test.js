'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const chapters = require('./chapterMarkingService');

const filler = (words) => Array.from({ length: words }, (_, i) => `word${i % 50}`).join(' ').replace(/(word\d+ ){12}/g, '$&\n');

// A thesis with a contents page (which also lists "Chapter N" lines), five chapters and references.
const thesis = () => [
  'A STUDY OF RURAL TEACHER RETENTION', 'Abstract', 'This thesis examines why teachers leave rural schools.',
  'CONTENTS', 'Chapter 1 Introduction', 'Chapter 2 Literature review', 'Chapter 3 Methodology', 'Chapter 4 Findings', 'Chapter 5 Conclusion',
  'Chapter 1 Introduction', 'The research questions are: why do teachers leave rural schools?', filler(4000),
  'Chapter 2 Literature review', filler(6000),
  'Chapter 3 Methodology', 'We sampled fourteen principals using purposive sampling because they lead rural schools.', filler(5000),
  'Chapter 4 Findings', filler(30000),
  'Chapter 5 Conclusion', 'In conclusion, isolation drives attrition.', filler(3000),
  'References', 'Smith, J. (2019). Rural schools. Cape Town: UCT Press.', filler(2500)
].join('\n');

test('splits at chapter headings: the contents page joins chapter 1, long chapters are split, references stand alone', () => {
  const text = thesis();
  const parts = chapters.splitIntoChapters(text);
  const titles = parts.map((p) => p.title);
  assert.equal(titles[0], 'Chapter 1 Introduction', 'front matter and contents lines join the first chapter');
  assert.ok(text.slice(parts[0].start, parts[0].end).includes('A STUDY OF RURAL TEACHER RETENTION'));
  assert.ok(titles.includes('Chapter 2 Literature review'));
  assert.ok(titles.some((t) => /^Chapter 4 Findings \(part 1 of \d\)$/.test(t)), `long chapter split: ${titles.join(' | ')}`);
  assert.equal(titles[titles.length - 1], 'References');
  // Parts cover the whole text, in order, without gaps.
  assert.equal(parts[0].start, 0);
  assert.equal(parts[parts.length - 1].end, text.length);
  for (let i = 1; i < parts.length; i++) assert.equal(parts[i].start, parts[i - 1].end);
  assert.ok(parts.every((p) => p.end - p.start <= 120000));
});

test('without chapter headings the text is split into even parts', () => {
  const text = filler(40000);
  const parts = chapters.splitIntoChapters(text);
  assert.ok(parts.length >= 2);
  assert.match(parts[0].title, /^Part 1 of \d+$/);
  assert.equal(parts[parts.length - 1].end, text.length);
});

test('used only for research documents longer than one request (or CHAPTER_MARKING_MIN_CHARS)', (t) => {
  const saved = { min: process.env.CHAPTER_MARKING_MIN_CHARS, off: process.env.CHAPTER_MARKING };
  t.after(() => {
    for (const [key, name] of [['min', 'CHAPTER_MARKING_MIN_CHARS'], ['off', 'CHAPTER_MARKING']]) {
      if (saved[key] === undefined) delete process.env[name]; else process.env[name] = saved[key];
    }
  });
  delete process.env.CHAPTER_MARKING_MIN_CHARS;
  delete process.env.CHAPTER_MARKING;
  const limit = chapters.singlePassCharLimit('thesis', 'openai');
  assert.ok(limit > 300000 && limit <= 800000, `single-pass limit ${limit}`);
  assert.equal(chapters.shouldMarkByChapter('x'.repeat(limit + 1), 'thesis', 'openai'), true);
  assert.equal(chapters.shouldMarkByChapter('x'.repeat(limit + 1), 'treatise', 'openai'), true);
  assert.equal(chapters.shouldMarkByChapter('x'.repeat(limit - 1), 'thesis', 'openai'), false, 'fits in one request');
  assert.equal(chapters.shouldMarkByChapter('x'.repeat(limit + 1), 'assignment', 'openai'), false, 'not a research document');
  process.env.CHAPTER_MARKING_MIN_CHARS = '100000';
  assert.equal(chapters.shouldMarkByChapter('x'.repeat(150000), 'thesis', 'openai'), true, 'lower threshold from .env');
  process.env.CHAPTER_MARKING = 'off';
  assert.equal(chapters.shouldMarkByChapter('x'.repeat(limit + 1), 'thesis', 'openai'), false);
});

const rubric = {
  criteria: [
    { name: 'Research design', max_points: 30, description: 'Clear research questions, justified sampling and ethics.' },
    { name: 'Referencing', max_points: 10, description: 'Consistent referencing with a complete reference list.' }
  ]
};

const checklistReply = JSON.stringify({
  criteria: [
    { criterion: 'Research design', items: [{ id: 'x', look_for: 'States the research questions', where: 'introduction' }, { look_for: 'Justifies the sampling', where: 'methodology' }, { look_for: 'Addresses research ethics', where: 'methodology' }] },
    { criterion: 'Referencing', items: [{ look_for: 'Has a complete reference list', where: 'references' }] }
  ]
});

test('the rubric checklist is built once and reused (memory, then the database); a failed build is not saved', async () => {
  chapters._clearChecklistCache();
  const stored = new Map();
  const db = async (sql, params) => {
    if (sql.startsWith('SELECT checklist_json')) return { rows: stored.has(params[0]) ? [{ checklist_json: stored.get(params[0]) }] : [] };
    if (sql.startsWith('INSERT INTO rubric_checklists')) { stored.set(params[0], params[1]); return { rows: [] }; }
    throw new Error(sql);
  };
  let calls = 0;
  const complete = async (task) => { calls += 1; assert.equal(task, 'rubricChecklist'); return { content: checklistReply }; };

  const checklist = await chapters.getRubricChecklist(rubric, { complete, query: db });
  assert.deepEqual(checklist.map((c) => c.items.map((i) => i.id)), [['C1.1', 'C1.2', 'C1.3'], ['C2.1']], 'ids follow the criteria, whatever the AI sent');
  assert.equal(stored.size, 1);
  await chapters.getRubricChecklist(rubric, { complete, query: db });
  chapters._clearChecklistCache();
  await chapters.getRubricChecklist(rubric, { complete, query: db });
  assert.equal(calls, 1, 'memory, then the database');

  chapters._clearChecklistCache();
  const edited = { criteria: [{ ...rubric.criteria[0], description: 'Changed.' }] };
  const fallback = await chapters.getRubricChecklist(edited, { complete: async () => { throw new Error('down'); }, query: db });
  assert.deepEqual(fallback.map((c) => c.items.length), [1], 'one item per criterion');
  assert.equal(stored.size, 1, 'the fallback is not saved');
});

// Fake examiners: each part reports the items whose words appear in it.
const examiner = (failTitles = []) => async (task, prompt) => {
  if (task === 'rubricChecklist') return { content: checklistReply };
  const title = prompt.match(/of a [^:]+: "([^"]+)"/)[1];
  if (failTitles.some((t) => title.startsWith(t))) throw new Error('rate limited');
  const body = prompt.slice(prompt.lastIndexOf('TEXT OF PART'));
  const items = [];
  if (body.includes('research questions are')) items.push({ id: 'C1.1', status: 'met', quote: 'The research questions are: why do teachers leave rural schools?', note: 'Clear.' });
  if (body.includes('purposive sampling')) items.push({ id: 'C1.2', status: 'partly', quote: 'We sampled fourteen principals using purposive sampling', note: 'Size not justified.' });
  if (body.includes('Smith, J. (2019)')) items.push({ id: 'C2.1', status: 'met', quote: 'Smith, J. (2019). Rural schools.', note: '' });
  items.push({ id: 'C9.9', status: 'met', quote: 'not a real item' }, { id: 'C1.3', status: 'maybe' });
  return { content: JSON.stringify({ summary: `Summary of ${title}.`, items }) };
};

test('every chapter is checked against the whole checklist; the dossier says what is missing only when no part found it', async () => {
  chapters._clearChecklistCache();
  const text = thesis();
  const outcome = await chapters.assessByChapter({ text, rubric, documentType: 'thesis', complete: examiner(), query: async () => ({ rows: [] }) });
  assert.ok(outcome);
  const items = Object.fromEntries(outcome.assessment.checklist.flatMap((c) => c.items).map((i) => [i.id, i]));
  assert.equal(items['C1.1'].status, 'met');
  assert.deepEqual(items['C1.1'].found_in, ['Chapter 1 Introduction']);
  assert.equal(items['C1.2'].status, 'partly');
  assert.equal(items['C1.3'].status, 'not_found', 'invalid statuses are ignored');
  assert.equal(items['C2.1'].status, 'met');
  assert.equal(items['C9.9'], undefined, 'unknown ids are ignored');
  assert.ok(outcome.assessment.parts.every((p) => p.assessed && p.summary));

  const { dossier } = outcome;
  assert.match(dossier, /An item is missing only if it is marked NOT FOUND/);
  assert.match(dossier, /\[MET in Chapter 1 Introduction\] States the research questions\n\s+"The research questions are/);
  assert.match(dossier, /\[NOT FOUND in any assessed part\] Addresses research ethics/);
  assert.match(dossier, /A STUDY OF RURAL TEACHER RETENTION/, 'front matter included');
  assert.match(dossier, /Summary of Chapter 2 Literature review\./);
  assert.ok(dossier.length < text.length / 3, 'much shorter than the thesis');
});

test('a failed chapter is reported as not assessed; too many failures fall back to single-pass marking', async () => {
  chapters._clearChecklistCache();
  const text = thesis();
  const one = await chapters.assessByChapter({ text, rubric, documentType: 'thesis', complete: examiner(['Chapter 3']), query: async () => ({ rows: [] }) });
  assert.ok(one, 'one failed part is tolerated');
  assert.equal(one.assessment.parts.find((p) => p.title.startsWith('Chapter 3')).assessed, false);
  assert.match(one.dossier, /These parts could not be assessed: Chapter 3 Methodology\. Do NOT treat items that could be in them as missing/);
  const sampling = one.assessment.checklist[0].items.find((i) => i.id === 'C1.2');
  assert.equal(sampling.status, 'not_found');

  const many = await chapters.assessByChapter({ text, rubric, documentType: 'thesis', complete: examiner(['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4']), query: async () => ({ rows: [] }) });
  assert.equal(many, null);
  assert.equal(await chapters.assessByChapter({ text, rubric: { criteria: [] }, documentType: 'thesis', complete: examiner() }), null, 'no rubric criteria');
});
