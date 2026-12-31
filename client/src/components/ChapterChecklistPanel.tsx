import React, { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, CircleDashed, XCircle } from 'lucide-react';
import type { ChapterAssessment, ChapterChecklistItem } from '../services/api';

const STATUS: Record<ChapterChecklistItem['status'], { label: string; className: string; Icon: typeof CheckCircle2 }> = {
  met: { label: 'Met', className: 'text-emerald-700', Icon: CheckCircle2 },
  partly: { label: 'Partly met', className: 'text-amber-700', Icon: CircleDashed },
  not_found: { label: 'Not found', className: 'text-red-700', Icon: XCircle }
};

/**
 * A long thesis read chapter by chapter: each rubric criterion as checklist items, whether they
 * were met and in which chapter, with the quoted evidence, and the parts that were read.
 */
export default function ChapterChecklistPanel({ assessment, onLocate }: {
  assessment: ChapterAssessment;
  /** Show a quote in the document preview. */
  onLocate?: (target: { quote: string }) => void;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [showParts, setShowParts] = useState(false);
  const items = assessment.checklist.flatMap((c) => c.items);
  const count = (status: ChapterChecklistItem['status']) => items.filter((i) => i.status === status).length;
  const unassessed = assessment.parts.filter((p) => !p.assessed);
  const toggle = (id: string) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="space-y-3">
      <div>
        <h4 className="text-sm font-semibold text-gray-800">Checked chapter by chapter</h4>
        <p className="mt-0.5 text-xs text-gray-600">
          This document was too long to read in one pass, so each of its {assessment.parts.length} parts was checked against the rubric as a checklist, and the marks were given from that evidence.
          {' '}{count('met')} items met · {count('partly')} partly · {count('not_found')} not found.
        </p>
        {unassessed.length > 0 && (
          <p className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900">
            Not assessed: {unassessed.map((p) => p.title).join('; ')}. Items that could be there were not counted as missing.
          </p>
        )}
      </div>

      {assessment.checklist.map((criterion) => (
        <section key={criterion.criterion} className="rounded-lg border border-gray-200">
          <h5 className="flex items-center justify-between gap-2 border-b border-gray-100 bg-gray-50 px-3 py-1.5 text-xs font-semibold text-gray-700">
            <span>{criterion.criterion}</span>
            <span className="font-normal text-gray-500">{criterion.max_points} pts</span>
          </h5>
          <ul className="divide-y divide-gray-100">
            {criterion.items.map((item) => {
              const status = STATUS[item.status] || STATUS.not_found;
              const expandable = item.evidence.length > 0;
              return (
                <li key={item.id} className="px-3 py-2 text-sm">
                  <button
                    type="button"
                    onClick={() => expandable && toggle(item.id)}
                    className={`flex w-full items-start gap-2 text-left ${expandable ? '' : 'cursor-default'}`}
                    aria-expanded={expandable ? open.has(item.id) : undefined}
                  >
                    <status.Icon className={`mt-0.5 h-4 w-4 flex-shrink-0 ${status.className}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="text-gray-900">{item.look_for}</span>
                      <span className={`ml-2 text-xs font-medium ${status.className}`}>{status.label}</span>
                      {item.found_in.length > 0 && <span className="block text-xs text-gray-500">{item.found_in.join(' · ')}</span>}
                    </span>
                    {expandable && (open.has(item.id)
                      ? <ChevronDown className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-400" />
                      : <ChevronRight className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-400" />)}
                  </button>
                  {expandable && open.has(item.id) && (
                    <ul className="mt-2 space-y-1.5 pl-6">
                      {item.evidence.map((e, i) => (
                        <li key={i} className="text-xs text-gray-700">
                          <p className="break-words border-l-2 border-gray-300 pl-2 italic">“{e.quote}”</p>
                          <p className="mt-0.5 text-gray-500">
                            {e.part}{e.status === 'partly' ? ' (partly)' : ''}{e.note ? ` · ${e.note}` : ''}
                            {onLocate && e.quote && (
                              <button type="button" onClick={() => onLocate({ quote: e.quote })} className="ml-2 font-medium text-primary-700 hover:underline">Show in document</button>
                            )}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <div>
        <button type="button" onClick={() => setShowParts((v) => !v)} className="text-xs font-medium text-primary-700 hover:underline">
          {showParts ? 'Hide' : 'Show'} the parts that were read ({assessment.parts.length})
        </button>
        {showParts && (
          <ol className="mt-2 space-y-1.5 text-xs text-gray-700">
            {assessment.parts.map((p, i) => (
              <li key={i}>
                <span className="font-medium text-gray-900">{p.title}</span>
                <span className="text-gray-500"> · {p.characters.toLocaleString()} characters{p.assessed ? '' : ' · not assessed'}</span>
                {p.summary && <p className="mt-0.5 text-gray-600">{p.summary}</p>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
