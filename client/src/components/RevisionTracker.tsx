import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  Loader2,
  Pencil,
  Plus,
  Trash2,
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
import DocumentPreviewPane, { type PreviewTarget } from './DocumentPreviewPane';
import ChapterChecklistPanel from './ChapterChecklistPanel';
import {
  revisionsApi,
  type RevisionChanges,
  type RevisionComparison,
  type EditingComparison,
  type RevisionCheckType,
  type RevisionFeedbackCheck,
  type RevisionSeriesListItem,
  type RevisionSubmission,
  type RevisionSeries,
  type RevisionTrack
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

export function PendingRevisionCard({ revision, onRetry, onDelete }: { revision: RevisionSubmission; onRetry?: () => Promise<void>; onDelete?: () => Promise<void> }) {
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
    <div className={`flex flex-wrap items-center gap-3 rounded-xl border px-3 sm:px-4 py-3 ${failed ? 'border-red-200 bg-red-50' : 'border-primary-200 bg-primary-50/50'}`}>
      <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-primary-100 text-sm font-bold text-primary-700">
        {revision.draft_number ?? revision.revision_number}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-gray-800">
          Revision {revision.draft_number ?? revision.revision_number}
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
      {failed && onDelete && (
        <button
          type="button"
          onClick={() => { onDelete().catch((e) => setError(getApiErrorMessage(e, 'Could not delete it.'))); }}
          disabled={busy}
          aria-label={`Delete revision ${revision.draft_number ?? revision.revision_number}`}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-red-700 hover:bg-red-100 disabled:opacity-50"
        >
          <Trash2 className="h-3.5 w-3.5" /> Delete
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
  onBuildImprovements,
  onDelete,
  onPreview
}: {
  revision: RevisionSubmission;
  totalPoints: number;
  baseline?: number;
  isExpanded: boolean;
  onToggle: () => void;
  onRecompare?: () => Promise<void>;
  onBuildImprovements?: () => Promise<void>;
  onDelete?: () => Promise<void>;
  /** Open the draft in the preview pane, optionally at a comment's page or words. */
  onPreview?: (target?: { page?: number | null; quote?: string | null }) => void;
}) {
  const { user } = useAuth();
  // Numbered within its chapter (the whole document when the series has no chapters).
  const number = revision.draft_number ?? revision.revision_number;
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Revision 2+ can always be compared again by staff, also when the comparison failed outright.
  const canCompare = number > 1 && Boolean(onRecompare);
  // An editing check has language issues only: no rubric scores, progress or criterion comparison.
  const isEditing = revision.check_type === 'editing';
  const editingComparison = isEditing ? (revision.comparison as unknown as EditingComparison | null) : null;
  const fullComparison = isEditing ? null : revision.comparison;
  const issues = revision.language_errors || [];
  const [activeTab, setActiveTab] = useState<'scores' | 'improvements' | 'feedback' | 'comments' | 'checklist' | 'comparison' | 'changes' | 'editing'>(isEditing ? 'editing' : 'scores');
  const hasComments = Boolean(revision.review_comments && revision.review_comments.length > 0);
  const tabs = isEditing
    ? ['editing', ...(revision.comparison || canCompare ? ['comparison'] : [])]
    : [
      'scores',
      ...(hasAddon(user, 'improvement_table') ? ['improvements'] : []),
      'feedback',
      ...(hasComments ? ['comments'] : []),
      ...(revision.chapter_assessment?.checklist ? ['checklist'] : []),
      ...(fullComparison || canCompare ? ['comparison'] : []),
      ...(fullComparison?.changes ? ['changes'] : [])
    ];
  const tabLabel: Record<string, string> = {
    improvements: 'Improvements to be made',
    comments: 'Detailed comments',
    checklist: 'Chapter checklist',
    comparison: 'Vs. Previous',
    changes: 'Changes',
    editing: `Editing issues (${issues.length})`
  };

  return (
    <div className="border border-gray-200 rounded-xl overflow-hidden">
      <button
        onClick={onToggle}
        className="w-full flex items-center gap-2 sm:gap-3 px-3 sm:px-4 py-3 bg-white hover:bg-gray-50 text-left transition-colors"
      >
        <span className="flex-shrink-0 w-7 h-7 rounded-full bg-primary-100 text-primary-700 font-bold text-sm flex items-center justify-center">
          {number}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-sm font-semibold text-gray-800">
              Revision {number}
            </span>
            <span className="text-xs text-gray-400">
              {new Date(revision.uploaded_at).toLocaleDateString()}
            </span>
            {isEditing ? (
              <span className="text-xs bg-sky-100 text-sky-800 rounded px-1.5 py-0.5">editing check</span>
            ) : number === 1 && (
              <span className="text-xs bg-gray-100 text-gray-500 rounded px-1.5 py-0.5">baseline</span>
            )}
          </div>
          {isEditing ? (
            <p className="mt-1 text-xs text-gray-500">
              {issues.length} issue{issues.length === 1 ? '' : 's'}
              {editingComparison ? ` · ${editingComparison.corrected} of ${editingComparison.previous_total} earlier issues corrected` : ''}
            </p>
          ) : (
            <div className="mt-1 w-full max-w-[12rem]">
              <ProgressBar score={revision.progress_score ?? 0} baseline={number > 1 ? baseline : undefined} />
            </div>
          )}
        </div>
        <div className="text-right flex-shrink-0 sm:mr-2">
          <span className="text-sm font-semibold text-gray-700">
            {isEditing ? `${issues.length} issue${issues.length === 1 ? '' : 's'}` : `${revision.total_score ?? 0}/${totalPoints}`}
          </span>
        </div>
        {isExpanded ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
      </button>

      {isExpanded && (
        <div className="border-t border-gray-200">
          <div className="flex overflow-x-auto border-b border-gray-200 bg-gray-50">
            {onPreview && (
              <button
                type="button"
                onClick={() => onPreview()}
                className="order-last ml-auto inline-flex flex-shrink-0 items-center gap-1 whitespace-nowrap px-3 py-2 text-xs font-semibold text-primary-700 hover:bg-white"
              >
                <FileText className="h-3.5 w-3.5" /> Preview document
              </button>
            )}
            {tabs.map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab as typeof activeTab)}
                className={`flex-shrink-0 whitespace-nowrap px-3 sm:px-4 py-2 text-xs font-semibold capitalize transition-colors ${
                  activeTab === tab
                    ? 'border-b-2 border-primary-600 text-primary-700 bg-white'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                {tabLabel[tab] || tab}
              </button>
            ))}
          </div>
          <div className="p-3 sm:p-4 bg-white">
            {activeTab === 'editing' && (
              <EditingIssuesPanel issues={issues} title={`Revision ${number}${revision.filename ? ` – ${revision.filename}` : ''}: editing issues`} onLocate={onPreview} />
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
                title={`Revision ${number} improvements${revision.filename ? ` - ${revision.filename}` : ''}`}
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
            {activeTab === 'checklist' && revision.chapter_assessment && (
              <ChapterChecklistPanel assessment={revision.chapter_assessment} onLocate={onPreview} />
            )}
            {activeTab === 'comments' && revision.review_comments && (
              <ReviewCommentsPanel comments={revision.review_comments} title={`Revision ${number}${revision.filename ? ` – ${revision.filename}` : ''}`} onLocate={onPreview} />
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
            {onDelete && (
              <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-gray-100 pt-3">
                {deleteError && <span role="alert" className="text-xs text-red-700">{deleteError}</span>}
                <button
                  type="button"
                  onClick={() => { setDeleteError(null); onDelete().catch((e) => setDeleteError(getApiErrorMessage(e, 'Could not delete this revision.'))); }}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete this revision
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Series Detail View ───────────────────────────────────────────────────────

type SeriesWithRevisions = RevisionSeries & { revisions: RevisionSubmission[]; tracks: RevisionTrack[] };
// Which part of the series is shown: every chapter, the whole document, or one chapter.
type TrackView = 'overview' | 'whole' | number;

const inTrack = (view: TrackView) => (revision: RevisionSubmission) =>
  view === 'whole' ? revision.track_id == null : revision.track_id === view;
const draftNumberOf = (revision: RevisionSubmission) => revision.draft_number ?? revision.revision_number;

// Every chapter at a glance: drafts, latest result and when it was last uploaded.
function ChapterOverview({ series, onOpen }: { series: SeriesWithRevisions; onOpen: (view: TrackView) => void }) {
  const rows: { view: TrackView; name: string }[] = [
    ...(series.revisions.some((r) => r.track_id == null) ? [{ view: 'whole' as TrackView, name: 'Whole document' }] : []),
    ...series.tracks.map((track) => ({ view: track.id as TrackView, name: track.name }))
  ];
  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
            <th className="px-3 py-2 font-medium">Chapter</th>
            <th className="px-3 py-2 font-medium">Drafts</th>
            <th className="px-3 py-2 font-medium">Latest</th>
            <th className="hidden px-3 py-2 font-medium sm:table-cell">Last upload</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ view, name }) => {
            const drafts = series.revisions.filter(inTrack(view));
            const latest = drafts[drafts.length - 1];
            const marked = drafts.filter((r) => r.check_type !== 'editing' && r.progress_score != null);
            const first = marked[0]?.progress_score;
            const last = marked[marked.length - 1]?.progress_score;
            let status: React.ReactNode = <span className="text-gray-400">No drafts yet</span>;
            if (latest?.status === 'processing') status = <span className="inline-flex items-center gap-1 text-primary-700"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Processing</span>;
            else if (latest?.status === 'failed') status = <span className="text-red-700">Failed</span>;
            else if (latest?.check_type === 'editing') status = <span>{(latest.language_errors || []).length} editing issues</span>;
            else if (last != null) {
              status = (
                <span className="font-semibold text-gray-800">
                  {last.toFixed(1)}%
                  {marked.length > 1 && first != null && (
                    <span className={`ml-1.5 text-xs font-medium ${last - first >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                      {last - first >= 0 ? '+' : ''}{(last - first).toFixed(1)}
                    </span>
                  )}
                </span>
              );
            }
            return (
              <tr key={String(view)} className="border-t border-gray-100 hover:bg-gray-50">
                <td className="px-3 py-2">
                  <button type="button" onClick={() => onOpen(view)} className="text-left font-medium text-primary-700 hover:underline">{name}</button>
                </td>
                <td className="px-3 py-2 text-gray-700">{drafts.length}</td>
                <td className="px-3 py-2">{status}</td>
                <td className="hidden px-3 py-2 text-xs text-gray-500 sm:table-cell">{latest ? new Date(latest.uploaded_at).toLocaleDateString() : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SeriesDetail({
  series,
  onUpload,
  onBack,
  uploading,
  uploadError,
  readOnly,
  onRecompare,
  onRetry,
  onBuildImprovements,
  onDeleteRevision,
  onEdit,
  onDeleteSeries,
  onAddTrack,
  onRenameTrack,
  onDeleteTrack
}: {
  series: SeriesWithRevisions;
  onUpload: (file: File, checkType: RevisionCheckType, trackId: number | null) => void;
  onBack: () => void;
  uploading: boolean;
  uploadError: string | null;
  readOnly: boolean;
  onRecompare: (revisionNumber: number) => Promise<void>;
  onRetry: (revisionNumber: number) => Promise<void>;
  onBuildImprovements: (revisionNumber: number) => Promise<void>;
  onDeleteRevision: (revision: RevisionSubmission, label: string) => Promise<void>;
  onEdit: () => void;
  onDeleteSeries: () => void;
  onAddTrack: (name: string) => Promise<number | null>;
  onRenameTrack: (trackId: number, name: string) => Promise<void>;
  onDeleteTrack: (track: RevisionTrack) => Promise<boolean>;
}) {
  const { user } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);
  const [expandedRevisions, setExpandedRevisions] = useState<Set<number>>(new Set());
  const [view, setView] = useState<TrackView>(series.tracks.length ? 'overview' : 'whole');
  const [trackError, setTrackError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ revision: RevisionSubmission; target: PreviewTarget | null } | null>(null);
  const openPreview = (revision: RevisionSubmission) => (target?: { page?: number | null; quote?: string | null }) =>
    setPreview({ revision, target: target ? { ...target, key: Date.now() } : null });
  const hasChapters = series.tracks.length > 0;

  // A chapter that was deleted (or another series) falls back to a view that exists.
  useEffect(() => {
    if (typeof view === 'number' && !series.tracks.some((t) => t.id === view)) setView(series.tracks.length ? 'overview' : 'whole');
    if (view === 'overview' && !series.tracks.length) setView('whole');
  }, [series.tracks, view]);
  useEffect(() => { setView(series.tracks.length ? 'overview' : 'whole'); }, [series.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleRevision = (revNum: number) => {
    setExpandedRevisions(prev => {
      const next = new Set(prev);
      if (next.has(revNum)) next.delete(revNum);
      else next.add(revNum);
      return next;
    });
  };

  const activeTrack = typeof view === 'number' ? series.tracks.find((t) => t.id === view) || null : null;
  const viewName = view === 'overview' ? 'All chapters' : activeTrack ? activeTrack.name : 'Whole document';
  const revisions = view === 'overview' ? [] : series.revisions.filter(inTrack(view));
  const uploadTrackId = typeof view === 'number' ? view : null;

  // Progress comes from fully marked revisions; editing checks have no score.
  const marked = revisions.filter((r) => r.check_type !== 'editing' && r.progress_score != null);
  const baseline = marked[0]?.progress_score ?? undefined;
  const latest = marked[marked.length - 1]?.progress_score ?? 0;
  const delta = marked.length > 1 ? latest - (baseline ?? 0) : null;
  const [checkType, setCheckType] = useState<RevisionCheckType>('full');

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) onUpload(file, checkType, uploadTrackId);
  }, [onUpload, checkType, uploadTrackId]);

  const addChapter = async () => {
    const name = window.prompt('Name of the chapter (e.g. "Chapter 2: Literature review")');
    if (!name || !name.trim()) return;
    setTrackError(null);
    try {
      const id = await onAddTrack(name.trim());
      if (id != null) setView(id);
    } catch (e) {
      setTrackError(getApiErrorMessage(e, 'Could not add the chapter.'));
    }
  };
  const renameChapter = async () => {
    if (!activeTrack) return;
    const name = window.prompt('Rename the chapter', activeTrack.name);
    if (!name || !name.trim() || name.trim() === activeTrack.name) return;
    setTrackError(null);
    try {
      await onRenameTrack(activeTrack.id, name.trim());
    } catch (e) {
      setTrackError(getApiErrorMessage(e, 'Could not rename the chapter.'));
    }
  };
  const deleteChapter = async () => {
    if (!activeTrack) return;
    setTrackError(null);
    try {
      if (await onDeleteTrack(activeTrack)) setView(series.tracks.length > 1 ? 'overview' : 'whole');
    } catch (e) {
      setTrackError(getApiErrorMessage(e, 'Could not delete the chapter.'));
    }
  };

  const chapterTabs: { view: TrackView; label: string }[] = [
    ...(hasChapters ? [{ view: 'overview' as TrackView, label: 'Overview' }] : []),
    // Staff can always reach the whole document (e.g. to mark the assembled thesis at the end).
    ...(!hasChapters || !readOnly || series.revisions.some((r) => r.track_id == null) ? [{ view: 'whole' as TrackView, label: 'Whole document' }] : []),
    ...series.tracks.map((track) => ({ view: track.id as TrackView, label: track.name }))
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <button onClick={onBack} className="text-gray-400 hover:text-gray-600 mt-0.5" aria-label="Back to the list">
          <ChevronRight className="w-5 h-5 rotate-180" />
        </button>
        <div className="flex-1 min-w-0">
          <h2 className="break-words text-lg font-semibold text-gray-900">{series.name}</h2>
          <p className="text-sm text-gray-500">
            {series.student_name} · {series.rubric_name}
            {!readOnly && series.student_linked && <span className="ml-2 inline-block whitespace-nowrap rounded bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-700">student can view</span>}
          </p>
          {!readOnly && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button type="button" onClick={onEdit} className="inline-flex items-center gap-1 rounded-md border border-gray-300 px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-50">
                <Pencil className="h-3.5 w-3.5" /> Edit series
              </button>
              <button type="button" onClick={onDeleteSeries} className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-red-700 hover:bg-red-50">
                <Trash2 className="h-3.5 w-3.5" /> Delete series
              </button>
            </div>
          )}
        </div>
        {view !== 'overview' && (
          <div className="w-full pl-8 sm:w-auto sm:pl-0 sm:text-right">
            {marked.length > 0 ? (
              <div className="text-2xl font-bold text-gray-900">{latest.toFixed(1)}%</div>
            ) : (
              <div className="text-sm text-gray-500">No marked revisions yet</div>
            )}
            {delta !== null && (
              <div className={`text-sm font-semibold ${delta >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                {delta >= 0 ? '+' : ''}{delta.toFixed(1)}% since the first draft
              </div>
            )}
          </div>
        )}
      </div>

      {/* Chapters */}
      {(hasChapters || !readOnly) && (
        <div className="flex flex-col gap-2">
          <div role="tablist" aria-label="Chapters" className="flex flex-wrap items-center gap-1.5">
            {chapterTabs.map((tab) => (
              <button
                key={String(tab.view)}
                type="button"
                role="tab"
                aria-selected={view === tab.view}
                onClick={() => setView(tab.view)}
                className={`max-w-[16rem] truncate rounded-full border px-3 py-1 text-xs font-medium ${view === tab.view ? 'border-primary-500 bg-primary-50 text-primary-800' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}`}
              >
                {tab.label}
              </button>
            ))}
            {!readOnly && (
              <button type="button" onClick={addChapter} className="inline-flex items-center gap-1 rounded-full border border-dashed border-gray-300 px-3 py-1 text-xs text-gray-600 hover:bg-gray-50">
                <Plus className="h-3.5 w-3.5" /> {hasChapters ? 'Chapter' : 'Assess chapter by chapter'}
              </button>
            )}
          </div>
          {!readOnly && activeTrack && (
            <div className="flex flex-wrap gap-1.5 text-xs">
              <button type="button" onClick={renameChapter} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-gray-600 hover:bg-gray-100"><Pencil className="h-3 w-3" /> Rename chapter</button>
              <button type="button" onClick={deleteChapter} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-red-700 hover:bg-red-50"><Trash2 className="h-3 w-3" /> Delete chapter</button>
            </div>
          )}
          {trackError && <p role="alert" className="text-xs text-red-700">{trackError}</p>}
        </div>
      )}

      {view === 'overview' ? (
        <>
          <ChapterOverview series={series} onOpen={setView} />
          {!readOnly && <p className="text-xs text-gray-500">Open a chapter to upload its next draft. Each chapter is compared only with its own earlier drafts.</p>}
        </>
      ) : (
        <>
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
                  className={`flex basis-full sm:basis-0 sm:min-w-[14rem] flex-1 cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 ${checkType === value ? 'border-primary-500 bg-primary-50' : 'border-gray-200 hover:bg-gray-50'}`}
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
                aria-label={`Upload a draft of ${viewName}`}
                onChange={e => { const f = e.target.files?.[0]; if (f) onUpload(f, checkType, uploadTrackId); e.target.value = ''; }}
              />
              {uploading ? (
                <div className="flex flex-col items-center gap-2">
                  <Loader2 className="w-7 h-7 text-primary-500 animate-spin" />
                  <p className="text-sm text-gray-500">Uploading…</p>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2">
                  <Upload className="w-7 h-7 text-gray-400" />
                  <p className="text-sm font-medium text-gray-600">
                    {activeTrack
                      ? `Drop the next draft of ${activeTrack.name} here, or click to browse`
                      : checkType === 'editing' ? 'Drop a revision here for an editing check, or click to browse' : 'Drop a new revision here or click to browse'}
                  </p>
                  <p className="text-xs text-gray-400">PDF, DOCX, DOC, TXT</p>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {uploadError && (
        <div className="flex items-center gap-2 text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          {uploadError}
        </div>
      )}

      {/* Revision timeline */}
      {view !== 'overview' && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-gray-700 uppercase tracking-wide">
            {hasChapters ? `${viewName}: drafts` : 'Revisions'} ({revisions.length})
          </h3>
          {revisions.length === 0 ? (
            <p className="text-sm text-gray-400">{readOnly ? 'No revisions yet.' : 'No revisions yet. Upload the first document above.'}</p>
          ) : (
            [...revisions].reverse().map(rev => (rev.status === 'processing' || rev.status === 'failed') ? (
              <PendingRevisionCard
                key={`${rev.id}-${rev.status}`}
                revision={rev}
                onRetry={readOnly ? undefined : () => onRetry(rev.revision_number)}
                onDelete={readOnly || rev.status !== 'failed' ? undefined : () => onDeleteRevision(rev, `revision ${draftNumberOf(rev)} of ${viewName}`)}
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
                onDelete={readOnly ? undefined : () => onDeleteRevision(rev, `revision ${draftNumberOf(rev)} of ${viewName}`)}
                onPreview={openPreview(rev)}
              />
            ))
          )}
        </div>
      )}
      {!readOnly && view !== 'overview' && hasAddon(user, 'document_chat') && revisions.some((r) => !r.status || r.status === 'completed') && (
        <RevisionChat series={series} revisions={revisions} scope={hasChapters ? viewName : null} />
      )}
      {preview && (
        <DocumentPreviewPane
          key={preview.revision.id}
          title={preview.revision.filename || `Revision ${draftNumberOf(preview.revision)}`}
          subtitle={`${series.name} · ${preview.revision.track_id != null ? `${series.tracks.find((t) => t.id === preview.revision.track_id)?.name || 'Chapter'} · ` : ''}revision ${draftNumberOf(preview.revision)}`}
          load={() => revisionsApi.previewDocument(series.id, preview.revision.revision_number)}
          target={preview.target}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}

// ─── Lecturer chat about a revision ───────────────────────────────────────────

function RevisionChat({ series, revisions, scope = null }: { series: RevisionSeries; revisions: RevisionSubmission[]; scope?: string | null }) {
  const processed = revisions.filter((r) => !r.status || r.status === 'completed');
  const latest = (processed[processed.length - 1] || revisions[revisions.length - 1]).revision_number;
  const [revisionNumber, setRevisionNumber] = useState(latest);
  // Follow the newest revision when one is uploaded.
  useEffect(() => { setRevisionNumber(latest); }, [series.id, latest]);
  const current = revisions.find((r) => r.revision_number === revisionNumber);
  const numberOf = (n: number) => revisions.find((r) => r.revision_number === n)?.draft_number ?? n;

  return (
    <DocumentChatWidget
      contextKey={`series-${series.id}-revision-${revisionNumber}`}
      title={`${series.name}${scope ? ` · ${scope}` : ''}: revision ${numberOf(revisionNumber)}`}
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
                {numberOf(r.revision_number)}{r.revision_number === latest ? ' (latest)' : ''}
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
      ] : numberOf(revisionNumber) > 1 ? [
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

// ─── Edit Series Modal ────────────────────────────────────────────────────────

function EditSeriesModal({
  series,
  rubrics,
  onClose,
  onSave
}: {
  series: RevisionSeries;
  rubrics: Rubric[];
  onClose: () => void;
  onSave: (data: { name: string; student_name: string; rubric_id: number; link_student: boolean }) => Promise<{ link_requested: boolean; link_found: boolean }>;
}) {
  const [name, setName] = useState(series.name);
  const [studentName, setStudentName] = useState(series.student_name);
  const [rubricId, setRubricId] = useState(series.rubric_id);
  const [linkStudent, setLinkStudent] = useState(Boolean(series.student_linked));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // The current rubric is listed even if it is not one of the lecturer's own.
  const options = rubrics.some((r) => r.id === series.rubric_id)
    ? rubrics
    : [{ id: series.rubric_id, name: series.rubric_name, total_points: series.total_points }, ...rubrics];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !studentName.trim()) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const result = await onSave({ name: name.trim(), student_name: studentName.trim(), rubric_id: rubricId, link_student: linkStudent });
      if (result.link_requested && !result.link_found) {
        setNotice(`Saved. No student account named "${studentName.trim()}" was found, so the series is not linked yet.`);
        setLinkStudent(false);
      } else {
        onClose();
      }
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const inputClass = 'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 bg-white shadow-sm';
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true" aria-labelledby="edit-series-title">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md">
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h2 id="edit-series-title" className="text-base font-semibold text-gray-900">Edit series</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label htmlFor="edit-series-name" className="block text-sm font-medium text-gray-700 mb-1">Series name</label>
            <input id="edit-series-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} required />
          </div>
          <div>
            <label htmlFor="edit-series-student" className="block text-sm font-medium text-gray-700 mb-1">Student name</label>
            <input id="edit-series-student" value={studentName} onChange={(e) => setStudentName(e.target.value)} className={inputClass} required />
          </div>
          <label className="flex items-start gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={linkStudent} onChange={(e) => setLinkStudent(e.target.checked)} className="mt-0.5 rounded text-primary-600 focus:ring-primary-500" />
            <span>
              Link to the student's account
              <span className="block text-xs text-gray-500">Matched by name; the student can then follow their progress.</span>
            </span>
          </label>
          <div>
            <label htmlFor="edit-series-rubric" className="block text-sm font-medium text-gray-700 mb-1">Rubric</label>
            <select id="edit-series-rubric" value={rubricId} onChange={(e) => setRubricId(parseInt(e.target.value, 10))} className={inputClass}>
              {options.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.total_points} pts)</option>)}
            </select>
            {rubricId !== series.rubric_id && (
              <p className="mt-1 text-xs text-amber-700">Revisions uploaded from now on are marked against this rubric; revisions already marked keep their marks.</p>
            )}
          </div>
          {notice && <p role="status" className="text-sm text-amber-800">{notice}</p>}
          {error && (
            <p className="text-sm text-red-600 flex items-center gap-1.5"><AlertCircle className="w-4 h-4 flex-shrink-0" />{error}</p>
          )}
          <div className="flex gap-3 pt-1">
            <button type="button" onClick={onClose} className="flex-1 border border-gray-300 text-gray-700 rounded-lg py-2 text-sm font-medium hover:bg-gray-50">
              {notice ? 'Close' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim() || !studentName.trim()}
              className="flex-1 bg-primary-600 text-white rounded-lg py-2 text-sm font-semibold hover:bg-primary-700 disabled:opacity-50 flex items-center justify-center gap-2 shadow-sm transition-colors"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              Save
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
  const [selectedDetail, setSelectedDetail] = useState<SeriesWithRevisions | null>(null);
  const [showEdit, setShowEdit] = useState(false);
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
      setSelectedDetail({ ...data.series, revisions: data.revisions, tracks: data.tracks || [] });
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

  const handleUploadRevision = async (file: File, checkType: RevisionCheckType = 'full', trackId: number | null = null) => {
    if (!selectedSeriesId) return;
    setUploading(true);
    setUploadError(null);
    try {
      await revisionsApi.uploadRevision(selectedSeriesId, file, undefined, checkType, trackId);
      await loadList();
      // Silent: keeps the chapter being viewed.
      await loadDetail(selectedSeriesId, true);
    } catch (err) {
      setUploadError(getApiErrorMessage(err, 'Upload failed'));
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteSeries = async (id: number) => {
    if (!window.confirm('Delete this revision series and all its revisions? This cannot be undone.')) return;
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
      <div className="px-4 sm:px-6 py-4 border-b border-gray-200 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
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
            className="flex flex-shrink-0 items-center gap-1.5 whitespace-nowrap bg-primary-600 text-white text-sm font-semibold px-3 py-2 rounded-lg hover:bg-primary-700 transition-colors shadow-sm"
          >
            <Plus className="w-4 h-4" />
            New Series
          </button>
        )}
      </div>

      <div className="flex flex-col md:flex-row md:min-h-[500px]">
        {/* Left sidebar — student folders (on phones: shown until a series is opened) */}
        <div className={`${selectedSeriesId ? 'hidden md:block' : 'block'} w-full md:w-72 flex-shrink-0 md:border-r border-gray-200 p-3 overflow-y-auto`}>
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

        {/* Right panel (on phones: only once a series is opened) */}
        <div className={`${selectedSeriesId ? 'block' : 'hidden md:block'} min-w-0 flex-1 p-3 sm:p-5 overflow-y-auto`}>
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
                await loadDetail(selectedDetail.id, true);
              }}
              onRetry={async (revisionNumber) => {
                await revisionsApi.retryRevision(selectedDetail.id, revisionNumber);
                await loadDetail(selectedDetail.id, true);
              }}
              onBuildImprovements={async (revisionNumber) => {
                await revisionsApi.buildImprovements(selectedDetail.id, revisionNumber);
                await loadDetail(selectedDetail.id, true);
              }}
              onDeleteRevision={async (revision, label) => {
                if (!window.confirm(`Delete ${label} (${revision.filename})? Its marking and uploaded file are deleted; this cannot be undone.`)) return;
                await revisionsApi.deleteRevision(selectedDetail.id, revision.revision_number);
                await Promise.all([loadDetail(selectedDetail.id, true), loadList()]);
              }}
              onEdit={() => setShowEdit(true)}
              onDeleteSeries={() => handleDeleteSeries(selectedDetail.id)}
              onAddTrack={async (name) => {
                const data = await revisionsApi.createTrack(selectedDetail.id, name);
                await loadDetail(selectedDetail.id, true);
                return data.track.id;
              }}
              onRenameTrack={async (trackId, name) => {
                await revisionsApi.renameTrack(selectedDetail.id, trackId, name);
                await loadDetail(selectedDetail.id, true);
              }}
              onDeleteTrack={async (track) => {
                const drafts = selectedDetail.revisions.filter((r) => r.track_id === track.id).length;
                const message = drafts
                  ? `Delete the chapter "${track.name}" and its ${drafts} draft${drafts === 1 ? '' : 's'}? This cannot be undone.`
                  : `Delete the chapter "${track.name}"?`;
                if (!window.confirm(message)) return false;
                await revisionsApi.deleteTrack(selectedDetail.id, track.id);
                await Promise.all([loadDetail(selectedDetail.id, true), loadList()]);
                return true;
              }}
            />
          )}
        </div>
      </div>

      {!readOnly && showEdit && selectedDetail && (
        <EditSeriesModal
          series={selectedDetail}
          rubrics={rubrics}
          onClose={() => setShowEdit(false)}
          onSave={async (data) => {
            const result = await revisionsApi.updateSeries(selectedDetail.id, data);
            await Promise.all([loadDetail(selectedDetail.id, true), loadList()]);
            return result;
          }}
        />
      )}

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
