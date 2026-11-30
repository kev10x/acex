import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { PendingRevisionCard } from './RevisionTracker';
import type { RevisionSubmission } from '../services/api';

const revision = (extra: Partial<RevisionSubmission>): RevisionSubmission => ({
  id: 1, revision_number: 3, progress_score: null, overall_feedback: '', total_score: null, scores: [], corrections: [],
  comparison: null, filename: 'thesis-v3.pdf', uploaded_at: '2026-11-30T10:00:00Z', ...extra
});

describe('PendingRevisionCard', () => {
  it('shows a revision still being marked', () => {
    render(<PendingRevisionCard revision={revision({ status: 'processing', check_type: 'editing' })} />);
    expect(screen.getByText(/Checking spelling, grammar and referencing/)).toBeTruthy();
    expect(screen.getByText(/continues if you leave the page/)).toBeTruthy();
    expect(screen.queryByText('Retry')).toBeNull();
  });

  it('shows why a revision failed and retries it', async () => {
    let retried = 0;
    render(<PendingRevisionCard revision={revision({ status: 'failed', error_message: 'AI marking failed: rate limited' })} onRetry={async () => { retried += 1; }} />);
    expect(screen.getByText('Failed: AI marking failed: rate limited')).toBeTruthy();
    fireEvent.click(screen.getByText('Retry'));
    await screen.findByText('Retry');
    expect(retried).toBe(1);
  });
});
