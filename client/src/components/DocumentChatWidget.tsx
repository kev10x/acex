import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, FileSearch, Loader2, RotateCcw, Send, X } from 'lucide-react';
import type { DocumentChatReply } from '../services/api';

export interface DocumentChatMessage {
  role: 'user' | 'assistant';
  content: string;
  excerpts?: boolean;
  error?: boolean;
}

/**
 * Lecturer chat about a marked document. The conversation resets when `contextKey` changes
 * (another result or revision).
 */
export default function DocumentChatWidget({
  contextKey,
  title,
  subtitle,
  suggestions,
  headerExtra,
  send
}: {
  contextKey: string;
  title: string;
  subtitle?: string;
  suggestions: string[];
  headerExtra?: React.ReactNode;
  send: (question: string, history: { role: string; content: string }[]) => Promise<DocumentChatReply>;
}) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<DocumentChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => { setMessages([]); setInput(''); }, [contextKey]);
  useEffect(() => {
    if (open) window.setTimeout(() => endRef.current?.scrollIntoView?.({ behavior: 'smooth' }), 50);
  }, [messages, open, loading]);

  const ask = async (text: string) => {
    const question = text.trim();
    if (!question || loading) return;
    const history = messages.filter((m) => !m.error).map(({ role, content }) => ({ role, content }));
    setMessages((prev) => [...prev, { role: 'user', content: question }]);
    setInput('');
    setLoading(true);
    try {
      const reply = await send(question, history.slice(-10));
      setMessages((prev) => [...prev, { role: 'assistant', content: reply.answer, excerpts: reply.context?.mode === 'excerpts' }]);
    } catch (e: any) {
      setMessages((prev) => [...prev, {
        role: 'assistant',
        content: e?.response?.data?.error || 'Sorry, the question could not be answered. Please try again.',
        error: true
      }]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed bottom-6 right-4 z-[60] flex flex-col items-end gap-3 sm:right-6">
      {open && (
        <div className="flex h-[min(640px,calc(100vh-7rem))] w-[min(30rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl">
          <div className="flex-shrink-0 bg-primary-700 px-4 py-3 text-white">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <FileSearch className="h-4 w-4 flex-shrink-0 text-primary-200" />
                  <span className="truncate">{title}</span>
                </p>
                {subtitle && <p className="mt-0.5 truncate text-xs text-primary-100">{subtitle}</p>}
              </div>
              <div className="flex flex-shrink-0 items-center gap-1">
                {messages.length > 0 && (
                  <button type="button" onClick={() => setMessages([])} className="rounded p-1 text-primary-100 hover:bg-primary-600 hover:text-white" title="Start a new conversation" aria-label="Start a new conversation">
                    <RotateCcw className="h-4 w-4" />
                  </button>
                )}
                <button type="button" onClick={() => setOpen(false)} className="rounded p-1 text-primary-100 hover:bg-primary-600 hover:text-white" aria-label="Close document chat">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            {headerExtra && <div className="mt-2 text-xs">{headerExtra}</div>}
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto bg-gray-50 p-4">
            {messages.length === 0 && (
              <div className="space-y-3 text-sm text-gray-600">
                <p>Ask about the document and its marking. Answers quote the document and say where things are.</p>
                <div className="flex flex-wrap gap-2">
                  {suggestions.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => ask(suggestion)}
                      className="rounded-full border border-primary-200 bg-white px-3 py-1 text-left text-xs text-primary-800 hover:bg-primary-50"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((message, index) => (
              <div key={index} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[88%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm leading-relaxed ${
                  message.role === 'user'
                    ? 'bg-primary-600 text-white'
                    : message.error
                      ? 'border border-red-200 bg-red-50 text-red-800'
                      : 'border border-gray-200 bg-white text-gray-800 shadow-sm'
                }`}>
                  {message.content}
                  {message.excerpts && (
                    <p className="mt-1.5 border-t border-gray-100 pt-1 text-[11px] italic text-gray-500">
                      Answered from the parts of the document that match your question. Name a chapter or term to look elsewhere.
                    </p>
                  )}
                </div>
              </div>
            ))}
            {loading && (
              <div className="flex items-center gap-2 text-sm italic text-gray-500">
                <Loader2 className="h-4 w-4 animate-spin" /> Reading the document…
              </div>
            )}
            <div ref={endRef} />
          </div>

          <form
            className="flex flex-shrink-0 items-end gap-2 border-t border-gray-200 bg-white p-3"
            onSubmit={(e) => { e.preventDefault(); ask(input); }}
          >
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  ask(input);
                }
              }}
              rows={2}
              maxLength={2000}
              placeholder="Ask about this document… (Shift+Enter for a new line)"
              aria-label="Question about the document"
              disabled={loading}
              className="flex-1 resize-none rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500"
            />
            <button
              type="submit"
              disabled={!input.trim() || loading}
              className="inline-flex items-center rounded-md bg-primary-600 px-3 py-2 text-white hover:bg-primary-700 disabled:opacity-40"
              aria-label="Send question"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex h-12 items-center gap-2 rounded-full bg-primary-700 px-4 text-sm font-semibold text-white shadow-lg hover:bg-primary-800"
        aria-label={open ? 'Collapse document chat' : 'Ask about this document'}
      >
        {open ? <ChevronDown className="h-5 w-5" /> : <FileSearch className="h-5 w-5" />}
        {!open && <span className="hidden sm:inline">Ask about this document</span>}
      </button>
    </div>
  );
}
