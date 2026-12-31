import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import ChapterChecklistPanel from './ChapterChecklistPanel';
import type { ChapterAssessment } from '../services/api';

const assessment: ChapterAssessment = {
  parts: [
    { title: 'Chapter 1 Introduction', characters: 45000, assessed: true, summary: 'Sets out the research questions.' },
    { title: 'Chapter 3 Methodology', characters: 60000, assessed: false, summary: null }
  ],
  checklist: [{
    criterion: 'Research design',
    max_points: 30,
    items: [
      { id: 'C1.1', look_for: 'States the research questions', status: 'met', found_in: ['Chapter 1 Introduction'], evidence: [{ part: 'Chapter 1 Introduction', status: 'met', quote: 'The research questions are: why do teachers leave?', note: 'Clear.' }] },
      { id: 'C1.2', look_for: 'Addresses research ethics', status: 'not_found', found_in: [], evidence: [] }
    ]
  }]
};

describe('ChapterChecklistPanel', () => {
  it('shows each checklist item, where it was met with its quote, and the parts not assessed', () => {
    const onLocate = vi.fn();
    render(<ChapterChecklistPanel assessment={assessment} onLocate={onLocate} />);
    expect(screen.getByText(/1 items met · 0 partly · 1 not found/)).toBeTruthy();
    expect(screen.getByText(/Not assessed: Chapter 3 Methodology/)).toBeTruthy();
    expect(screen.getByText('Not found')).toBeTruthy();

    fireEvent.click(screen.getByText('States the research questions'));
    expect(screen.getByText('“The research questions are: why do teachers leave?”')).toBeTruthy();
    fireEvent.click(screen.getByText('Show in document'));
    expect(onLocate).toHaveBeenCalledWith({ quote: 'The research questions are: why do teachers leave?' });

    fireEvent.click(screen.getByText(/Show the parts that were read/));
    expect(screen.getByText('Sets out the research questions.')).toBeTruthy();
  });
});
