/**
 * Add-on setup (marketplace phase 2).
 *
 * Some add-ons ask management a few short questions when they are added (or later, under
 * Settings). Answers start from recommended defaults; management can describe the organisation
 * in a sentence and let the AI suggest the answers, and for monitored assessments a monitoring
 * level for each course. Applying the setup does what a person would otherwise do by hand:
 * course monitoring rules, the house style the editing check and thesis comments follow.
 */

const { query } = require('../database/connection');
const coursePolicy = require('./courseIntegrityPolicyService');

const rowsOf = (result) => (Array.isArray(result) ? result : (result?.rows || []));
const clip = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const parseJson = (value, fallback = null) => {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch (e) { return fallback; }
};

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

const yesNo = (yesLabel, noLabel) => [{ value: 'yes', label: yesLabel }, { value: 'no', label: noLabel }];

const QUESTIONS = {
  spelling: {
    id: 'spelling',
    label: 'Which spelling do you expect in student work?',
    options: [
      { value: 'british', label: 'British / South African English (colour, organise)' },
      { value: 'american', label: 'American English (color, organize)' },
      { value: 'any', label: 'Either, as long as it is consistent' }
    ],
    default: 'british'
  },
  referencing: {
    id: 'referencing',
    label: 'Which referencing style do you require?',
    options: [
      { value: 'harvard', label: 'Harvard' },
      { value: 'apa', label: 'APA (7th edition)' },
      { value: 'ieee', label: 'IEEE' },
      { value: 'chicago', label: 'Chicago' },
      { value: 'any', label: 'Any style, used consistently' }
    ],
    default: 'any'
  },
  course_rules: {
    id: 'course_rules',
    label: 'Set monitoring rules for your courses now?',
    options: [
      { value: 'suggest', label: 'Yes: choose a level for each course' },
      { value: 'none', label: 'No: leave it to lecturers' }
    ],
    default: 'suggest'
  },
  required: {
    id: 'required',
    label: 'Must assessments in those courses be monitored?',
    options: yesNo('Yes: lecturers cannot switch monitoring off', 'No: it is the default, lecturers can change it'),
    default: 'no'
  },
  warn_students: {
    id: 'warn_students',
    label: 'Show students a short warning when something is recorded?',
    options: yesNo('Yes (a good deterrent)', 'No: record silently'),
    default: 'yes'
  },
  apply_existing: {
    id: 'apply_existing',
    label: 'Also monitor assessments already published in those courses?',
    options: yesNo('Yes', 'No: only new assessments'),
    default: 'no'
  }
};

const LEVELS = ['none', 'quiz', 'test', 'exam'];
const LEVEL_LABELS = { none: 'Not monitored', quiz: 'Quiz (light)', test: 'Test (standard)', exam: 'Exam (strict)' };

const SPELLING_TEXT = { british: 'British/South African spelling', american: 'American spelling', any: 'either spelling, used consistently' };
const REFERENCING_TEXT = { harvard: 'Harvard', apa: 'APA 7th edition', ieee: 'IEEE', chicago: 'Chicago', any: 'any style used consistently' };

// The setup of each add-on that has one.
const SETUPS = {
  editing_check: { questions: ['spelling', 'referencing'] },
  thesis_comments: { questions: ['spelling', 'referencing'] },
  monitored_assessments: { questions: ['course_rules', 'required', 'warn_students', 'apply_existing'], coursePlan: true }
};

const hasSetup = (addonId) => Boolean(SETUPS[addonId]);
const questionsOf = (addonId) => (SETUPS[addonId]?.questions || []).map((id) => QUESTIONS[id]);
const hasCoursePlan = (addonId) => SETUPS[addonId]?.coursePlan === true;

/** The questions for several add-ons, each once, in order. */
const questionsFor = (addonIds) => {
  const ids = [];
  for (const addonId of addonIds) for (const id of SETUPS[addonId]?.questions || []) if (!ids.includes(id)) ids.push(id);
  return ids.map((id) => QUESTIONS[id]);
};

/** An add-on's answers: valid values from `answers`, recommended defaults for the rest. */
const normaliseAnswers = (addonId, answers = {}) => Object.fromEntries((SETUPS[addonId]?.questions || []).map((id) => {
  const question = QUESTIONS[id];
  const value = answers?.[id];
  return [id, question.options.some((o) => o.value === value) ? value : question.default];
}));

const normaliseCourses = (courses) => {
  if (!Array.isArray(courses)) return undefined;
  const seen = new Set();
  return courses
    .map((c) => ({ id: Number.parseInt(c?.id, 10), level: LEVELS.includes(c?.level) ? c.level : 'none' }))
    .filter((c) => Number.isFinite(c.id) && !seen.has(c.id) && seen.add(c.id))
    .slice(0, 500);
};

// ---------------------------------------------------------------------------
// Courses and suggestions
// ---------------------------------------------------------------------------

