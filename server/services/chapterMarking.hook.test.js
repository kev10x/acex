'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

const rubric = {
  name: 'Doctoral thesis rubric',
  criteria: [
    { name: 'Research design', max_points: 30, description: 'Clear research questions.' },
    { name: 'Referencing', max_points: 10, description: 'Consistent referencing.' }
  ]
};
const marking = JSON.stringify({
  scores: [
    { criterion_name: 'Research design', points_awarded: 20, max_points: 30, feedback: 'Questions are clear (Chapter 1).' },
    { criterion_name: 'Referencing', points_awarded: 7, max_points: 10, feedback: 'Mostly consistent.' }
  ],
  total_score: 27,
  overall_feedback: 'Solid thesis.',
  corrections: [],
  language_errors: [{ error_type: 'spelling', error_text: 'dossier wording', correction: 'x' }]
});

function load({ chapterOutcome, shouldMark = true }) {
  const prompts = [];
  const calls = [];
  const loaded = loadWithMocks(path.join(__dirname, 'markingService.js'), {
    './aiService': {
      createCompletionWithRetry: async ({ messages }) => {
        prompts.push(messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'));
        return { content: marking, usage: { prompt_tokens: 10, completion_tokens: 10 } };
      }
    },
    './chapterMarkingService': {
      shouldMarkByChapter: (text, type) => { calls.push(['should', type]); return shouldMark; },
      assessByChapter: async ({ documentType }) => { calls.push(['assess', documentType]); return chapterOutcome; }
    }
  });
  return { markingService: loaded.module, prompts, calls, restore: loaded.restore };
}

const LONG_THESIS = `A thesis submitted for the degree of Doctor of Philosophy.\nChapter 1 Introduction\n${'The final chapter concludes that isolation drives attrition. '.repeat(12000)}`;

test('a long thesis is scored from the chapter dossier, and keeps the chapter checklist', async (t) => {
  const assessment = { parts: [{ title: 'Chapter 1 Introduction', assessed: true }], checklist: [] };
  const { markingService, prompts, calls, restore } = load({ chapterOutcome: { dossier: '[ASSESSMENT DOSSIER. unique-dossier-marker]', assessment } });
  t.after(restore);
  const result = await markingService.generateMarking(LONG_THESIS, rubric, 'thesis');

  assert.deepEqual(calls, [['should', 'thesis'], ['assess', 'thesis']]);
  const scoring = prompts.filter((p) => p.includes('unique-dossier-marker'));
  assert.ok(scoring.length >= 1, 'the marking prompt carries the dossier');
  assert.ok(prompts.every((p) => !p.includes('isolation drives attrition. The final chapter concludes that isolation drives attrition. The final')), 'not the thesis text itself');
  assert.equal(result.total_score, 27);
  assert.equal(result.chapter_assessment, assessment);
  assert.deepEqual(result.language_errors, [], 'no language errors from the dossier wording');
});

test('if chapter marking declines (or fails), the thesis is marked in a single pass as before', async (t) => {
  const declined = load({ chapterOutcome: null });
  t.after(declined.restore);
  const result = await declined.markingService.generateMarking(LONG_THESIS, rubric, 'thesis');
  assert.equal(result.total_score, 27);
  assert.equal(result.chapter_assessment, undefined);
  assert.ok(declined.prompts.some((p) => p.includes('isolation drives attrition')), 'the thesis text itself was marked');
  declined.restore();

  const notLong = load({ chapterOutcome: null, shouldMark: false });
  await notLong.markingService.generateMarking('A short assignment about retention. '.repeat(50), rubric, 'assignment');
  assert.deepEqual(notLong.calls, [], 'short documents never reach the chapter service');
  notLong.restore();
});
