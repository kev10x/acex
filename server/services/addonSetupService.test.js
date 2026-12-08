'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadWithMocks } = require('../test-utils/loadWithMocks');

function load(courses = [], published = []) {
  const query = async (sql) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SELECT c.id, c.name, c.code, c.integrity_policy FROM courses')) return { rows: courses };
    if (q.startsWith('SELECT course_id, assessment_json FROM published_assessments')) {
      return { rows: published.map((p) => ({ course_id: p.course_id, assessment_json: JSON.stringify({ title: p.title }) })) };
    }
    throw new Error(`Unexpected SQL in test: ${q}`);
  };
  const connection = { '../database/connection': { query } };
  const policy = loadWithMocks(path.join(__dirname, 'courseIntegrityPolicyService.js'), connection);
  const loaded = loadWithMocks(path.join(__dirname, 'addonSetupService.js'), { ...connection, './courseIntegrityPolicyService': policy.module });
  return { service: loaded.module, restore: () => { loaded.restore(); policy.restore(); } };
}

const COURSES = [
  { id: 1, name: 'Financial Accounting', code: 'FAC1', integrity_policy: null },
  { id: 2, name: 'Study Skills', code: 'SS1', integrity_policy: null },
  { id: 3, name: 'Statistics', code: 'STA', integrity_policy: JSON.stringify({ settings: { enabled: true, preset: 'quiz' } }) }
];
const PUBLISHED = [{ course_id: 1, title: 'Semester exam' }, { course_id: 2, title: 'Practice quiz 3' }];

test('without AI: recommended answers and a level per course without a rule, from its name and assessments', async (t) => {
  const { service, restore } = load(COURSES, PUBLISHED);
  t.after(restore);
  const plan = await service.suggestSetup({ organisationId: 5, addonIds: ['monitored_assessments', 'editing_check'] });
  assert.deepEqual(plan.questions.map((q) => q.id), ['course_rules', 'required', 'warn_students', 'apply_existing', 'spelling', 'referencing']);
  assert.equal(plan.answers.spelling, 'british');
  assert.deepEqual(plan.courses.map((c) => [c.id, c.level]), [[1, 'exam'], [2, 'quiz']], 'course 3 already has a rule');
  assert.equal(plan.courses_with_rules, 1);
  assert.equal(plan.ai, false);

  const housestyleOnly = await service.suggestSetup({ organisationId: 5, addonIds: ['thesis_comments'], current: { referencing: 'apa', spelling: 'nonsense' } });
  assert.equal(housestyleOnly.courses, undefined);
  assert.deepEqual(housestyleOnly.answers, { spelling: 'british', referencing: 'apa' }, 'keeps valid current answers');
});

test('with AI: valid suggestions are used with their reasons; invalid ones fall back', async (t) => {
  const { service, restore } = load(COURSES, PUBLISHED);
  t.after(restore);
  let prompt = '';
  const complete = async (p) => {
    prompt = p;
    return {
      content: JSON.stringify({
        answers: { spelling: 'american', referencing: 'apa', required: 'maybe' },
        reasons: { spelling: 'You said you are a US college.', referencing: 'Psychology programmes use APA.' },
        courses: [{ id: 1, level: 'test', reason: 'Continuous assessment.' }, { id: 2, level: 'ultra' }, { id: 77, level: 'exam' }]
      })
    };
  };
  const plan = await service.suggestSetup({
    organisationId: 5, addonIds: ['monitored_assessments', 'editing_check'], useAi: true, complete,
    description: 'A US psychology college with continuous assessment.'
  });
  assert.match(prompt, /A US psychology college/);
  assert.match(prompt, /Financial Accounting/);
  assert.doesNotMatch(prompt, /Statistics/, 'courses with rules are not sent');
  assert.equal(plan.answers.spelling, 'american');
  assert.equal(plan.answers.referencing, 'apa');
  assert.equal(plan.answers.required, 'no', 'invalid value: recommended default');
  assert.equal(plan.reasons.referencing, 'Psychology programmes use APA.');
  assert.deepEqual(plan.courses.map((c) => [c.id, c.level, c.reason]), [[1, 'test', 'Continuous assessment.'], [2, 'quiz', 'Quizzes or practice work.']]);
  assert.equal(plan.ai, true);

  const failed = await service.suggestSetup({ organisationId: 5, addonIds: ['editing_check'], useAi: true, complete: async () => { throw new Error('down'); } });
  assert.equal(failed.ai, false);
  assert.match(failed.ai_error, /recommended answers/);
  assert.equal(failed.answers.spelling, 'british');
});

test('house style instructions, and the editing check prompt uses them', async () => {
  const setup = require('./addonSetupService');
  assert.equal(setup.houseStyleInstructions(null), null);
  assert.equal(setup.houseStyleInstructions({ spelling: 'any', referencing: 'any' }), null);
  const style = setup.houseStyleInstructions({ spelling: 'american', referencing: 'ieee' });
  assert.match(style, /American English spelling/);
  assert.match(style, /IEEE/);

  const { generateEditingCheck } = require('./editingCheckService');
  const prompts = [];
  await generateEditingCheck({ text: 'The colour of the sky.', houseStyle: style, complete: async (p) => { prompts.push(p); return { content: '{"issues":[]}' }; } });
  assert.match(prompts[0], /American English spelling/);
  assert.doesNotMatch(prompts[0], /Keep the document's own variety/);
  prompts.length = 0;
  await generateEditingCheck({ text: 'The colour of the sky.', complete: async (p) => { prompts.push(p); return { content: '{"issues":[]}' }; } });
  assert.match(prompts[0], /Keep the document's own variety/);

  const { generateReviewComments } = require('./reviewCommentsService');
  const reviewPrompts = [];
  await generateReviewComments({
    text: 'Chapter 1 Introduction\n\nThis thesis studies resilience.', documentType: 'thesis', houseStyle: style,
    complete: async (p) => { reviewPrompts.push(p); return { content: '{"comments":[]}' }; }
  });
  assert.match(reviewPrompts[0], /house style: .*IEEE/);
});
