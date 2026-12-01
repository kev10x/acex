import { improvementsAsCsv, improvementsAsTsv, startsSection } from './improvementPlan';
import type { ImprovementRow } from '../services/api';

const rows: ImprovementRow[] = [
  { id: 1, section: 'Chapter 3 › 3.2 Sampling', issue: 'Sample size not justified.', change: 'Justify "14", citing saturation.', priority: 'high', criterion: 'Methodology' },
  { id: 2, section: 'Chapter 3 › 3.2 Sampling', issue: 'Tab\there', change: 'Line\nbreak', priority: 'low', criterion: null },
  { id: 3, section: 'Whole document', issue: 'Typos, many.', change: 'Proofread.', priority: 'medium', criterion: null }
];

describe('improvement plan helpers', () => {
  it('copies as a tab-separated table for Word or Excel', () => {
    expect(improvementsAsTsv(rows).split('\n')).toEqual([
      '#\tSection\tWhat needs to improve\tChange to make\tPriority\tCriterion',
      '1\tChapter 3 › 3.2 Sampling\tSample size not justified.\tJustify "14", citing saturation.\tHigh\tMethodology',
      '2\tChapter 3 › 3.2 Sampling\tTab here\tLine break\tLow\t',
      '3\tWhole document\tTypos, many.\tProofread.\tMedium\t'
    ]);
  });

  it('quotes CSV cells that need it', () => {
    const lines = improvementsAsCsv(rows).split('\r\n');
    expect(lines[1]).toBe('1,Chapter 3 › 3.2 Sampling,Sample size not justified.,"Justify ""14"", citing saturation.",High,Methodology');
    expect(lines[3]).toBe('3,Whole document,"Typos, many.",Proofread.,Medium,');
  });

  it('marks where a new section starts', () => {
    expect(rows.map((_, i) => startsSection(rows, i))).toEqual([true, false, true]);
  });
});
