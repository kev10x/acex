'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateImprovementPlan } = require('./improvementPlanService');

const TEXT = 'CHAPTER 1 INTRODUCTION\nTeachers leave rural schools.\nCHAPTER 3 METHODOLOGY\n3.2 Sampling\nFourteen principals were interviewed.';
const SCORES = [
  { criterion_name: 'Methodology', points_awarded: 10, max_points: 20, feedback: 'The sample size is not justified.' },
  { criterion_name: 'Literature review', points_awarded: 12, max_points: 20, feedback: 'Sources are listed, not synthesised.' }
];

test('the table is built from the marking, with outstanding earlier feedback, and cleaned up', async () => {
  let prompt = '';
  const plan = await generateImprovementPlan({
    text: TEXT,
    scores: SCORES,
    overallFeedback: 'Sound topic; method needs work.',
    reviewComments: [{ section: 'CHAPTER 3 METHODOLOGY › 3.2 Sampling', severity: 'major', comment: 'Justify the sample size.' }],
    outstanding: [{ location: 'Chapter 2', comment: 'Synthesise the sources.', status: 'partly_addressed' }],
    languageIssueCount: 23,
    complete: async (p) => {
      prompt = p;
      return {
        content: JSON.stringify({ improvements: [
          { section: 'CHAPTER 3 METHODOLOGY › 3.2 Sampling', issue: 'Sample size not justified.', change: 'Add a paragraph justifying fourteen interviews, citing saturation literature.', priority: 'HIGH', criterion: 'methodology' },
          { section: 'CHAPTER 3 METHODOLOGY › 3.2 Sampling', issue: 'dup', change: 'Add a paragraph justifying fourteen interviews, citing saturation literature.', priority: 'high' },
          { section: '', issue: 'Language errors throughout.', change: 'Proofread for subject-verb agreement.', priority: 'whenever', criterion: 'Nonexistent' },
          { section: 'Chapter 2', issue: 'No change given.', change: '' }
        ] })
      };
    }
  });

  for (const expected of [
    /- Methodology \(10\/20\): The sample size is not justified\./,
    /\[CHAPTER 3 METHODOLOGY › 3\.2 Sampling\] \(major\) Justify the sample size\./,
    /OUTSTANDING FROM THE PREVIOUS REVISION[\s\S]*\[Chapter 2\] Synthesise the sources\. \(partly addressed\)/,
    /23 spelling, grammar or referencing issues/,
    /DOCUMENT:\n<<<DOCUMENT\nCHAPTER 1 INTRODUCTION/
  ]) assert.match(prompt, expected);

  assert.deepEqual(plan.rows, [
    { id: 1, section: 'CHAPTER 3 METHODOLOGY › 3.2 Sampling', issue: 'Sample size not justified.', change: 'Add a paragraph justifying fourteen interviews, citing saturation literature.', priority: 'high', criterion: 'Methodology' },
    { id: 2, section: 'Whole document', issue: 'Language errors throughout.', change: 'Proofread for subject-verb agreement.', priority: 'medium', criterion: null }
  ]);
  assert.ok(plan.generated_at);
});

test('long documents send the outline and opening instead of the full text', async () => {
  let prompt = '';
  const long = `CHAPTER 1 INTRODUCTION\n${'Some text. '.repeat(8000)}\nCHAPTER 2 LITERATURE REVIEW\nMore.`;
  await generateImprovementPlan({ text: long, scores: SCORES, complete: async (p) => { prompt = p; return { content: '{"improvements":[{"section":"x","change":"Do y."}]}' }; } });
  assert.match(prompt, /DOCUMENT OUTLINE \(headings, in order\):\n- CHAPTER 1 INTRODUCTION\n- CHAPTER 2 LITERATURE REVIEW/);
  assert.ok(prompt.length < 30000);
});

test('an empty or unusable reply is an error, not an empty table', async () => {
  await assert.rejects(generateImprovementPlan({ text: TEXT, scores: SCORES, complete: async () => ({ content: '' }) }), /empty/);
  await assert.rejects(generateImprovementPlan({ text: TEXT, scores: SCORES, complete: async () => ({ content: '{"improvements":[]}' }) }), /did not return any/);
});
