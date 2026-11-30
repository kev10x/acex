import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ShieldAlert, X } from 'lucide-react';
import type { IntegrityClientEvent } from '../services/api';
import { integrityToastFor, type IntegrityToastMessage } from '../utils/integrityToasts';

export const TOAST_MS = 6000;
const MAX_VISIBLE = 3;

interface Toast extends IntegrityToastMessage {
  id: number;
  count: number;
}

/**
 * Short-lived warnings for monitored actions. A repeat of the same kind of action updates the
 * visible toast (with a count) and restarts its timer instead of stacking another one.
 */
export function useIntegrityToasts(durationMs = TOAST_MS) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Map<string, number>());
  const nextId = useRef(1);

  const dismiss = useCallback((key: string) => {
    window.clearTimeout(timers.current.get(key));
    timers.current.delete(key);
    setToasts((prev) => prev.filter((toast) => toast.key !== key));
  }, []);

  const notify = useCallback((event: IntegrityClientEvent) => {
    const message = integrityToastFor(event);
    if (!message) return;
    setToasts((prev) => {
      const existing = prev.find((toast) => toast.key === message.key);
      if (existing) return prev.map((toast) => (toast.key === message.key ? { ...toast, ...message, count: toast.count + 1 } : toast));
      return [...prev, { ...message, id: nextId.current++, count: 1 }].slice(-MAX_VISIBLE);
    });
    window.clearTimeout(timers.current.get(message.key));
    timers.current.set(message.key, window.setTimeout(() => dismiss(message.key), durationMs));
  }, [dismiss, durationMs]);

  useEffect(() => () => timers.current.forEach((timer) => window.clearTimeout(timer)), []);

  return { toasts, notify, dismiss };
}

export function IntegrityToasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (key: string) => void }) {
  return (
    <div
      aria-live="assertive"
      className="pointer-events-none fixed inset-x-0 top-4 z-[80] flex flex-col items-center gap-2 px-4"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role="alert"
          className="pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-lg border border-red-200 bg-white px-4 py-3 shadow-lg ring-1 ring-red-100"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 flex-shrink-0 text-red-600" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-red-800">
              {toast.title}
              {toast.count > 1 && <span className="ml-1.5 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium">×{toast.count}</span>}
            </p>
            <p className="mt-0.5 text-xs text-gray-600">{toast.detail}</p>
          </div>
          <button
            type="button"
            onClick={() => onDismiss(toast.key)}
            className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
            aria-label="Dismiss warning"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