/** The organisation's courses with whether they have a rule, and a few assessment titles. */
const organisationCourses = async (organisationId) => {
  const courses = rowsOf(await query(
    `SELECT c.id, c.name, c.code, c.integrity_policy FROM courses c
     LEFT JOIN users u ON u.id = c.owner_user_id
     WHERE c.organisation_id = ? OR u.organisation_id = ?
     ORDER BY c.name`,
    [organisationId, organisationId]
  )).slice(0, 200);
  if (!courses.length) return [];
  const ids = courses.map((c) => Number(c.id));
  const assessments = rowsOf(await query(
    `SELECT course_id, assessment_json FROM published_assessments WHERE course_id IN (${ids.map(() => '?').join(', ')}) ORDER BY id DESC`,
    ids
  )).slice(0, 400);
  const titles = new Map();
  for (const row of assessments) {
    const list = titles.get(Number(row.course_id)) || [];
    const title = clip(parseJson(row.assessment_json, {})?.title, 100);
    if (title && list.length < 5 && !list.includes(title)) list.push(title);
    titles.set(Number(row.course_id), list);
  }
  return courses.map((c) => ({
    id: Number(c.id),
    name: clip(c.name, 160),
    code: c.code ? clip(c.code, 40) : null,
    has_rule: Boolean(coursePolicy.parsePolicy(c.integrity_policy)),
    assessments: titles.get(Number(c.id)) || []
  }));
};

/** A level from the course and its assessment names (used without AI, and as the AI's fallback). */
const heuristicLevel = (course) => {
  const text = `${course.name} ${course.code || ''} ${(course.assessments || []).join(' ')}`.toLowerCase();
  if (/\b(exam|examination|final|summative|supplementary)\b/.test(text)) return { level: 'exam', reason: 'Has exams or summative assessments.' };
  if (/\b(quiz|quizzes|practice|formative|self[- ]check)\b/.test(text)) return { level: 'quiz', reason: 'Quizzes or practice work.' };
  return { level: 'test', reason: 'Standard monitoring for tests.' };
};

const buildPlanPrompt = ({ description, questions, courses }) => `You are helping the management of an educational organisation set up features of a marking and assessment platform.

About the organisation (written by management):
${description || '(not given)'}

Choose an answer for each question below, using one of its option values exactly.
${JSON.stringify(questions.map((q) => ({ id: q.id, question: q.label, options: q.options.map((o) => ({ value: o.value, meaning: o.label })), recommended: q.default })))}
${courses.length ? `
Also choose an online exam-monitoring level for each course, from its name and assessments:
- "exam": strict (full screen, copy/paste and screenshots blocked) for final, summative or high-stakes assessment
- "test": standard (full screen, everything logged) for class tests and most assessed work
- "quiz": light (logged only) for practice, formative or low-stakes work
- "none": no monitoring, e.g. for courses with no online assessments or purely project-based work
Courses: ${JSON.stringify(courses.map((c) => ({ id: c.id, name: c.name, code: c.code, assessments: c.assessments })))}
` : ''}
Keep each reason under 20 words, specific to this organisation. If the description says nothing relevant to a question, use the recommended value.

Return ONLY this JSON:
{"answers":{"question_id":"value"},"reasons":{"question_id":"short reason"},"courses":[{"id":1,"level":"test","reason":"short reason"}]}`;

/**
 * Suggested setup for add-ons: answers (with reasons) and, for monitored assessments, a level per
 * course without a rule. With `useAi`, the AI suggests from management's description; otherwise
 * (or if the AI fails) recommended defaults and a level from each course's name.
 */
