import React from 'react';
import { render, screen } from '@testing-library/react';
import MonitoringEye from './MonitoringEye';

describe('MonitoringEye', () => {
  it('is announced as monitoring, ignores the pointer, and moves below the preview banner', () => {
    const { rerender } = render(<MonitoringEye />);
    const eye = screen.getByRole('status', { name: 'This assessment is being monitored' });
    expect(eye.className).toContain('pointer-events-none');
    expect(eye.className).toContain('top-3');
    expect(eye.querySelector('.acex-eye-blink')).toBeTruthy();
    rerender(<MonitoringEye offsetForBanner />);
    expect(screen.getByRole('status').className).toContain('top-12');
  });
});
