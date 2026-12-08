import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Loader2,
  Plus,
  TrendingUp,
  Upload,
  X,
  XCircle
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAddon } from '../utils/addons';
import ReviewCommentsPanel from './ReviewCommentsPanel';
import { EditingComparisonPanel, EditingIssuesPanel } from './EditingIssuesPanel';
import ImprovementsTable from './ImprovementsTable';
import DocumentChatWidget from './DocumentChatWidget';
import {
  revisionsApi,
  type RevisionChanges,
  type RevisionComparison,
  type EditingComparison,
  type RevisionCheckType,
  type RevisionFeedbackCheck,
  type RevisionSeriesListItem,
  type RevisionSubmission,
  type RevisionSeries
} from '../services/api';
import api from '../services/api';
import { getApiErrorMessage } from '../services/api';

interface Rubric {
  id: number;
  name: string;
  total_points: number;
}

// ─── Progress Bar ─────────────────────────────────────────────────────────────

function ProgressBar({ score, baseline }: { score: number; baseline?: number }) {
  const color =
    score >= 75 ? 'bg-emerald-500' :
    score >= 50 ? 'bg-amber-500' :
    score >= 25 ? 'bg-orange-500' : 'bg-red-500';

  return (
    <div className="relative w-full">
      <div className="w-full bg-gray-200 rounded-full h-3 overflow-hidden">
        <div
          className={`h-3 rounded-full transition-all duration-700 ${color}`}
          style={{ width: `${Math.min(100, Math.max(0, score))}%` }}
        />
        {baseline !== undefined && baseline > 0 && (
          <div
            className="absolute top-0 h-3 w-0.5 bg-gray-500 opacity-60"
            style={{ left: `${Math.min(100, baseline)}%` }}
            title={`Baseline: ${baseline}%`}
          />
        )}
      </div>
      <span className="text-xs font-semibold text-gray-700 mt-0.5 block text-right">
        {score.toFixed(1)}%
      </span>
    </div>
  );
}

// ─── Score Table ──────────────────────────────────────────────────────────────

