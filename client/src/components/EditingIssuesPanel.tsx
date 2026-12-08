import React, { useMemo, useState } from 'react';
import { Copy } from 'lucide-react';
import type { EditingComparison, EditingIssue } from '../services/api';
import { EDITING_TYPE_LABELS, countByType, editingIssuesAsText, groupByChapter, issueType } from '../utils/editingIssues';

const TYPE_STYLES: Record<string, string> = {
  spelling: 'bg-red-100 text-red-800',
  grammar: 'bg-amber-100 text-amber-800',
  punctuation: 'bg-pink-100 text-pink-800',
  word_choice: 'bg-indigo-100 text-indigo-800',
  consistency: 'bg-sky-100 text-sky-800',
  referencing: 'bg-violet-100 text-violet-800',
  formatting: 'bg-gray-100 text-gray-700'
};

const TypeBadge = ({ type }: { type: string }) => (
  <span className={`inline-flex shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${TYPE_STYLES[type] || 'bg-gray-100 text-gray-700'}`}>
    {EDITING_TYPE_LABELS[type] || type}
  </span>
);

/** Editing-check issues listed by chapter, with a filter by issue type. */
export function EditingIssuesPanel({ issues, title, onLocate }: {
  issues: EditingIssue[];
  title?: string;
  /** Show the issue in the document preview (its page, or its words). */
  onLocate?: (target: { page?: number | null; quote?: string | null }) => void;
}) {
  const [type, setType] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const counts = useMemo(() => countByType(issues), [issues]);
  const shown = useMemo(() => (type ? issues.filter((issue) => issueType(issue) === type) : issues), [issues, type]);
  const groups = useMemo(() => groupByChapter(shown), [shown]);

  if (issues.length === 0) {
    return <p className="text-sm text-emerald-700">No spelling, grammar, punctuation, referencing or formatting issues were found.</p>;
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(editingIssuesAsText(shown, title));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <button
          type="button"
          onClick={() => setType(null)}
          className={`rounded-full border px-2.5 py-0.5 ${type === null ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-300 text-gray-700 hover:bg-gray-50'}`}
        >
          All {issues.length}
        </button>
        {counts.map((c) => (
          <button
            key={c.type}
            type="button"
            onClick={() => setType(type === c.type ? null : c.type)}
            className={`rounded-full border px-2.5 py-0.5 ${type === c.type ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-300 text-gray-700 hover:bg-gray-50'}`}
          >
            {c.label} {c.count}
          </button>
        ))}
        <span className="flex-1" />
        <button type="button" onClick={copy} className="inline-flex items-center gap-1 rounded border border-gray-300 px-2 py-0.5 text-gray-700 hover:bg-gray-50">
          <Copy className="h-3.5 w-3.5" /> {copied ? 'Copied' : 'Copy as list'}
        </button>
      </div>

      {groups.map((group) => (
        <section key={group.chapter} className="overflow-hidden rounded-lg border border-gray-200">
          <h5 className="flex items-center justify-between bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-700">
            <span>{group.chapter}</span>
            <span className="font-normal text-gray-500">{group.items.length} issue{group.items.length === 1 ? '' : 's'}</span>
          </h5>
          <ul className="divide-y divide-gray-100">
            {group.items.map((issue) => (
              <li key={issue.id} className="flex gap-2 px-3 py-2 text-sm">
                <TypeBadge type={issueType(issue)} />
                <div className="min-w-0 flex-1">
                  <p className="break-words">
                    <span className="text-red-700 line-through decoration-red-300">{issue.error_text}</span>
                    <span className="mx-1.5 text-gray-400">→</span>
                    <span className="text-emerald-800">{issue.correction}</span>
                  </p>
                  {(issue.explanation || issue.section || issue.page || onLocate) && (
                    <p className="mt-0.5 text-xs text-gray-500">
                      {[issue.explanation, issue.section, issue.page ? `p. ${issue.page}` : null].filter(Boolean).join(' · ')}
                      {onLocate && issue.error_text && (
                        <button type="button" onClick={() => onLocate({ page: issue.page ?? null, quote: issue.error_text })} className="ml-2 font-medium text-primary-700 hover:underline">
                          Show in document
                        </button>
                      )}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

const STATUS: Record<string, { label: string; className: string }> = {
  corrected: { label: 'Corrected', className: 'bg-emerald-100 text-emerald-800' },
  changed: { label: 'Rewritten or removed', className: 'bg-sky-100 text-sky-800' },
  still_present: { label: 'Still there', className: 'bg-red-100 text-red-800' }
};

/** Editing issues from the previous revision, checked against this one, by chapter. */
export function EditingComparisonPanel({ comparison, footer }: { comparison: EditingComparison; footer?: React.ReactNode }) {
  const [stillOnly, setStillOnly] = useState(false);
  const shown = stillOnly ? comparison.items.filter((item) => item.status === 'still_present') : comparison.items;
  const groups = groupByChapter(shown);
  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-700">
        Of the {comparison.previous_total} editing issue{comparison.previous_total === 1 ? '' : 's'} in revision {comparison.previous_revision ?? 'before'}:{' '}
        <span className="font-semibold text-emerald-700">{comparison.corrected} corrected</span>,{' '}
        <span className="font-semibold text-sky-700">{comparison.changed} rewritten or removed</span>,{' '}
        <span className="font-semibold text-red-700">{comparison.still_present} still there</span>.
        {' '}This revision has {comparison.current_total} issue{comparison.current_total === 1 ? '' : 's'}.
      </p>
      {comparison.items.length > 0 && (
        <label className="flex items-center gap-1.5 text-xs text-gray-600">
          <input type="checkbox" checked={stillOnly} onChange={(e) => setStillOnly(e.target.checked)} className="h-3.5 w-3.5 rounded border-gray-300 text-primary-600" />
          Only show issues still there
        </label>
      )}
      {groups.map((group) => (
        <section key={group.chapter} className="overflow-hidden rounded-lg border border-gray-200">
          <h5 className="bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-700">{group.chapter}</h5>
          <ul className="divide-y divide-gray-100">
            {group.items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-start gap-2 px-3 py-2 text-sm">
                <TypeBadge type={issueType(item)} />
                <p className="min-w-0 flex-1 break-words">
                  <span className="text-gray-800">"{item.error_text}"</span>
                  {item.correction && <span className="text-gray-500"> → {item.correction}</span>}
                </p>
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS[item.status].className}`}>{STATUS[item.status].label}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {footer}
    </div>
  );
}
