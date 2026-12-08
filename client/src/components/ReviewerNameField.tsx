import React, { useEffect, useState } from 'react';
import { Loader2, PenLine } from 'lucide-react';
import { reviewerAPI, getApiErrorMessage, type ReviewerName } from '../services/api';

/**
 * "Signed as …": the reviewer name shown as the author of PDF annotations and Word comments,
 * with an inline editor. Saved per user; empty goes back to the account name.
 */
export default function ReviewerNameField({ className = '' }: { className?: string }) {
  const [reviewer, setReviewer] = useState<ReviewerName | null>(null);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    reviewerAPI.get()
      .then((res) => { if (!cancelled) setReviewer(res.data); })
      .catch(() => { /* optional: the downloads still work with the account name */ });
    return () => { cancelled = true; };
  }, []);

  if (!reviewer) return null;

  const save = async (next: string | null) => {
    setSaving(true);
    setError(null);
    try {
      setReviewer((await reviewerAPI.set(next)).data);
      setEditing(false);
    } catch (e) {
      setError(getApiErrorMessage(e, 'Could not save the name.'));
    } finally {
      setSaving(false);
    }
  };

  if (!editing) {
    return (
      <p className={`flex flex-wrap items-center gap-1 text-xs text-gray-600 ${className}`}>
        <PenLine className="h-3.5 w-3.5 text-gray-400" />
        Annotations and comments are signed as <span className="font-semibold text-gray-800">{reviewer.effective}</span>
        <button
          type="button"
          onClick={() => { setValue(reviewer.reviewer_name || reviewer.effective); setEditing(true); }}
          className="font-medium text-primary-700 hover:underline"
        >
          Change
        </button>
      </p>
    );
  }

  return (
    <form
      className={`flex flex-wrap items-center gap-2 text-xs ${className}`}
      onSubmit={(e) => { e.preventDefault(); void save(value.trim() || null); }}
    >
      <label htmlFor="reviewer-name" className="text-gray-700">Reviewer name</label>
      <input
        id="reviewer-name"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={120}
        placeholder={reviewer.default_name}
        autoFocus
        className="w-56 max-w-full rounded-md border-gray-300 py-1 text-xs focus:border-primary-500 focus:ring-primary-500"
      />
      <button type="submit" disabled={saving} className="inline-flex items-center gap-1 rounded-md bg-primary-600 px-2 py-1 font-semibold text-white hover:bg-primary-700 disabled:opacity-50">
        {saving && <Loader2 className="h-3 w-3 animate-spin" />} Save
      </button>
      {reviewer.reviewer_name && (
        <button type="button" disabled={saving} onClick={() => void save(null)} className="rounded-md px-2 py-1 text-gray-700 hover:bg-gray-100">
          Use {reviewer.default_name}
        </button>
      )}
      <button type="button" disabled={saving} onClick={() => setEditing(false)} className="rounded-md px-2 py-1 text-gray-500 hover:bg-gray-100">Cancel</button>
      {error && <span role="alert" className="w-full text-red-700">{error}</span>}
    </form>
  );
}
