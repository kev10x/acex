import { integrityToastFor } from './integrityToasts';
import type { IntegrityClientEvent } from '../services/api';

const event = (e: Partial<IntegrityClientEvent> & { type: IntegrityClientEvent['type'] }) => ({ client_time: 0, ...e } as IntegrityClientEvent);

describe('integrityToastFor', () => {
  it('warns about actions the student chose, saying they were recorded', () => {
    expect(integrityToastFor(event({ type: 'paste', blocked: true }))).toEqual({
      key: 'paste',
      title: 'Pasting is not allowed and was blocked',
      detail: 'This has been recorded and your lecturer will see it.'
    });
    // Only logged (students were told it is allowed but recorded): no "not allowed".
    expect(integrityToastFor(event({ type: 'paste' }))?.title).toBe('Pasting is recorded in this assessment');
    expect(integrityToastFor(event({ type: 'copy' }))?.title).toBe('Copying is recorded in this assessment');
    expect(integrityToastFor(event({ type: 'cut' }))?.key).toBe('copy');
    expect(integrityToastFor(event({ type: 'screenshot_key' }))?.title).toBe('Screenshots are not allowed');
    expect(integrityToastFor(event({ type: 'print_attempt' }))?.title).toBe('Printing is not allowed');
    expect(integrityToastFor(event({ type: 'second_tab' }))?.title).toBe('This assessment is open in another tab or window');
  });

  it('says how long the student was away, ignoring brief blips', () => {
    expect(integrityToastFor(event({ type: 'focus_lost', duration_ms: 1200 }))).toBeNull();
    expect(integrityToastFor(event({ type: 'focus_lost', duration_ms: 12400 }))?.title).toBe('You left the assessment for 12 seconds');
    expect(integrityToastFor(event({ type: 'focus_lost', duration_ms: 300000 }))?.title).toBe('You left the assessment for 5 minutes');
    expect(integrityToastFor(event({ type: 'fullscreen_exit', duration_ms: 1000 }))?.title).toBe('You left full-screen mode for 1 second');
  });

  it('stays silent for signals that ordinary use can cause', () => {
    for (const type of ['text_burst', 'extension_injected', 'fullscreen_unsupported', 'webcam_unavailable', 'webcam_stopped'] as const) {
      expect(integrityToastFor(event({ type }))).toBeNull();
    }
    expect(integrityToastFor(event({ type: 'context_menu' }))).toBeNull();
    expect(integrityToastFor(event({ type: 'context_menu', blocked: true }))?.title).toBe('Right-click is disabled in this assessment');
  });
});
