import React, { useState } from 'react';
import { Copy, Download, Loader2, RefreshCw } from 'lucide-react';
import type { ImprovementPlan, ImprovementRow } from '../services/api';
import { improvementsAsCsv, improvementsAsTsv, priorityLabel, startsSection } from '../utils/improvementPlan';

const PRIORITY_STYLES: Record<string, string> = {
  high: 'bg-red-100 text-red-800',
  medium: 'bg-amber-100 text-amber-800',
  low: 'bg-gray-100 text-gray-700'
};

/**
 * "Improvements to be made": the changes for the next revision, by section, in document order.
 * onBuild (staff) builds the table, or rebuilds it; it is built in the background.
 */
export default function ImprovementsTable({
  plan,
  title,
  onBuild
}: {
  plan: ImprovementPlan | null | undefined;
  title?: string;
  onBuild?: () => Promise<void>;
}) {
  const [highOnly, setHighOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const build = async () => {
    if (!onBuild) return;
    setBusy(true);
    setError(null);
    try {
      await onBuild();
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not start building the table.');
    } finally {
      setBusy(false);
    }
  };

  const buildButton = (label: string) => onBuild && (
    <button
      type="button"
      onClick={build}
      disabled={busy}
      className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
    >
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} {label}
    </button>
  );

  if (!plan || plan.status === 'failed') {
    return (
      <div className="space-y-2 text-sm text-gray-700">
        <p>
          {plan?.status === 'failed'
            ? <span className="text-red-700">The table could not be built: {plan.error || 'unknown error'}</span>
            : 'There is no improvements table for this revision yet (it was marked before the table existed).'}
        </p>
        {buildButton(plan?.status === 'failed' ? 'Try again' : 'Build the table')}
        {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
      </div>
    );
  }
  if (plan.status === 'generating') {
    return (
      <p className="flex items-center gap-2 text-sm text-gray-600">
        <Loader2 className="h-4 w-4 animate-spin text-primary-600" /> Building the table of improvements… this can take a minute.
      </p>
    );
  }

  const rows: ImprovementRow[] = highOnly ? plan.rows.filter((row) => row.priority === 'high') : plan.rows;
  const highCount = plan.rows.filter((row) => row.priority === 'high').length;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(improvementsAsTsv(rows));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };
  const download = () => {
    const blob = new Blob([`﻿${improvementsAsCsv(rows)}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(title || 'improvements').replace(/[^\w.-]+/g, '-').slice(0, 80)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <p className="text-sm text-gray-700">
          {plan.rows.length} change{plan.rows.length === 1 ? '' : 's'} for the next revision{highCount ? `, ${highCount} high priority` : ''}.
        </p>
        <span className="flex-1" />
        <label className="flex items-center gap-1.5 text-gray-600">
          <input type="checkbox" checked={highOnly} onChange={(e) => setHighOnly(e.target.checked)} className="h-3.5 w-3.5 rounded border-gray-300 text-primary-600" />
          High priority only
        </label>
        <button type="button" onClick={copy} className="inline-flex items-center gap-1 rounded border border-gray-300 px-2 py-1 text-gray-700 hover:bg-gray-50" title="Copy as a table to paste into Word or Excel">
          <Copy className="h-3.5 w-3.5" /> {copied ? 'Copied' : 'Copy table'}
        </button>
        <button type="button" onClick={download} className="inline-flex items-center gap-1 rounded border border-gray-300 px-2 py-1 text-gray-700 hover:bg-gray-50">
          <Download className="h-3.5 w-3.5" /> Download CSV
        </button>
        {buildButton('Rebuild')}
      </div>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}

      {/* Phones: cards grouped by section, the change to make first. */}
      <div className="space-y-3 sm:hidden">
        {rows.map((row, index) => (
          <React.Fragment key={row.id}>
            {startsSection(rows, index) && <h5 className="pt-1 text-xs font-semibold uppercase tracking-wide text-gray-500">{row.section}</h5>}
            <div className="rounded-lg border border-gray-200 p-3">
              <div className="mb-1 flex items-center gap-2">
                <span className={`inline-flex rounded px-1.5 py-0.5 text-xs font-medium ${PRIORITY_STYLES[row.priority] || PRIORITY_STYLES.low}`}>{priorityLabel(row.priority)}</span>
                {row.criterion && <span className="text-xs text-gray-500">{row.criterion}</span>}
              </div>
              <p className="text-sm font-medium text-gray-900">{row.change}</p>
              {row.issue && <p className="mt-1 text-xs text-gray-600">Why: {row.issue}</p>}
            </div>
          </React.Fragment>
        ))}
        {rows.length === 0 && <p className="text-sm text-gray-500">No high-priority changes.</p>}
      </div>

      <div className="hidden overflow-x-auto rounded-lg border border-gray-200 sm:block">
        <table className="min-w-[44rem] w-full table-fixed border-collapse text-left text-sm">
          <caption className="sr-only">Improvements to be made</caption>
          <colgroup>
            <col className="w-[18%]" />
            <col className="w-[27%]" />
            <col className="w-[35%]" />
            <col className="w-[9%]" />
            <col className="w-[11%]" />
          </colgroup>
          <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
            <tr>
              <th scope="col" className="px-3 py-2 font-semibold">Section</th>
              <th scope="col" className="px-3 py-2 font-semibold">What needs to improve</th>
              <th scope="col" className="px-3 py-2 font-semibold">Change to make</th>
              <th scope="col" className="px-3 py-2 font-semibold">Priority</th>
              <th scope="col" className="px-3 py-2 font-semibold">Criterion</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const first = startsSection(rows, index);
              return (
                <tr key={row.id} className={`align-top ${first ? 'border-t border-gray-200' : ''}`}>
                  <td className="px-3 py-2 font-medium text-gray-800">{first ? row.section : <span className="sr-only">{row.section}</span>}</td>
                  <td className="px-3 py-2 text-gray-700">{row.issue}</td>
                  <td className="px-3 py-2 text-gray-900">{row.change}</td>
                  <td className="px-3 py-2">
                    <span className={`inline-flex rounded px-1.5 py-0.5 text-xs font-medium ${PRIORITY_STYLES[row.priority] || PRIORITY_STYLES.low}`}>{priorityLabel(row.priority)}</span>
                  </td>
                  <td className="px-3 py-2 text-xs text-gray-600">{row.criterion || '—'}</td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr><td colSpan={5} className="px-3 py-4 text-center text-sm text-gray-500">No high-priority changes.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
