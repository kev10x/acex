import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import { IntegrityToasts, useIntegrityToasts } from './IntegrityToasts';
import type { IntegrityClientEvent } from '../services/api';

let notify: (event: IntegrityClientEvent) => void = () => {};
function Harness() {
  const toasts = useIntegrityToasts(6000);
  notify = toasts.notify;
  return <IntegrityToasts toasts={toasts.toasts} onDismiss={toasts.dismiss} />;
}
const event = (e: Partial<IntegrityClientEvent> & { type: IntegrityClientEvent['type'] }) => ({ client_time: 0, ...e } as IntegrityClientEvent);

describe('IntegrityToasts', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows a warning that disappears by itself, and counts repeats instead of stacking', () => {
    render(<Harness />);
    act(() => notify(event({ type: 'paste', blocked: true })));
    expect(screen.getByRole('alert').textContent).toContain('Pasting is not allowed and was blocked');
    expect(screen.getByRole('alert').textContent).toContain('This has been recorded and your lecturer will see it.');

    act(() => { vi.advanceTimersByTime(4000); notify(event({ type: 'paste', blocked: true })); });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByText('×2')).toBeTruthy();

    act(() => { vi.advanceTimersByTime(4000); });
    expect(screen.queryByRole('alert')).toBeTruthy(); // the repeat restarted the timer
    act(() => { vi.advanceTimersByTime(2500); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows different actions separately (at most three), ignores silent ones, and can be dismissed', () => {
    render(<Harness />);
    act(() => {
      notify(event({ type: 'text_burst', chars: 400 }));
      notify(event({ type: 'copy' }));
      notify(event({ type: 'screenshot_key' }));
      notify(event({ type: 'print_attempt' }));
      notify(event({ type: 'focus_lost', duration_ms: 9000 }));
    });
    const titles = screen.getAllByRole('alert').map((el) => el.querySelector('p')?.textContent);
    expect(titles).toEqual(['Screenshots are not allowed', 'Printing is not allowed', 'You left the assessment for 9 seconds']);

    fireEvent.click(screen.getAllByLabelText('Dismiss warning')[0]);
    expect(screen.getAllByRole('alert')).toHaveLength(2);
  });
});