function ScoreTable({ scores, totalScore, totalPoints }: {
  scores: RevisionSubmission['scores'];
  totalScore: number;
  totalPoints: number;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="bg-gray-50 text-gray-600 uppercase text-xs tracking-wide">
            <th className="text-left px-3 py-2 font-medium border-b">Criterion</th>
            <th className="text-center px-3 py-2 font-medium border-b w-24">Score</th>
            <th className="text-left px-3 py-2 font-medium border-b">Feedback</th>
          </tr>
        </thead>
        <tbody>
          {scores.map((s, i) => (
            <tr key={i} className="border-b last:border-0 hover:bg-gray-50">
              <td className="px-3 py-2 font-medium text-gray-800 align-top">{s.criterion_name}</td>
              <td className="px-3 py-2 text-center align-top whitespace-nowrap">
                <span className="font-semibold">{s.points_awarded}</span>
                <span className="text-gray-400">/{s.max_points}</span>
              </td>
              <td className="px-3 py-2 text-gray-600 align-top">{s.feedback}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-gray-50 font-semibold">
            <td className="px-3 py-2">Total</td>
            <td className="px-3 py-2 text-center">
              {totalScore}/{totalPoints}
            </td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

// ─── Previous feedback check ──────────────────────────────────────────────────

const FEEDBACK_STATUS: Record<string, { label: string; className: string }> = {
  addressed: { label: 'Addressed', className: 'bg-emerald-100 text-emerald-800' },
  partly_addressed: { label: 'Partly addressed', className: 'bg-amber-100 text-amber-800' },
  not_addressed: { label: 'Not addressed', className: 'bg-red-100 text-red-800' }
};

function PreviousFeedbackCheck({ items }: { items: RevisionFeedbackCheck[] }) {
  const count = (status: string) => items.filter((item) => item.status === status).length;
  return (
    <div>
      <h4 className="mb-1 text-sm font-semibold text-gray-800">Feedback from the previous revision</h4>
      <p className="mb-2 text-xs text-gray-500">
        {count('addressed')} addressed · {count('partly_addressed')} partly · {count('not_addressed')} not addressed
        {items.some((item) => !item.status) ? ` · ${items.filter((item) => !item.status).length} not checked` : ''}
      </p>
      <ul className="space-y-1.5">
        {items.map((item) => {
          const status = item.status ? FEEDBACK_STATUS[item.status] : null;
          return (
            <li key={item.id} className="rounded-md border border-gray-200 px-3 py-2 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="min-w-0 flex-1 text-gray-800">
                  <span className="font-semibold">{item.id}.</span>{' '}
                  {item.location && <span className="text-gray-500">[{item.location}] </span>}
                  {item.comment}
                </p>
                <span className={`shrink-0 rounded px-1.5 py-0.5 font-medium ${status?.className || 'bg-gray-100 text-gray-600'}`}>
                  {status?.label || 'Not checked'}
                </span>
              </div>
              {item.note && <p className="mt-1 text-gray-600">{item.note}</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ─── Changes (sentence diff) ──────────────────────────────────────────────────

function ChangesPanel({ changes }: { changes: RevisionChanges }) {
  const { stats } = changes;
  if (changes.mode === 'identical') {
    return <p className="text-sm text-gray-600">No changes: this revision has the same text as the previous one.</p>;
  }
  return (
    <div className="space-y-3">
      <p className="text-xs text-gray-600">
        {stats.added} sentence{stats.added === 1 ? '' : 's'} added, {stats.removed} removed, {stats.unchanged} unchanged
        ({stats.change_density}% changed){changes.mode === 'rewrite' ? '. Substantially rewritten.' : '.'}
        {' '}A changed sentence shows as removed then added.
      </p>
      {changes.blocks.map((block, index) => (
        <div key={index} className="overflow-hidden rounded-md border border-gray-200 text-xs leading-relaxed">
          {block.before_context.map((text, i) => <p key={`b${i}`} className="px-3 py-1 text-gray-500">{text}</p>)}
          {block.removed.map((text, i) => (
            <p key={`r${i}`} className="bg-red-50 px-3 py-1 text-red-800 line-through decoration-red-300"><span className="mr-1 font-mono no-underline">−</span>{text}</p>
          ))}
          {block.added.map((text, i) => (
            <p key={`a${i}`} className="bg-emerald-50 px-3 py-1 text-emerald-900"><span className="mr-1 font-mono">+</span>{text}</p>
          ))}
          {block.after_context.map((text, i) => <p key={`f${i}`} className="px-3 py-1 text-gray-500">{text}</p>)}
        </div>
      ))}
      {changes.truncated && <p className="text-xs text-gray-500">Only the first {changes.blocks.length} changes are shown.</p>}
    </div>
  );
}

// ─── Comparison Panel ─────────────────────────────────────────────────────────

// Comparisons saved before the fix only carry this text when the AI reply could not be read.
const LEGACY_FAILURE = 'Comparison analysis could not be parsed.';

function RecompareButton({ onRecompare }: { onRecompare: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRecompare();
    } catch (e) {
      setError(getApiErrorMessage(e, 'The comparison failed again. Please try later.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={run}
        disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
      >
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {busy ? 'Comparing… (this can take a minute)' : 'Re-run comparison'}
      </button>
      {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
    </span>
  );
}

function ComparisonPanel({ comparison, onRecompare }: { comparison: RevisionComparison; onRecompare?: () => Promise<void> }) {
  const failed = comparison.analysis_failed || comparison.narrative_summary === LEGACY_FAILURE;
  if (failed) {
    return (
      <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <p>The AI's analysis of this revision could not be read, so there is no summary or feedback check.{comparison.changes ? ' The Changes tab still shows what changed.' : ''}</p>
        {onRecompare && <RecompareButton onRecompare={onRecompare} />}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {comparison.narrative_summary && (
        <p className="text-sm text-gray-700 bg-primary-50 border border-primary-100 rounded-lg px-4 py-3 leading-relaxed">
          {comparison.narrative_summary}
        </p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {comparison.improved_criteria.length > 0 && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
            <div className="flex items-center gap-1.5 mb-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
              <span className="text-xs font-semibold text-emerald-700 uppercase tracking-wide">Improved</span>
            </div>
            <ul className="space-y-2">
              {comparison.improved_criteria.map((c, i) => (
                <li key={i} className="text-xs text-emerald-800">
                  <span className="font-semibold">{c.criterion}:</span> {c.detail}
                </li>
              ))}
            </ul>
          </div>
        )}

        {comparison.unchanged_criteria.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
            <div className="flex items-center gap-1.5 mb-2">
              <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
              <span className="text-xs font-semibold text-amber-700 uppercase tracking-wide">Still Needs Work</span>
            </div>
            <ul className="space-y-2">
              {comparison.unchanged_criteria.map((c, i) => (
                <li key={i} className="text-xs text-amber-800">
                  <span className="font-semibold">{c.criterion}:</span> {c.detail}
                </li>
              ))}
            </ul>
          </div>
        )}

        {comparison.regressed_criteria.length > 0 && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3">
            <div className="flex items-center gap-1.5 mb-2">
              <XCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
              <span className="text-xs font-semibold text-red-700 uppercase tracking-wide">Regressed</span>
            </div>
            <ul className="space-y-2">
              {comparison.regressed_criteria.map((c, i) => (
                <li key={i} className="text-xs text-red-800">
                  <span className="font-semibold">{c.criterion}:</span> {c.detail}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {comparison.previous_feedback && comparison.previous_feedback.length > 0 && (
        <PreviousFeedbackCheck items={comparison.previous_feedback} />
      )}

      {(comparison.key_improvement || comparison.key_remaining_issue) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-1">
          {comparison.key_improvement && (
            <div className="flex gap-2 items-start text-sm text-gray-700">
              <CheckCircle2 className="w-4 h-4 text-emerald-500 mt-0.5 flex-shrink-0" />
              <div><span className="font-semibold">Top improvement:</span> {comparison.key_improvement}</div>
            </div>
          )}
          {comparison.key_remaining_issue && (
            <div className="flex gap-2 items-start text-sm text-gray-700">
              <AlertCircle className="w-4 h-4 text-amber-500 mt-0.5 flex-shrink-0" />
              <div><span className="font-semibold">Focus area:</span> {comparison.key_remaining_issue}</div>
            </div>
          )}
        </div>
      )}

      {onRecompare && (
        <div className="border-t border-gray-100 pt-3">
          <RecompareButton onRecompare={onRecompare} />
        </div>
      )}
    </div>
  );
}

// ─── Revision still being processed, or failed ────────────────────────────────

export function PendingRevisionCard({ revision, onRetry }: { revision: RevisionSubmission; onRetry?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editing = revision.check_type === 'editing';
  const failed = revision.status === 'failed';
  const retry = async () => {
    if (!onRetry) return;
    setBusy(true);
    setError(null);
    try {
      await onRetry();
    } catch (e) {
      setError(getApiErrorMessage(e, 'Could not restart it.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 ${failed ? 'border-red-200 bg-red-50' : 'border-primary-200 bg-primary-50/50'}`}>
      <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-primary-100 text-sm font-bold text-primary-700">
        {revision.revision_number}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-gray-800">
          Revision {revision.revision_number}
          {editing && <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-xs font-normal text-sky-800">editing check</span>}
          <span className="ml-2 text-xs font-normal text-gray-400">{revision.filename}</span>
        </p>
        {failed ? (
          <p className="mt-0.5 text-xs text-red-700">Failed: {revision.error_message || 'processing failed.'}</p>
        ) : (
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-gray-600">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-primary-600" />
            {editing ? 'Checking spelling, grammar and referencing…' : 'Marking…'} This continues if you leave the page; long documents can take several minutes.
          </p>
        )}
        {error && <p role="alert" className="mt-1 text-xs text-red-700">{error}</p>}
      </div>
      {failed && onRetry && (
        <button
          type="button"
          onClick={retry}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Retry
        </button>
      )}
    </div>
  );
}

// ─── Revision Card ────────────────────────────────────────────────────────────

function RevisionCard({
  revision,
  totalPoints,
  baseline,
  isExpanded,
  onToggle,
  onRecompare,
  onBuildImprovements
}: {
  revision: RevisionSubmission;
  totalPoints: number;
  baseline?: number;
  isExpanded: boolean;
  onToggle: () => void;
  onRecompare?: () => Promise<void>;
  onBuildImprovements?: () => Promise<void>;
}) {
  const { user } = useAuth();
  // Revision 2+ can always be compared again by staff, also when the comparison failed outright.
  const canCompare = revision.revision_number > 1 && Boolean(onRecompare);
  // An editing check has language issues only: no rubric scores, progress or criterion comparison.
  const isEditing = revision.check_type === 'editing';
  const editingComparison = isEditing ? (revision.comparison as unknown as EditingComparison | null) : null;
  const fullComparison = isEditing ? null : revision.comparison;
  const issues = revision.language_errors || [];
  const [activeTab, setActiveTab] = useState<'scores' | 'improvements' | 'feedback' | 'comments' | 'comparison' | 'changes' | 'editing'>(isEditing ? 'editing' : 'scores');
  const hasComments = Boolean(revision.review_comments && revision.review_comments.length > 0);
  const tabs = isEditing
    ? ['editing', ...(revision.comparison || canCompare ? ['comparison'] : [])]
    : [
      'scores',
      ...(hasAddon(user, 'improvement_table') ? ['improvements'] : []),
      'feedback',
      ...(hasComments ? ['comments'] : []),
      ...(fullComparison || canCompare ? ['comparison'] : []),
      ...(fullComparison?.changes ? ['changes'] : [])
    ];
  const tabLabel: Record<string, string> = {
    improvements: 'Improvements to be made',
    comments: 'Detailed comments',
    comparison: 'Vs. Previous',
    changes: 'Changes',
    editing: `Editing issues (${issues.length})`
  };

  return (
    <div className="border border-gray-200 rounded-xl overflow-hidden">
      <button
        onClick={onToggle}
        className="w-full flex items-center gap-3 px-4 py-3 bg-white hover:bg-gray-50 text-left transition-colors"
      >
        <span className="flex-shrink-0 w-7 h-7 rounded-full bg-primary-100 text-primary-700 font-bold text-sm flex items-center justify-center">
          {revision.revision_number}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-gray-800">
              Revision {revision.revision_number}
            </span>
            <span className="text-xs text-gray-400">
              {new Date(revision.uploaded_at).toLocaleDateString()}
            </span>
            {isEditing ? (
              <span className="text-xs bg-sky-100 text-sky-800 rounded px-1.5 py-0.5">editing check</span>
            ) : revision.revision_number === 1 && (
              <span className="text-xs bg-gray-100 text-gray-500 rounded px-1.5 py-0.5">baseline</span>
            )}
          </div>
          {isEditing ? (
            <p className="mt-1 text-xs text-gray-500">
              {issues.length} issue{issues.length === 1 ? '' : 's'}
              {editingComparison ? ` · ${editingComparison.corrected} of ${editingComparison.previous_total} earlier issues corrected` : ''}
            </p>
          ) : (
            <div className="mt-1 w-48">
              <ProgressBar score={revision.progress_score ?? 0} baseline={revision.revision_number > 1 ? baseline : undefined} />
            </div>
          )}
        </div>
        <div className="text-right flex-shrink-0 mr-2">
          <span className="text-sm font-semibold text-gray-700">
            {isEditing ? `${issues.length} issue${issues.length === 1 ? '' : 's'}` : `${revision.total_score ?? 0}/${totalPoints}`}
          </span>
        </div>
        {isExpanded ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
      </button>

      {isExpanded && (
        <div className="border-t border-gray-200">
          <div className="flex border-b border-gray-200 bg-gray-50">
            {tabs.map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab as typeof activeTab)}
                className={`px-4 py-2 text-xs font-semibold capitalize transition-colors ${
                  activeTab === tab
                    ? 'border-b-2 border-primary-600 text-primary-700 bg-white'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                {tabLabel[tab] || tab}
              </button>
            ))}
          </div>
          <div className="p-4 bg-white">
            {activeTab === 'editing' && (
              <EditingIssuesPanel issues={issues} title={`Revision ${revision.revision_number}${revision.filename ? ` – ${revision.filename}` : ''}: editing issues`} />
            )}
            {activeTab === 'comparison' && editingComparison && (
              <EditingComparisonPanel
                comparison={editingComparison}
                footer={canCompare && onRecompare ? <div className="border-t border-gray-100 pt-3"><RecompareButton onRecompare={onRecompare} /></div> : undefined}
              />
            )}
            {activeTab === 'improvements' && (
              <ImprovementsTable
                plan={revision.improvement_plan}
                title={`Revision ${revision.revision_number} improvements${revision.filename ? ` - ${revision.filename}` : ''}`}
                onBuild={onBuildImprovements}
              />
            )}
            {activeTab === 'scores' && (
              <ScoreTable scores={revision.scores} totalScore={revision.total_score ?? 0} totalPoints={totalPoints} />
            )}
            {activeTab === 'feedback' && (
              <p className="text-sm text-gray-700 leading-relaxed whitespace-pre-wrap">
                {revision.overall_feedback || 'No feedback available.'}
              </p>
            )}
            {activeTab === 'comments' && revision.review_comments && (
              <ReviewCommentsPanel comments={revision.review_comments} title={`Revision ${revision.revision_number}${revision.filename ? ` – ${revision.filename}` : ''}`} />
            )}
            {activeTab === 'comparison' && fullComparison && (
              <ComparisonPanel comparison={fullComparison} onRecompare={canCompare ? onRecompare : undefined} />
            )}
            {activeTab === 'comparison' && !revision.comparison && onRecompare && (
              <div className="space-y-2 text-sm text-gray-700">
                <p>This revision has not been compared with the previous one.</p>
                <RecompareButton onRecompare={onRecompare} />
              </div>
            )}
            {activeTab === 'changes' && fullComparison?.changes && (
              <ChangesPanel changes={fullComparison.changes} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Series Detail View ───────────────────────────────────────────────────────

function SeriesDetail({
  series,
  onUpload,
  onBack,
  uploading,
  uploadError,
  readOnly,
  onRecompare,
  onRetry,
  onBuildImprovements
}: {
  series: RevisionSeries & { revisions: RevisionSubmission[] };
  onUpload: (file: File, checkType: RevisionCheckType) => void;
  onBack: () => void;
  uploading: boolean;
  uploadError: string | null;
  readOnly: boolean;
  onRecompare: (revisionNumber: number) => Promise<void>;
  onRetry: (revisionNumber: number) => Promise<void>;
  onBuildImprovements: (revisionNumber: number) => Promise<void>;
}) {
  const { user } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);
  const [expandedRevisions, setExpandedRevisions] = useState<Set<number>>(new Set());

  const toggleRevision = (revNum: number) => {
    setExpandedRevisions(prev => {
      const next = new Set(prev);
      if (next.has(revNum)) next.delete(revNum);
      else next.add(revNum);
      return next;
    });
  };

  // Progress comes from fully marked revisions; editing checks have no score.
  const marked = series.revisions.filter((r) => r.check_type !== 'editing' && r.progress_score != null);
  const baseline = marked[0]?.progress_score ?? undefined;
  const latest = marked[marked.length - 1]?.progress_score ?? 0;
  const delta = marked.length > 1 ? latest - (baseline ?? 0) : null;
  const [checkType, setCheckType] = useState<RevisionCheckType>('full');

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) onUpload(file, checkType);
  }, [onUpload, checkType]);

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex items-start gap-3">
        <button onClick={onBack} className="text-gray-400 hover:text-gray-600 mt-0.5">
          <ChevronRight className="w-5 h-5 rotate-180" />
        </button>
        <div className="flex-1">
          <h2 className="text-lg font-semibold text-gray-900">{series.name}</h2>
          <p className="text-sm text-gray-500">{series.student_name} · {series.rubric_name}</p>
        </div>
        <div className="text-right">
          {marked.length > 0 ? (
            <div className="text-2xl font-bold text-gray-900">{latest.toFixed(1)}%</div>
          ) : (
            <div className="text-sm text-gray-500">No marked revisions yet</div>
          )}
          {delta !== null && (
            <div className={`text-sm font-semibold ${delta >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
              {delta >= 0 ? '+' : ''}{delta.toFixed(1)}% since v1
            </div>
          )}
        </div>
      </div>

      {/* Overall progress bar */}
      {marked.length > 0 && <ProgressBar score={latest} baseline={baseline} />}

      {/* What to do with the next upload — staff only */}
      {!readOnly && (
        <div role="radiogroup" aria-label="Check to run on the next upload" className="flex flex-wrap gap-2 text-sm">
          {([
            ['full', 'Full marking', 'Marks against the rubric and compares with the previous marking'],
            ['editing', 'Editing check only', 'Spelling, grammar, punctuation and referencing, listed by chapter; no marks']
          ] as const).filter(([value]) => value === 'full' || hasAddon(user, 'editing_check')).map(([value, label, hint]) => (
            <label
              key={value}
              className={`flex min-w-[14rem] flex-1 cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 ${checkType === value ? 'border-primary-500 bg-primary-50' : 'border-gray-200 hover:bg-gray-50'}`}
            >
              <input
                type="radio"
                name="revision-check-type"
                value={value}
                checked={checkType === value}
                onChange={() => setCheckType(value)}
                disabled={uploading}
                className="mt-0.5 text-primary-600 focus:ring-primary-500"
              />
              <span>
                <span className="block font-medium text-gray-800">{label}</span>
                <span className="block text-xs text-gray-500">{hint}</span>
              </span>
            </label>
          ))}
        </div>
      )}

      {/* Upload drop zone — staff only */}
      {!readOnly && (
        <div
          onDragOver={e => e.preventDefault()}
          onDrop={handleDrop}
          className="border-2 border-dashed border-gray-300 rounded-xl p-5 text-center hover:border-primary-400 transition-colors cursor-pointer"
          onClick={() => fileRef.current?.click()}
        >
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,.doc,.docx,.txt"
            className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) onUpload(f, checkType); e.target.value = ''; }}
          />
          {uploading ? (
            <div className="flex flex-col items-center gap-2">
              <Loader2 className="w-7 h-7 text-primary-500 animate-spin" />
              <p className="text-sm text-gray-500">
                Uploading…
              </p>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2">
              <Upload className="w-7 h-7 text-gray-400" />
              <p className="text-sm font-medium text-gray-600">
                {checkType === 'editing' ? 'Drop a revision here for an editing check, or click to browse' : 'Drop a new revision here or click to browse'}
              </p>
              <p className="text-xs text-gray-400">PDF, DOCX, DOC, TXT</p>
            </div>
          )}
        </div>
      )}

      {uploadError && (
        <div className="flex items-center gap-2 text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          {uploadError}
        </div>
      )}

      {/* Revision timeline */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-gray-700 uppercase tracking-wide">
          Revisions ({series.revisions.length})
        </h3>
        {series.revisions.length === 0 ? (
          <p className="text-sm text-gray-400">No revisions yet. Upload the first document above.</p>
        ) : (
          [...series.revisions].reverse().map(rev => (rev.status === 'processing' || rev.status === 'failed') ? (
            <PendingRevisionCard
              key={`${rev.id}-${rev.status}`}
              revision={rev}
              onRetry={readOnly ? undefined : () => onRetry(rev.revision_number)}
            />
          ) : (
            <RevisionCard
              key={rev.id}
              revision={rev}
              totalPoints={series.total_points}
              baseline={baseline}
              isExpanded={expandedRevisions.has(rev.revision_number)}
              onToggle={() => toggleRevision(rev.revision_number)}
              onRecompare={readOnly ? undefined : () => onRecompare(rev.revision_number)}
              onBuildImprovements={readOnly ? undefined : () => onBuildImprovements(rev.revision_number)}
            />
          ))
        )}
      </div>
      {!readOnly && hasAddon(user, 'document_chat') && series.revisions.some((r) => !r.status || r.status === 'completed') && <RevisionChat series={series} />}
    </div>
  );
}

// ─── Lecturer chat about a revision ───────────────────────────────────────────

function RevisionChat({ series }: { series: RevisionSeries & { revisions: RevisionSubmission[] } }) {
  const processed = series.revisions.filter((r) => !r.status || r.status === 'completed');
  const latest = (processed[processed.length - 1] || series.revisions[series.revisions.length - 1]).revision_number;
  const [revisionNumber, setRevisionNumber] = useState(latest);
  // Follow the newest revision when one is uploaded.
  useEffect(() => { setRevisionNumber(latest); }, [series.id, latest]);
  const current = series.revisions.find((r) => r.revision_number === revisionNumber);

  return (
    <DocumentChatWidget
      contextKey={`series-${series.id}-revision-${revisionNumber}`}
      title={`${series.name}: revision ${revisionNumber}`}
      subtitle={[series.student_name, current?.filename].filter(Boolean).join(' · ') || undefined}
      headerExtra={processed.length > 1 ? (
        <label className="flex items-center gap-2">
          <span className="text-primary-100">Revision</span>
          <select
            value={revisionNumber}
            onChange={(e) => setRevisionNumber(Number(e.target.value))}
            className="rounded border-0 bg-primary-600 py-0.5 pl-2 pr-7 text-xs text-white focus:ring-2 focus:ring-white"
          >
            {[...processed].reverse().map((r) => (
              <option key={r.revision_number} value={r.revision_number}>
                {r.revision_number}{r.revision_number === latest ? ' (latest)' : ''}
              </option>
            ))}
          </select>
        </label>
      ) : undefined}
      suggestions={current?.check_type === 'editing' ? [
        'Which chapter has the most errors?',
        'List the referencing errors',
        'Which earlier errors are still not fixed?',
        'Are there patterns in the grammar mistakes?'
      ] : revisionNumber > 1 ? [
        'Which earlier comments are still not addressed?',
        'What are the most significant changes in this revision?',
        'Did the changes improve the weakest criterion?',
        'Is anything worse than in the previous revision?'
      ] : [
        'Summarise the main weaknesses to fix in the next revision',
        'Explain the lowest-scoring criterion with evidence from the text',
        'Where are claims made without citations?'
      ]}
      send={(question, history) => revisionsApi.chat(series.id, { question, history, revision_number: revisionNumber })}
    />
  );
}

// ─── Create Series Modal ──────────────────────────────────────────────────────

function CreateSeriesModal({
  rubrics,
  onClose,
  onCreate
}: {
  rubrics: Rubric[];
  onClose: () => void;
  onCreate: (name: string, studentName: string, rubricId: number) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [studentName, setStudentName] = useState('');
  const [rubricId, setRubricId] = useState(rubrics[0]?.id ?? 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !studentName.trim() || !rubricId) return;
    setSaving(true);
    setError('');
    try {
      await onCreate(name.trim(), studentName.trim(), rubricId);
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md">
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h2 className="text-base font-semibold text-gray-900">New Revision Series</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Series Name</label>
            <input
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="e.g. Research Proposal – Draft 1"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 bg-white shadow-sm"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Student Name</label>
            <input
              value={studentName}
              onChange={e => setStudentName(e.target.value)}
              placeholder="e.g. Jane Smith"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 bg-white shadow-sm"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Rubric</label>
            <select
              value={rubricId}
              onChange={e => setRubricId(parseInt(e.target.value))}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 bg-white shadow-sm"
              required
            >
              {rubrics.map(r => (
                <option key={r.id} value={r.id}>{r.name} ({r.total_points} pts)</option>
              ))}
            </select>
          </div>
          {error && (
            <p className="text-sm text-red-600 flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />{error}
            </p>
          )}
          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose} className="flex-1 border border-gray-300 text-gray-700 rounded-lg py-2 text-sm font-medium hover:bg-gray-50">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim() || !studentName.trim() || !rubricId}
              className="flex-1 bg-primary-600 text-white rounded-lg py-2 text-sm font-semibold hover:bg-primary-700 disabled:opacity-50 flex items-center justify-center gap-2 shadow-sm transition-colors"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              Create
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── Student Folder List ──────────────────────────────────────────────────────

function StudentFolderList({
  byStudent,
  selectedSeriesId,
  onSelectSeries
}: {
  byStudent: Record<string, RevisionSeriesListItem[]>;
  selectedSeriesId: number | null;
  onSelectSeries: (id: number) => void;
}) {
  const [expandedStudents, setExpandedStudents] = useState<Set<string>>(new Set(Object.keys(byStudent)));

  useEffect(() => {
    setExpandedStudents(prev => {
      const next = new Set(prev);
      Object.keys(byStudent).forEach(k => next.add(k));
      return next;
    });
  }, [byStudent]);

  const toggleStudent = (name: string) => {
    setExpandedStudents(prev => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  };

  if (Object.keys(byStudent).length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-40 text-gray-400 gap-2">
        <FolderOpen className="w-10 h-10" />
        <p className="text-sm">No series yet. Create one to get started.</p>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {Object.entries(byStudent).map(([student, seriesList]) => (
        <div key={student}>
          <button
            onClick={() => toggleStudent(student)}
            className="w-full flex items-center gap-2 px-2 py-2 rounded-lg hover:bg-gray-100 text-left transition-colors"
          >
            {expandedStudents.has(student)
              ? <ChevronDown className="w-4 h-4 text-gray-400 flex-shrink-0" />
              : <ChevronRight className="w-4 h-4 text-gray-400 flex-shrink-0" />}
            <FolderOpen className="w-4 h-4 text-amber-500 flex-shrink-0" />
            <span className="text-sm font-semibold text-gray-800 truncate flex-1">{student}</span>
            <span className="text-xs text-gray-400 flex-shrink-0">{seriesList.length}</span>
          </button>

          {expandedStudents.has(student) && (
            <div className="ml-7 space-y-0.5 mb-1">
              {seriesList.map(s => (
                <button
                  key={s.id}
                  onClick={() => onSelectSeries(s.id)}
                  className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors flex items-center gap-2 ${
                    selectedSeriesId === s.id
                      ? 'bg-primary-50 text-primary-700 font-semibold'
                      : 'text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  <TrendingUp className="w-3.5 h-3.5 flex-shrink-0 opacity-60" />
                  <span className="truncate flex-1">{s.name}</span>
                  <span className={`text-xs font-semibold flex-shrink-0 ${
                    s.latest_progress >= 75 ? 'text-emerald-600' :
                    s.latest_progress >= 50 ? 'text-amber-600' : 'text-gray-400'
                  }`}>
                    {s.latest_progress > 0 ? `${s.latest_progress.toFixed(0)}%` : '—'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function RevisionTracker({ readOnly = false }: { readOnly?: boolean } = {}) {
  const [byStudent, setByStudent] = useState<Record<string, RevisionSeriesListItem[]>>({});
  const [seriesList, setSeriesList] = useState<RevisionSeriesListItem[]>([]);
  const [selectedSeriesId, setSelectedSeriesId] = useState<number | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<(RevisionSeries & { revisions: RevisionSubmission[] }) | null>(null);
  const [rubrics, setRubrics] = useState<Rubric[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    try {
      const data = await revisionsApi.listSeries();
      setSeriesList(data.series);
      setByStudent(data.by_student);
    } catch (err) {
      setListError(getApiErrorMessage(err));
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadRubrics = useCallback(async () => {
    try {
      const res = await api.get('/rubrics');
      setRubrics((res.data.rubrics || res.data || []).map((r: Rubric) => ({
        id: r.id,
        name: r.name,
        total_points: r.total_points
      })));
    } catch (e) {
      console.warn('Could not load rubrics', e);
    }
  }, []);

  useEffect(() => {
    loadList();
    if (!readOnly) loadRubrics();
  }, [loadList, loadRubrics, readOnly]);

  const loadDetail = useCallback(async (id: number, silent = false) => {
    if (!silent) {
      setLoadingDetail(true);
      setUploadError(null);
    }
    try {
      const data = await revisionsApi.getSeriesDetail(id);
      setSelectedDetail({ ...data.series, revisions: data.revisions });
    } catch (err) {
      console.error('Error loading series detail:', err);
    } finally {
      if (!silent) setLoadingDetail(false);
    }
  }, []);

  // Revisions are marked in the background: refresh while any is still processing.
  const processingCount = selectedDetail?.revisions.filter((r) => r.status === 'processing' || r.improvement_plan?.status === 'generating').length ?? 0;
  useEffect(() => {
    if (!selectedSeriesId || processingCount === 0) return undefined;
    const timer = window.setInterval(() => {
      loadDetail(selectedSeriesId, true);
      loadList();
    }, 8000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSeriesId, processingCount, loadDetail]);

  const handleSelectSeries = (id: number) => {
    setSelectedSeriesId(id);
    loadDetail(id);
  };

  const handleCreateSeries = async (name: string, studentName: string, rubricId: number) => {
    const data = await revisionsApi.createSeries(name, studentName, rubricId);
    await loadList();
    handleSelectSeries(data.series.id);
  };

  const handleUploadRevision = async (file: File, checkType: RevisionCheckType = 'full') => {
    if (!selectedSeriesId) return;
    setUploading(true);
    setUploadError(null);
    try {
      await revisionsApi.uploadRevision(selectedSeriesId, file, undefined, checkType);
      await loadList();
      await loadDetail(selectedSeriesId);
    } catch (err) {
      setUploadError(getApiErrorMessage(err, 'Upload failed'));
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteSeries = async (id: number) => {
    if (!window.confirm('Delete this revision series and all its revisions?')) return;
    try {
      await revisionsApi.deleteSeries(id);
      if (selectedSeriesId === id) {
        setSelectedSeriesId(null);
        setSelectedDetail(null);
      }
      await loadList();
    } catch (err) {
      console.error('Delete failed:', err);
    }
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
      {/* Header */}
      <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <TrendingUp className="w-5 h-5 text-primary-600" />
          <div>
            <h1 className="text-base font-semibold text-gray-900">Revision Tracking</h1>
            <p className="text-xs text-gray-500">
              {readOnly
                ? 'Track your progress across successive revisions'
                : 'Upload successive revisions and track longitudinal improvement'}
            </p>
          </div>
        </div>
        {!readOnly && (
          <button
            onClick={() => setShowCreate(true)}
            className="flex items-center gap-1.5 bg-primary-600 text-white text-sm font-semibold px-3 py-2 rounded-lg hover:bg-primary-700 transition-colors shadow-sm"
          >
            <Plus className="w-4 h-4" />
            New Series
          </button>
        )}
      </div>

      <div className="flex min-h-[500px]">
        {/* Left sidebar — student folders */}
        <div className="w-72 flex-shrink-0 border-r border-gray-200 p-3 overflow-y-auto">
          {loadingList ? (
            <div className="flex items-center justify-center h-24">
              <Loader2 className="w-5 h-5 text-gray-400 animate-spin" />
            </div>
          ) : listError ? (
            <p className="text-sm text-red-500 p-2">{listError}</p>
          ) : (
            <StudentFolderList
              byStudent={byStudent}
              selectedSeriesId={selectedSeriesId}
              onSelectSeries={handleSelectSeries}
            />
          )}
        </div>

        {/* Right panel */}
        <div className="flex-1 p-5 overflow-y-auto">
          {!selectedSeriesId && (
            <div className="flex flex-col items-center justify-center h-full text-gray-400 gap-3">
              <TrendingUp className="w-12 h-12 opacity-30" />
              <p className="text-sm">
                {readOnly
                  ? 'Select a revision series from the left to view your progress.'
                  : 'Select a revision series from the left, or create a new one.'}
              </p>
            </div>
          )}

          {selectedSeriesId && loadingDetail && (
            <div className="flex items-center justify-center h-full">
              <Loader2 className="w-6 h-6 text-gray-400 animate-spin" />
            </div>
          )}

          {selectedSeriesId && !loadingDetail && selectedDetail && (
            <SeriesDetail
              series={selectedDetail}
              onUpload={handleUploadRevision}
              onBack={() => { setSelectedSeriesId(null); setSelectedDetail(null); }}
              uploading={uploading}
              uploadError={uploadError}
              readOnly={readOnly}
              onRecompare={async (revisionNumber) => {
                await revisionsApi.compareAgain(selectedDetail.id, revisionNumber);
                await loadDetail(selectedDetail.id);
              }}
              onRetry={async (revisionNumber) => {
                await revisionsApi.retryRevision(selectedDetail.id, revisionNumber);
                await loadDetail(selectedDetail.id, true);
              }}
              onBuildImprovements={async (revisionNumber) => {
                await revisionsApi.buildImprovements(selectedDetail.id, revisionNumber);
                await loadDetail(selectedDetail.id, true);
              }}
            />
          )}
        </div>
      </div>

      {!readOnly && showCreate && (
        <CreateSeriesModal
          rubrics={rubrics}
          onClose={() => setShowCreate(false)}
          onCreate={handleCreateSeries}
        />
      )}
    </div>
  );
}
