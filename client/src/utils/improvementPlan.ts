import type { ImprovementRow } from '../services/api';

const PRIORITY_LABELS: Record<string, string> = { high: 'High', medium: 'Medium', low: 'Low' };
export const priorityLabel = (priority: string) => PRIORITY_LABELS[priority] || priority;

const HEADERS = ['#', 'Section', 'What needs to improve', 'Change to make', 'Priority', 'Criterion'];
const cells = (row: ImprovementRow) => [String(row.id), row.section, row.issue, row.change, priorityLabel(row.priority), row.criterion || ''];

/** Tab-separated, so it pastes into Word or Excel as a table. */
export function improvementsAsTsv(rows: ImprovementRow[]): string {
  const clean = (value: string) => value.replace(/[\t\r\n]+/g, ' ');
  return [HEADERS, ...rows.map(cells)].map((line) => line.map(clean).join('\t')).join('\n');
}

/** CSV for download (Excel opens it). */
export function improvementsAsCsv(rows: ImprovementRow[]): string {
  const quote = (value: string) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  return [HEADERS, ...rows.map(cells)].map((line) => line.map(quote).join(',')).join('\r\n');
}

/** Whether a row starts a new section (consecutive rows in the same section show it once). */
export const startsSection = (rows: ImprovementRow[], index: number) => index === 0 || rows[index - 1].section !== rows[index].section;
