import type { IntegrityClientEvent } from '../services/api';

export interface IntegrityToastMessage {
  /** Same key = same kind of action: a repeat updates the visible toast instead of stacking. */
  key: string;
  title: string;
  detail: string;
}

const RECORDED = 'This has been recorded and your lecturer will see it.';

const seconds = (ms?: number) => {
  const s = Math.max(1, Math.round((ms ?? 0) / 1000));
  return s >= 120 ? `${Math.round(s / 60)} minutes` : `${s} second${s === 1 ? '' : 's'}`;
};

// Brief focus losses (a system notification, an accidental click outside) are recorded but not
// worth alarming a student about.
export const AWAY_TOAST_MIN_MS = 2000;

/**
 * The warning a student sees for an action the monitor recorded, or null when no warning should
 * be shown. Only actions the student chose are warned about: signals that can come from ordinary
 * use (fast text from dictation or autocomplete, browser extensions) are recorded silently.
 */
export function integrityToastFor(event: IntegrityClientEvent): IntegrityToastMessage | null {
  const blocked = Boolean(event.blocked);
  switch (event.type) {
    // Where copy and paste are only logged, students were told they are allowed but recorded,
    // so the warning says it was recorded rather than that it is not allowed.
    case 'paste':
      return {
        key: 'paste',
        title: blocked ? 'Pasting is not allowed and was blocked' : 'Pasting is recorded in this assessment',
        detail: RECORDED
      };
    case 'copy':
    case 'cut':
      return {
        key: 'copy',
        title: blocked ? 'Copying is not allowed and was blocked' : 'Copying is recorded in this assessment',
        detail: RECORDED
      };
    case 'context_menu':
      return blocked
        ? { key: 'context_menu', title: 'Right-click is disabled in this assessment', detail: RECORDED }
        : null;
    case 'screenshot_key':
      return { key: 'screenshot', title: 'Screenshots are not allowed', detail: RECORDED };
    case 'print_attempt':
      return { key: 'print', title: 'Printing is not allowed', detail: RECORDED };
    case 'focus_lost':
      if ((event.duration_ms ?? 0) < AWAY_TOAST_MIN_MS) return null;
      return {
        key: 'focus_lost',
        title: `You left the assessment for ${seconds(event.duration_ms)}`,
        detail: `Leaving the assessment window is not allowed. ${RECORDED}`
      };
    case 'fullscreen_exit':
      return {
        key: 'fullscreen_exit',
        title: `You left full-screen mode for ${seconds(event.duration_ms)}`,
        detail: `Stay in full screen until you submit. ${RECORDED}`
      };
    case 'second_tab':
      return {
        key: 'second_tab',
        title: 'This assessment is open in another tab or window',
        detail: `Use one window only. ${RECORDED}`
      };
    default:
      return null;
  }
}
