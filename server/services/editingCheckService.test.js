'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateEditingCheck, compareEditing, summaryText, splitParts } = require('./editingCheckService');

const DOC = [
  'Abstract',
  'This study recieve support from the department.',
  '',
  'CHAPTER 1 INTRODUCTION',
  '1.1 Background',
  'Teachers leaves rural schools within two years of',
  'appointment, which effect learner outcomes.',
  '',
  'CHAPTER 2 LITERATURE REVIEW',
  'Several authors discuss retention (Smith 2019).'
].join('\n');

const reply = (issues) => async () => ({ content: JSON.stringify({ issues }) });

test('issues are located, grouped by chapter in document order, and invented quotes dropped', async () => {
  const result = await generateEditingCheck({
    text: DOC,
    complete: reply([
      { quote: 'discuss retention (Smith 2019)', correction: 'discuss retention (Smith, 2019)', type: 'referencing', explanation: 'Comma before the year.' },
      { quote: 'Teachers leaves rural schools', correction: 'Teachers leave rural schools', type: 'grammar', explanation: 'Subject-verb agreement.' },
      { quote: 'which effect learner outcomes', correction: 'which affect learner outcomes', type: 'Word Choice', explanation: 'affect/effect' },
      { quote: 'This study recieve support', correction: 'This study received support', type: 'spelling', explanation: 'Spelling and tense.' },
      { quote: 'words that are not in the document', correction: 'something', type: 'spelling' },
      { quote: 'Teachers leaves rural schools', correction: 'Teachers leave rural schools', type: 'grammar' },
      { quote: 'same same', correction: 'same same', type: 'grammar' }
    ])
  });
  assert.equal(result.parts_failed, 0);
  assert.deepEqual(result.issues.map((i) => [i.id, i.type, i.chapter, i.section]), [
    [1, 'spelling', 'Abstract', null],
    [2, 'grammar', 'CHAPTER 1 INTRODUCTION', '1.1 Background'],
    [3, 'word_choice', 'CHAPTER 1 INTRODUCTION', '1.1 Background'],
    [4, 'referencing', 'CHAPTER 2 LITERATURE REVIEW', null]
  ]);
  assert.equal(result.issues[2].location, 'CHAPTER 1 INTRODUCTION › 1.1 Background');
  assert.equal(result.issues[1].error_type, 'grammar', 'same shape as marking language errors');
  assert.deepEqual(result.summary.by_chapter, [
    { chapter: 'Abstract', count: 1 },
    { chapter: 'CHAPTER 1 INTRODUCTION', count: 2 },
    { chapter: 'CHAPTER 2 LITERATURE REVIEW', count: 1 }
  ]);
  assert.equal(summaryText(result.summary), 'Editing check: 4 issues (spelling 1, grammar 1, word choice 1, referencing 1).');
});

test('text before the first heading is "Front matter"; failed parts are counted, not fatal', async () => {
  const ok = await generateEditingCheck({ text: 'Untitled draft with a speling error.', complete: reply([{ quote: 'with a speling error', correction: 'with a spelling error', type: 'spelling' }]) });
  assert.equal(ok.issues[0].chapter, 'Front matter');

  const failing = await generateEditingCheck({ text: DOC, complete: async () => ({ content: '' }) });
  assert.deepEqual([failing.issues.length, failing.parts_checked, failing.parts_failed], [0, 0, 1]);
});

test('long documents are split into a bounded number of parts', () => {
  const long = `${'A sentence that goes on. '.repeat(40)}\n`.repeat(2000);
  const parts = splitParts(long);
  assert.ok(parts.length <= 40);
  assert.equal(parts.map((p) => p.text).join(''), long);
});

test('previous issues are checked against the new text: corrected, rewritten or still present', () => {
  const previous = [
    { id: 1, type: 'spelling', error_text: 'This study recieve support', correction: 'This study received support', chapter: 'Abstract' },
    { id: 2, error_type: 'grammar', error_text: 'Teachers leaves rural schools', correction: 'Teachers leave rural schools' },
    { id: 3, type: 'referencing', error_text: 'discuss retention (Smith 2019)', correction: 'discuss retention (Smith, 2019)' }
  ];
  const revised = DOC
    .replace('This study recieve support', 'This study received support')
    .replace('Several authors discuss retention (Smith 2019).', 'Retention is widely discussed.');
  const comparison = compareEditing({ previousIssues: previous, previousRevisionNumber: 1, currentText: revised, currentIssues: [{ id: 1 }] });
  assert.deepEqual(comparison.items.map((i) => [i.id, i.type, i.status]), [
    [1, 'spelling', 'corrected'],
    [2, 'grammar', 'still_present'],
    [3, 'referencing', 'changed']
  ]);
  assert.deepEqual(
    [comparison.type, comparison.previous_revision, comparison.corrected, comparison.changed, comparison.still_present, comparison.current_total],
    ['editing', 1, 1, 1, 1, 1]
  );
});
