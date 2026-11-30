import { countByType, editingIssuesAsText, groupByChapter, issueChapter } from './editingIssues';
import type { EditingIssue } from '../services/api';

const issue = (id: number, chapter: string | null, extra: Partial<EditingIssue> = {}): EditingIssue => ({
  id, chapter, error_text: `wrong ${id}`, correction: `right ${id}`, type: 'spelling', ...extra
});

describe('editing issues', () => {
  it('groups by chapter in document order, including chapters that recur after another', () => {
    const groups = groupByChapter([issue(1, null), issue(2, 'Chapter 1'), issue(3, 'Chapter 2'), issue(4, 'Chapter 1')]);
    expect(groups.map((g) => [g.chapter, g.items.map((i) => i.id)])).toEqual([
      ['Front matter', [1]],
      ['Chapter 1', [2, 4]],
      ['Chapter 2', [3]]
    ]);
  });

  it('reads the chapter from older "Chapter › Section" locations', () => {
    expect(issueChapter({ location: 'Chapter 3 › 3.2 Sampling' })).toBe('Chapter 3');
    expect(issueChapter({})).toBe('Front matter');
  });

  it('counts by type and copies as text by chapter', () => {
    const issues = [issue(1, 'Chapter 1', { type: 'grammar' }), issue(2, 'Chapter 1'), issue(3, 'Chapter 1', { error_type: 'Word Choice', type: undefined })];
    expect(countByType(issues).map((c) => [c.label, c.count])).toEqual([['Spelling', 1], ['Grammar', 1], ['Word choice', 1]]);
    expect(editingIssuesAsText([issue(1, 'Chapter 1', { section: '1.1 Aims', page: 4, explanation: 'Typo.' })])).toBe(
      'Chapter 1 (1)\n• Spelling: "wrong 1" → "right 1" (1.1 Aims, p. 4) — Typo.'
    );
  });
});