const suggestSetup = async ({ organisationId, addonIds, description = '', current = {}, useAi = false, complete = null }) => {
  const questions = questionsFor(addonIds);
  const wantsCourses = addonIds.some(hasCoursePlan);
  const allCourses = wantsCourses ? await organisationCourses(organisationId) : [];
  const courses = allCourses.filter((c) => !c.has_rule);
  const answers = Object.fromEntries(questions.map((q) => [q.id, q.options.some((o) => o.value === current?.[q.id]) ? current[q.id] : q.default]));
  const reasons = {};
  let plan = courses.map((c) => ({ id: c.id, name: c.name, code: c.code, assessments: c.assessments, ...heuristicLevel(c) }));
  let aiError = null;

  if (useAi) {
    try {
      const callModel = complete || (async (prompt) => {
        const aiConfig = require('../config/ai-config');
        const aiService = require('./aiService');
        const config = aiConfig.getTaskConfig('addonSetup');
        return aiService.createCompletionWithRetry({
          provider: config.provider,
          model: config.model,
          messages: [{ role: 'user', content: prompt }],
          temperature: config.temperature,
          maxTokens: config.maxTokens,
          ...(config.provider === 'openai' || config.provider === 'ollama' ? { response_format: { type: 'json_object' } } : {})
        }, 2);
      });
      const response = await callModel(buildPlanPrompt({ description: clip(description, 1500), questions, courses: courses.slice(0, 80) }));
      const { parseAiJsonResponse } = require('./markingService');
      const parsed = parseAiJsonResponse(String(response?.content ?? response ?? '')).parsed || {};
      for (const question of questions) {
        const value = parsed.answers?.[question.id];
        if (question.options.some((o) => o.value === value)) answers[question.id] = value;
        const reason = clip(parsed.reasons?.[question.id], 200);
        if (reason) reasons[question.id] = reason;
      }
      const suggested = new Map((Array.isArray(parsed.courses) ? parsed.courses : []).map((c) => [Number(c?.id), c]));
      plan = plan.map((course) => {
        const s = suggested.get(course.id);
        return s && LEVELS.includes(s.level) ? { ...course, level: s.level, reason: clip(s.reason, 200) || course.reason } : course;
      });
    } catch (error) {
      console.warn('Add-on setup suggestion failed:', error.message);
      aiError = 'The AI could not make suggestions just now, so the recommended answers are shown.';
    }
  }

  return {
    questions,
    answers,
    reasons,
    courses: wantsCourses ? plan : undefined,
    courses_with_rules: wantsCourses ? allCourses.length - courses.length : undefined,
    ai: useAi && !aiError,
    ai_error: aiError
  };
};

// ---------------------------------------------------------------------------
// Applying a setup
// ---------------------------------------------------------------------------

/** Course monitoring rules from the plan, for the organisation's courses that have none. */
const applyMonitoring = async ({ organisationId, config }) => {
  const answers = config.answers || {};
  if (answers.course_rules !== 'suggest') return 'Course monitoring is left to lecturers.';
  const courses = await organisationCourses(organisationId);
  const available = new Map(courses.filter((c) => !c.has_rule).map((c) => [c.id, c]));
  // No plan sent: a level from each course's name.
  const plan = config.courses || [...available.values()].map((c) => ({ id: c.id, level: heuristicLevel(c).level }));
  let rules = 0;
  let applied = 0;
  for (const { id, level } of plan) {
    if (level === 'none' || !available.has(id)) continue;
    const policy = coursePolicy.normalizePolicyInput({
      settings: { enabled: true, preset: level, warn_students: answers.warn_students !== 'no' },
      required: answers.required === 'yes'
    });
    await query('UPDATE courses SET integrity_policy = ? WHERE id = ?', [JSON.stringify(policy), id]);
    rules += 1;
    if (policy.required || answers.apply_existing === 'yes') applied += await coursePolicy.applyToUnmonitored(id, policy);
  }
  if (!rules) return 'No course monitoring rules were needed.';
  return `Monitoring rules set for ${rules} course${rules === 1 ? '' : 's'}${applied ? `; ${applied} published assessment${applied === 1 ? '' : 's'} now monitored` : ''}.`;
};

const houseStyleSummary = (answers = {}) =>
  `House style: ${SPELLING_TEXT[answers.spelling] || SPELLING_TEXT.any}; referencing: ${REFERENCING_TEXT[answers.referencing] || REFERENCING_TEXT.any}.`;

/** Apply an add-on's setup; returns a one-line summary of what was done. */
const applySetup = async ({ organisationId, addonId, config }) => {
  if (addonId === 'monitored_assessments') return applyMonitoring({ organisationId, config });
  if (addonId === 'editing_check' || addonId === 'thesis_comments') return houseStyleSummary(config.answers);
  return null;
};

// ---------------------------------------------------------------------------
// House style in prompts
// ---------------------------------------------------------------------------

/** Instructions for the editing check / thesis comments from the house style answers (or null). */
const houseStyleInstructions = (answers) => {
  if (!answers) return null;
  const lines = [];
  if (answers.spelling === 'british') lines.push('The institution requires British/South African English spelling (e.g. colour, organise, programme, centre). Report American spellings as spelling issues and give the British spelling.');
  if (answers.spelling === 'american') lines.push('The institution requires American English spelling (e.g. color, organize, program, center). Report British spellings as spelling issues and give the American spelling.');
  if (REFERENCING_TEXT[answers.referencing] && answers.referencing !== 'any') {
    lines.push(`The required referencing style is ${REFERENCING_TEXT[answers.referencing]}. Check in-text citations and reference-list entries against it and report departures from it.`);
  }
  return lines.length ? lines.join('\n') : null;
};

module.exports = {
  QUESTIONS,
  LEVELS,
  LEVEL_LABELS,
  SETUPS,
  hasSetup,
  questionsOf,
  questionsFor,
  hasCoursePlan,
  normaliseAnswers,
  normaliseCourses,
  organisationCourses,
  heuristicLevel,
  suggestSetup,
  applySetup,
  houseStyleInstructions,
  houseStyleSummary
};
