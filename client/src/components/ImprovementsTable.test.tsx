import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import ImprovementsTable from './ImprovementsTable';
import type { ImprovementPlan } from '../services/api';

const plan: ImprovementPlan = {
  generated_at: '2026-12-01T10:00:00Z',
  rows: [
    { id: 1, section: 'Chapter 3 › 3.2 Sampling', issue: 'Sample size not justified.', change: 'Justify the fourteen interviews.', priority: 'high', criterion: 'Methodology' },
    { id: 2, section: 'Chapter 3 › 3.2 Sampling', issue: 'Sampling frame unclear.', change: 'Describe how principals were selected.', priority: 'medium', criterion: 'Methodology' },
    { id: 3, section: 'Whole document', issue: 'Typos.', change: 'Proofread.', priority: 'low', criterion: null }
  ]
};

describe('ImprovementsTable', () => {
  it('lists changes by section (shown once per section) and filters to high priority', () => {
    render(<ImprovementsTable plan={plan} />);
    expect(screen.getByText('3 changes for the next revision, 1 high priority.')).toBeTruthy();
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).getByText('Chapter 3 › 3.2 Sampling')).toBeTruthy();
    expect(within(rows[1]).getByText('Describe how principals were selected.')).toBeTruthy();
    expect(within(rows[2]).getByText('Whole document')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('High priority only'));
    expect(screen.getAllByRole('row')).toHaveLength(2);
    expect(screen.queryByText('Proofread.')).toBeNull();
  });

  it('offers to build the table when there is none, and shows progress and failures', async () => {
    let built = 0;
    const { rerender } = render(<ImprovementsTable plan={null} onBuild={async () => { built += 1; }} />);
    fireEvent.click(screen.getByText('Build the table'));
    await screen.findByText('Build the table');
    expect(built).toBe(1);

    rerender(<ImprovementsTable plan={{ status: 'generating' }} />);
    expect(screen.getByText(/Building the table of improvements/)).toBeTruthy();

    rerender(<ImprovementsTable plan={{ status: 'failed', error: 'rate limited' }} onBuild={async () => {}} />);
    expect(screen.getByText('The table could not be built: rate limited')).toBeTruthy();
    expect(screen.getByText('Try again')).toBeTruthy();
  });
});
