import type { EditingIssue } from '../services/api';

export const FRONT_MATTER = 'Front matter';

export const EDITING_TYPE_LABELS: Record<string, string> = {
  spelling: 'Spelling',
  grammar: 'Grammar',
  punctuation: 'Punctuation',
  word_choice: 'Word choice',
  consistency: 'Consistency',
  referencing: 'Referencing',
  formatting: 'Formatting'
};

export const issueType = (issue: { type?: string; error_type?: string }) =>
  String(issue.type || issue.error_type || 'grammar').toLowerCase().replace(/\s+/g, '_');

/** The chapter an issue belongs to (older issues only have "Chapter › Section" locations). */
export const issueChapter = (issue: { chapter?: string | null; location?: string | null }) =>
  issue.chapter || (issue.location ? issue.location.split(' › ')[0] : '') || FRONT_MATTER;

/** Items grouped by chapter, chapters in the order they first appear (document order). */
export function groupByChapter<T extends { chapter?: string | null; location?: string | null }>(items: T[]): { chapter: string; items: T[] }[] {
  const groups: { chapter: string; items: T[] }[] = [];
  const index = new Map<string, number>();
  for (const item of items) {
    const chapter = issueChapter(item);
    if (!index.has(chapter)) {
      index.set(chapter, groups.length);
      groups.push({ chapter, items: [] });
    }
    groups[index.get(chapter)!].items.push(item);
  }
  return groups;
}

/** Counts per issue type, in the standard type order, omitting zeros. */
export function countByType(issues: EditingIssue[]): { type: string; label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const issue of issues) counts.set(issueType(issue), (counts.get(issueType(issue)) || 0) + 1);
  const order = [...Object.keys(EDITING_TYPE_LABELS), ...Array.from(counts.keys()).filter((t) => !EDITING_TYPE_LABELS[t])];
  return order.filter((type) => counts.get(type)).map((type) => ({ type, label: EDITING_TYPE_LABELS[type] || type, count: counts.get(type)! }));
}

/** Plain text by chapter, for pasting into feedback. */
export function editingIssuesAsText(issues: EditingIssue[], title?: string): string {
  const lines: string[] = title ? [title, ''] : [];
  for (const group of groupByChapter(issues)) {
    lines.push(`${group.chapter} (${group.items.length})`);
    for (const issue of group.items) {
      const where = [issue.section, issue.page ? `p. ${issue.page}` : null].filter(Boolean).join(', ');
      const label = EDITING_TYPE_LABELS[issueType(issue)] || issueType(issue);
      lines.push(`• ${label}: "${issue.error_text}" → "${issue.correction}"${where ? ` (${where})` : ''}${issue.explanation ? ` — ${issue.explanation}` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}
