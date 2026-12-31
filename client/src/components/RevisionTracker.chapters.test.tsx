import React from 'react';
import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// The series view loads in several steps; under a full parallel test run 1 s is not always enough.
configure({ asyncUtilTimeout: 4000 });
import { vi } from 'vitest';
import type { RevisionSubmission, RevisionTrack } from '../services/api';

const revisionsApi = vi.hoisted(() => ({
  listSeries: vi.fn(),
  getSeriesDetail: vi.fn(),
  createTrack: vi.fn(),
  renameTrack: vi.fn(),
  deleteTrack: vi.fn(),
  uploadRevision: vi.fn(),
  updateSeries: vi.fn(),
  deleteRevision: vi.fn(),
  deleteSeries: vi.fn()
}));
vi.mock('../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/api')>()),
  revisionsApi,
  default: { get: vi.fn(async () => ({ data: { rubrics: [{ id: 8, name: 'Thesis rubric', total_points: 100 }, { id: 9, name: 'Chapter rubric', total_points: 50 }] } })) }
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 7, role: 'lecturer', addons: null } }) }));

import RevisionTracker from './RevisionTracker';

const series = { id: 3, name: 'PhD thesis', student_name: 'Pat Lee', student_linked: false, rubric_id: 8, rubric_name: 'Thesis rubric', total_points: 100, created_at: '2026-01-01' };
const revision = (n: number, trackId: number | null, draft: number, score: number): RevisionSubmission => ({
  id: 40 + n, revision_number: n, track_id: trackId, draft_number: draft, check_type: 'full', status: 'completed',
  progress_score: score, overall_feedback: 'Feedback', total_score: score, scores: [], corrections: [], comparison: null,
  filename: `draft-${n}.docx`, uploaded_at: '2026-02-01T10:00:00Z'
});

function detail(tracks: RevisionTrack[], revisions: RevisionSubmission[]) {
  revisionsApi.getSeriesDetail.mockResolvedValue({ series, tracks, revisions });
}

async function openSeries() {
  revisionsApi.listSeries.mockResolvedValue({ series: [series], by_student: { 'Pat Lee': [{ ...series, revision_count: 1, latest_progress: 50, last_uploaded: null }] } });
  render(<RevisionTracker />);
  fireEvent.click(await screen.findByText('PhD thesis'));
  await screen.findByRole('heading', { name: 'PhD thesis' });
}

describe('RevisionTracker chapters, editing and deleting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  it('adds a chapter, uploads its first draft into it, and shows every chapter in the overview', async () => {
    detail([], [revision(1, null, 1, 40)]);
    await openSeries();
    expect(screen.getByRole('tab', { name: 'Whole document' })).toBeTruthy();

    vi.spyOn(window, 'prompt').mockReturnValue('Chapter 1: Introduction');
    revisionsApi.createTrack.mockResolvedValue({ success: true, track: { id: 11, name: 'Chapter 1: Introduction', position: 1 } });
    detail([{ id: 11, name: 'Chapter 1: Introduction', position: 1 }], [revision(1, null, 1, 40)]);
    fireEvent.click(screen.getByText('Assess chapter by chapter'));
    await waitFor(() => expect(revisionsApi.createTrack).toHaveBeenCalledWith(3, 'Chapter 1: Introduction'));

    const input = await screen.findByLabelText('Upload a draft of Chapter 1: Introduction');
    revisionsApi.uploadRevision.mockResolvedValue({ success: true });
    const file = new File(['text'], 'chapter1.docx');
    detail([{ id: 11, name: 'Chapter 1: Introduction', position: 1 }], [revision(1, null, 1, 40), revision(2, 11, 1, 62)]);
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(revisionsApi.uploadRevision).toHaveBeenCalledWith(3, file, undefined, 'full', 11));
    expect(await screen.findByText('Chapter 1: Introduction: drafts (1)')).toBeTruthy();
    expect(screen.getByText('Revision 1')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    const table = screen.getByRole('table');
    expect(within(table).getByText('Whole document')).toBeTruthy();
    expect(within(table).getByText('62.0%')).toBeTruthy();
    fireEvent.click(within(table).getByText('Chapter 1: Introduction'));
    expect(screen.getByRole('tab', { name: 'Chapter 1: Introduction' }).getAttribute('aria-selected')).toBe('true');
  });

  it('edits the series and deletes a single revision', async () => {
    detail([], [revision(1, null, 1, 40), revision(2, null, 2, 55)]);
    await openSeries();

    fireEvent.click(screen.getByText('Edit series'));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Series name'), { target: { value: 'PhD thesis (final)' } });
    fireEvent.change(within(dialog).getByLabelText('Rubric'), { target: { value: '9' } });
    expect(within(dialog).getByText(/already marked keep their marks/)).toBeTruthy();
    fireEvent.click(within(dialog).getByLabelText(/Link to the student's account/));
    revisionsApi.updateSeries.mockResolvedValue({ success: true, series, link_requested: true, link_found: false });
    fireEvent.click(within(dialog).getByText('Save'));
    await waitFor(() => expect(revisionsApi.updateSeries).toHaveBeenCalledWith(3, { name: 'PhD thesis (final)', student_name: 'Pat Lee', rubric_id: 9, link_student: true }));
    expect(await within(dialog).findByText(/No student account named "Pat Lee" was found/)).toBeTruthy();
    fireEvent.click(within(dialog).getByText('Close'));

    fireEvent.click(screen.getByText('Revision 2'));
    revisionsApi.deleteRevision.mockResolvedValue({ success: true });
    fireEvent.click(screen.getByText('Delete this revision'));
    await waitFor(() => expect(revisionsApi.deleteRevision).toHaveBeenCalledWith(3, 2));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Delete revision 2 of Whole document (draft-2.docx)?'));
  });
});
