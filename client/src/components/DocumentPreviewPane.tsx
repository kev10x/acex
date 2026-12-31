import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, FileText, Loader2, Search, X } from 'lucide-react';
import { getApiErrorMessage } from '../services/api';

/** Where to show the document: a page (PDF) and/or words to find (text). `key` re-triggers it. */
export interface PreviewTarget {
  page?: number | null;
  quote?: string | null;
  key: number;
}

type Loaded =
  | { kind: 'pdf'; url: string }
  | { kind: 'text'; text: string; truncated: boolean };

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Words separated by any whitespace (line breaks in extracted text differ from the quote's).
const phrasePattern = (phrase: string) => {
  const words = phrase.trim().split(/\s+/).filter(Boolean).slice(0, 20).map(escapeRegExp);
  return words.length ? new RegExp(words.join('\\s+'), 'gi') : null;
};
const MAX_MARKS = 300;

async function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

/**
 * A side pane (full screen on phones) showing an uploaded document beside the page: a PDF in the
 * browser's viewer (jumping to a page), other documents as text with search (jumping to a quote).
 * `load` fetches the preview as a blob: a PDF, or JSON { kind: 'text', text } for other files.
 */
export default function DocumentPreviewPane({ title, subtitle, load, target, onClose }: {
  title: string;
  subtitle?: string;
  load: () => Promise<{ data: Blob }>;
  target?: PreviewTarget | null;
  onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [activeMatch, setActiveMatch] = useState(0);
  const textRef = useRef<HTMLDivElement>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    setLoaded(null);
    setError(null);
    (async () => {
      try {
        const { data } = await loadRef.current();
        if (cancelled) return;
        if (/pdf/i.test(data.type)) {
          url = URL.createObjectURL(data);
          setLoaded({ kind: 'pdf', url });
          return;
        }
        const body = JSON.parse(await blobText(data));
        if (cancelled) return;
        if (body?.kind === 'text') setLoaded({ kind: 'text', text: String(body.text || ''), truncated: Boolean(body.truncated) });
        else setError(body?.error || 'This document cannot be previewed.');
      } catch (e: any) {
        if (cancelled) return;
        // Error bodies arrive as blobs too.
        const blob = e?.response?.data;
        if (blob instanceof Blob) {
          try {
            setError(JSON.parse(await blobText(blob))?.error || 'Could not load the document.');
            return;
          } catch { /* fall through */ }
        }
        setError(getApiErrorMessage(e, 'Could not load the document.'));
      }
    })();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Jump to a comment's quote (text documents).
  useEffect(() => {
    if (target?.quote) {
      setSearch(target.quote.trim().split(/\s+/).slice(0, 12).join(' '));
      setActiveMatch(0);
    }
  }, [target?.key, target?.quote]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The text with search matches marked.
  const { nodes, matchCount } = useMemo(() => {
    if (loaded?.kind !== 'text') return { nodes: null, matchCount: 0 };
    const pattern = search.trim().length >= 2 ? phrasePattern(search) : null;
    if (!pattern) return { nodes: [loaded.text], matchCount: 0 };
    const parts: React.ReactNode[] = [];
    let last = 0;
    let count = 0;
    for (const match of Array.from(loaded.text.matchAll(pattern))) {
      if (count >= MAX_MARKS) break;
      const index = match.index ?? 0;
      parts.push(loaded.text.slice(last, index));
      parts.push(
        <mark key={index} data-match={count} className={count === activeMatch ? 'bg-amber-300 text-gray-900' : 'bg-amber-100 text-gray-900'}>
          {match[0]}
        </mark>
      );
      last = index + match[0].length;
      count += 1;
    }
    parts.push(loaded.text.slice(last));
    return { nodes: parts, matchCount: count };
  }, [loaded, search, activeMatch]);

  useEffect(() => {
    if (!matchCount) return;
    const el = textRef.current?.querySelector(`[data-match="${Math.min(activeMatch, matchCount - 1)}"]`);
    if (el && typeof (el as HTMLElement).scrollIntoView === 'function') (el as HTMLElement).scrollIntoView({ block: 'center' });
  }, [activeMatch, matchCount, search]);

  const pdfSrc = loaded?.kind === 'pdf' ? `${loaded.url}${target?.page ? `#page=${target.page}` : ''}` : null;

  return (
    <aside
      role="dialog"
      aria-label={`Document preview: ${title}`}
      className="fixed inset-0 z-[60] flex flex-col border-l border-gray-200 bg-white shadow-2xl sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[min(48rem,55vw)]"
    >
      <header className="flex items-start gap-2 border-b border-gray-200 px-4 py-3">
        <FileText className="mt-0.5 h-5 w-5 flex-shrink-0 text-primary-600" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold text-gray-900">{title}</h2>
          {subtitle && <p className="truncate text-xs text-gray-500">{subtitle}</p>}
          {target?.page && loaded?.kind === 'pdf' && <p className="text-xs text-primary-700">Page {target.page}</p>}
        </div>
        {pdfSrc && (
          <a href={pdfSrc} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-gray-700 hover:bg-gray-100">
            <ExternalLink className="h-3.5 w-3.5" /> New tab
          </a>
        )}
        <button type="button" onClick={onClose} aria-label="Close preview" className="rounded-md p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-700">
          <X className="h-5 w-5" />
        </button>
      </header>

      {loaded?.kind === 'text' && (
        <div className="flex items-center gap-2 border-b border-gray-100 px-4 py-2">
          <Search className="h-4 w-4 flex-shrink-0 text-gray-400" />
          <input
            value={search}
            onChange={(e) => { setSearch(e.target.value); setActiveMatch(0); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && matchCount) setActiveMatch((m) => (m + 1) % matchCount); }}
            placeholder="Find in document"
            aria-label="Find in document"
            className="min-w-0 flex-1 rounded-md border-gray-300 py-1 text-sm focus:border-primary-500 focus:ring-primary-500"
          />
          {search.trim().length >= 2 && (
            <span className="flex-shrink-0 text-xs text-gray-500">
              {matchCount ? `${Math.min(activeMatch, matchCount - 1) + 1} of ${matchCount}${matchCount >= MAX_MARKS ? '+' : ''}` : 'Not found'}
            </span>
          )}
          {matchCount > 1 && (
            <button type="button" onClick={() => setActiveMatch((m) => (m + 1) % matchCount)} className="flex-shrink-0 rounded px-1.5 py-0.5 text-xs text-gray-700 hover:bg-gray-100">Next</button>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden bg-gray-50">
        {!loaded && !error && (
          <p className="flex h-full items-center justify-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading the document…</p>
        )}
        {error && <p role="alert" className="m-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        {pdfSrc && <iframe key={pdfSrc} title={title} src={pdfSrc} className="h-full w-full border-0 bg-white" />}
        {loaded?.kind === 'text' && (
          <div ref={textRef} className="h-full overflow-y-auto px-4 py-3 sm:px-6">
            {loaded.truncated && <p className="mb-2 text-xs text-amber-800">Only the first part of this long document is shown.</p>}
            <div className="whitespace-pre-wrap break-words rounded-lg bg-white p-4 font-serif text-[15px] leading-relaxed text-gray-800 shadow-sm">{nodes}</div>
          </div>
        )}
      </div>
    </aside>
  );
}
