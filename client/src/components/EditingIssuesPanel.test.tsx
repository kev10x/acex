import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { EditingComparisonPanel, EditingIssuesPanel } from './EditingIssuesPanel';
import type { EditingComparison, EditingIssue } from '../services/api';

const issues: EditingIssue[] = [
  { id: 1, type: 'spelling', chapter: 'Abstract', error_text: 'recieve', correction: 'receive' },
  { id: 2, type: 'grammar', chapter: 'CHAPTER 1 INTRODUCTION', section: '1.1 Background', page: 4, error_text: 'Teachers leaves', correction: 'Teachers leave', explanation: 'Agreement.' },
  { id: 3, type: 'referencing', chapter: 'CHAPTER 1 INTRODUCTION', error_text: '(Smith 2019)', correction: '(Smith, 2019)' }
];

describe('EditingIssuesPanel', () => {
  it('lists issues under their chapters and filters by type', () => {
    render(<EditingIssuesPanel issues={issues} />);
    const chapter1 = screen.getByText('CHAPTER 1 INTRODUCTION').closest('section')!;
    expect(within(chapter1).getByText('2 issues')).toBeTruthy();
    expect(within(chapter1).getByText('Teachers leaves')).toBeTruthy();
    expect(within(chapter1).getByText('Agreement. · 1.1 Background · p. 4')).toBeTruthy();
    expect(screen.getByText('Abstract')).toBeTruthy();

    fireEvent.click(screen.getByText('Referencing 1'));
    expect(screen.queryByText('Abstract')).toBeNull();
    expect(screen.getByText('(Smith 2019)')).toBeTruthy();
    expect(screen.queryByText('Teachers leaves')).toBeNull();
  });

  it('says so when there are no issues', () => {
    render(<EditingIssuesPanel issues={[]} />);
    expect(screen.getByText(/No spelling, grammar/)).toBeTruthy();
  });
});

describe('EditingComparisonPanel', () => {
  it('summarises earlier issues by chapter and can show only those still there', () => {
    const comparison: EditingComparison = {
      type: 'editing', previous_revision: 1, previous_total: 2, corrected: 1, changed: 0, still_present: 1, current_total: 3,
      items: [
        { id: 1, type: 'spelling', error_text: 'recieve', correction: 'receive', chapter: 'Abstract', location: 'Abstract', status: 'corrected' },
        { id: 2, type: 'grammar', error_text: 'Teachers leaves', correction: 'Teachers leave', chapter: 'CHAPTER 1', location: 'CHAPTER 1', status: 'still_present' }
      ]
    };
    render(<EditingComparisonPanel comparison={comparison} />);
    expect(screen.getByText('1 corrected')).toBeTruthy();
    expect(screen.getByText('Corrected')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Only show issues still there'));
    expect(screen.queryByText('Corrected')).toBeNull();
    expect(screen.getByText('Still there')).toBeTruthy();
  });
});
