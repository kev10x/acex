import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import {
  marketplaceAPI,
  type AddonSetupInput,
  type AddonSetupSuggestion,
  type MonitoringLevel
} from '../services/api';

const LEVELS: MonitoringLevel[] = ['none', 'quiz', 'test', 'exam'];

/**
 * The setup questions of an add-on (and of what it needs), starting from recommended answers.
 * Management can describe the organisation and let the AI suggest the answers and a monitoring
 * level for each course. Reports the current answers through onChange (null while loading).
 */
export default function AddonSetupForm({ addonId, organisationId, mode, current, onChange }: {
  addonId: string;
  organisationId: number | null;
  mode: 'add' | 'configure';
  current?: Record<string, string>;
  onChange: (setup: AddonSetupInput | null) => void;
}) {
  const [suggestion, setSuggestion] = useState<AddonSetupSuggestion | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [levels, setLevels] = useState<Record<number, MonitoringLevel>>({});
  const [description, setDescription] = useState('');
  const [suggesting, setSuggesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const apply = (next: AddonSetupSuggestion) => {
    setSuggestion(next);
    setAnswers(next.answers);
    setLevels(Object.fromEntries((next.courses || []).map((c) => [c.id, c.level])));
  };

  useEffect(() => {
    let cancelled = false;
    marketplaceAPI.suggest(addonId, organisationId, { mode, current })
      .then((res) => { if (!cancelled) apply(res.data); })
      .catch((e) => { if (!cancelled) setError(e?.response?.data?.error || 'Could not load the setup questions.'); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addonId, organisationId, mode]);

  const planCourses = Boolean(suggestion?.courses) && answers.course_rules !== 'none';

  useEffect(() => {
    if (!suggestion) { onChangeRef.current(null); return; }
    onChangeRef.current({
      answers,
      ...(suggestion.courses ? { courses: planCourses ? suggestion.courses.map((c) => ({ id: c.id, level: levels[c.id] || 'none' })) : [] } : {})
    });
  }, [suggestion, answers, levels, planCourses]);

  const askAi = async () => {
    setSuggesting(true);
    setError(null);
    try {
      apply((await marketplaceAPI.suggest(addonId, organisationId, { mode, description, ai: true, current: answers })).data);
    } catch (e: any) {
      setError(e?.response?.data?.error || 'The AI could not make suggestions just now.');
    } finally {
      setSuggesting(false);
    }
  };

  if (!suggestion) {
    return error
      ? <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>
      : <p className="mt-3 flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Preparing the setup…</p>;
  }
  if (!suggestion.questions.length) return null;

  return (
    <div className="mt-4 space-y-4">
      <div className="rounded-lg bg-primary-50 p-3 ring-1 ring-inset ring-primary-100">
        <label htmlFor="addon-setup-description" className="flex items-center gap-1.5 text-sm font-medium text-primary-900">
          <Sparkles className="h-4 w-4" /> Let AI suggest the setup
        </label>
        <textarea
          id="addon-setup-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          maxLength={1500}
          placeholder="Describe your organisation, e.g. “A South African university business school; postgraduate theses use Harvard referencing; semester exams are high stakes.”"
          className="mt-2 w-full rounded-md border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500"
        />
        <button
          type="button"
          onClick={askAi}
          disabled={suggesting}
          className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-primary-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-primary-700 disabled:opacity-50"
        >
          {suggesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          {suggesting ? 'Suggesting…' : 'Suggest answers'}
        </button>
        {suggestion.ai && <p className="mt-2 text-xs text-primary-800">Suggestions filled in below. Check them before you continue.</p>}
        {suggestion.ai_error && <p className="mt-2 text-xs text-amber-800">{suggestion.ai_error}</p>}
      </div>

      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}

      {suggestion.questions.map((question) => (
        <div key={question.id}>
          <label htmlFor={`addon-q-${question.id}`} className="block text-sm font-medium text-gray-800">{question.label}</label>
          <select
            id={`addon-q-${question.id}`}
            value={answers[question.id] ?? question.default}
            onChange={(e) => setAnswers((prev) => ({ ...prev, [question.id]: e.target.value }))}
            className="mt-1 w-full rounded-md border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500"
          >
            {question.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}{option.value === question.default ? ' (recommended)' : ''}
              </option>
            ))}
          </select>
          {suggestion.reasons[question.id] && <p className="mt-1 text-xs text-gray-500">{suggestion.reasons[question.id]}</p>}
        </div>
      ))}

      {planCourses && suggestion.courses && (
        <div>
          <p className="text-sm font-medium text-gray-800">Monitoring level for each course</p>
          {suggestion.courses.length === 0 ? (
            <p className="mt-1 text-xs text-gray-500">
              {suggestion.courses_with_rules ? 'Every course already has a monitoring rule.' : 'No courses yet. Set rules later in Exam Integrity → Course rules.'}
            </p>
          ) : (
            <>
              <p className="mt-0.5 text-xs text-gray-500">
                Courses without a rule{suggestion.courses_with_rules ? ` (${suggestion.courses_with_rules} with a rule are left as they are)` : ''}.
              </p>
              <ul className="mt-2 max-h-56 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200">
                {suggestion.courses.map((course) => (
                  <li key={course.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-gray-900">{course.name}{course.code ? <span className="text-gray-500"> · {course.code}</span> : null}</p>
                      {course.reason && <p className="text-[11px] text-gray-500">{course.reason}</p>}
                    </div>
                    <select
                      aria-label={`Monitoring for ${course.name}`}
                      value={levels[course.id] || 'none'}
                      onChange={(e) => setLevels((prev) => ({ ...prev, [course.id]: e.target.value as MonitoringLevel }))}
                      className="rounded-md border-gray-300 py-1 text-xs shadow-sm focus:border-primary-500 focus:ring-primary-500"
                    >
                      {LEVELS.map((level) => <option key={level} value={level}>{suggestion.level_labels[level] || level}</option>)}
                    </select>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
