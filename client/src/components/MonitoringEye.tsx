import React from 'react';
import { Eye } from 'lucide-react';

/** The blinking eye on its own, for use inside other elements (e.g. the monitoring bar). */
export function BlinkingEye({ className = 'h-4 w-4' }: { className?: string }) {
  return <Eye className={`acex-eye-blink ${className}`} aria-hidden="true" />;
}

/**
 * A small blinking eye in the top-right margin while a monitored assessment is in progress.
 * Only on wide screens, where that margin is empty; it ignores the pointer, so it never blocks
 * anything. On narrower screens the eye is shown inside the monitoring bar instead.
 */
export default function MonitoringEye({ offsetForBanner = false }: { offsetForBanner?: boolean }) {
  return (
    <div
      className={`pointer-events-none fixed right-3 z-[65] hidden items-center gap-1.5 rounded-full bg-white/85 px-2.5 py-1.5 text-xs font-medium text-violet-700 shadow-sm ring-1 ring-violet-200 backdrop-blur-sm lg:flex ${offsetForBanner ? 'top-12' : 'top-3'}`}
      role="status"
      aria-label="This assessment is being monitored"
      title="This assessment is being monitored"
      data-testid="monitoring-eye"
    >
      <BlinkingEye />
      <span aria-hidden="true">Monitored</span>
    </div>
  );
}
