import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Search } from 'lucide-react';
import {
  marketplaceAPI,
  getApiErrorMessage,
  type MarketplaceAddon,
  type MarketplacePeople,
  type MarketplaceView
} from '../services/api';

/** "Who can use it": everyone in the organisation, or chosen departments and lecturers. */
export default function AddonAccessDialog({ addon, organisationId, onClose, onSaved }: {
  addon: MarketplaceAddon;
  organisationId: number | null;
  onClose: () => void;
  onSaved: (view: MarketplaceView) => void;
}) {
  const [people, setPeople] = useState<MarketplacePeople | null>(null);
  const [mode, setMode] = useState<'everyone' | 'selected'>(addon.access?.mode || 'everyone');
  const [departments, setDepartments] = useState<Set<number>>(new Set(addon.access?.department_ids || []));
  const [lecturers, setLecturers] = useState<Set<number>>(new Set(addon.access?.user_ids || []));
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    marketplaceAPI.people(organisationId)
      .then((res) => setPeople(res.data))
      .catch((e) => setError(getApiErrorMessage(e, 'Could not load departments and lecturers.')));
  }, [organisationId]);

  const toggle = (set: Set<number>, update: (next: Set<number>) => void, id: number) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id); else next.add(id);
    update(next);
  };
  const departmentName = useMemo(() => new Map((people?.departments || []).map((d) => [d.id, d.name])), [people]);
  const shownLecturers = (people?.lecturers || []).filter((u) => !filter.trim() || u.name.toLowerCase().includes(filter.trim().toLowerCase()));
  // Lecturers who get access through a chosen department.
  const viaDepartment = (departmentId: number | null) => departmentId != null && departments.has(departmentId);
  const reach = (people?.lecturers || []).filter((u) => lecturers.has(u.id) || viaDepartment(u.department_id)).length;
  const nothingChosen = mode === 'selected' && departments.size === 0 && lecturers.size === 0;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await marketplaceAPI.setAccess(addon.id, organisationId, mode === 'everyone'
        ? { mode: 'everyone' }
        : { mode: 'selected', department_ids: Array.from(departments), user_ids: Array.from(lecturers) });
      onSaved(res.data);
    } catch (e) {
      setError(getApiErrorMessage(e, 'Could not save.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/50 p-4" role="dialog" aria-modal="true" aria-labelledby="addon-access-title">
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-xl bg-white shadow-xl">
        <div className="border-b border-gray-100 p-5">
          <h3 id="addon-access-title" className="text-base font-semibold text-gray-900">Who can use {addon.name}?</h3>
          <p className="mt-1 text-sm text-gray-600">Management can always use it, and students are never affected.</p>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          <fieldset className="space-y-2">
            <legend className="sr-only">Access</legend>
            {([
              ['everyone', 'Every lecturer in the organisation'],
              ['selected', 'Only chosen departments and lecturers']
            ] as const).map(([value, label]) => (
              <label key={value} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${mode === value ? 'border-primary-500 bg-primary-50' : 'border-gray-200'}`}>
                <input type="radio" name="addon-access" checked={mode === value} onChange={() => setMode(value)} className="text-primary-600 focus:ring-primary-500" />
                {label}
              </label>
            ))}
          </fieldset>

          {mode === 'selected' && !people && !error && <p className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>}
          {mode === 'selected' && people && (
            <>
              <div>
                <h4 className="text-sm font-medium text-gray-800">Departments</h4>
                {people.departments.length === 0 ? (
                  <p className="mt-1 text-xs text-gray-500">No departments yet (Admin → Departments).</p>
                ) : (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {people.departments.map((d) => (
                      <label key={d.id} className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${departments.has(d.id) ? 'border-primary-500 bg-primary-50 text-primary-800' : 'border-gray-200 text-gray-700'}`}>
                        <input type="checkbox" checked={departments.has(d.id)} onChange={() => toggle(departments, setDepartments, d.id)} className="h-3.5 w-3.5 rounded text-primary-600 focus:ring-primary-500" />
                        {d.name}
                      </label>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <h4 className="text-sm font-medium text-gray-800">Lecturers</h4>
                <div className="mt-1.5 flex items-center gap-2 rounded-md border border-gray-300 px-2">
                  <Search className="h-4 w-4 text-gray-400" />
                  <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a lecturer" aria-label="Find a lecturer" className="min-w-0 flex-1 border-0 py-1.5 text-sm focus:ring-0" />
                </div>
                <ul className="mt-1.5 max-h-52 divide-y divide-gray-100 overflow-y-auto rounded-md border border-gray-200">
                  {shownLecturers.map((u) => (
                    <li key={u.id}>
                      <label className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm">
                        <input
                          type="checkbox"
                          checked={lecturers.has(u.id) || viaDepartment(u.department_id)}
                          disabled={viaDepartment(u.department_id)}
                          onChange={() => toggle(lecturers, setLecturers, u.id)}
                          className="rounded text-primary-600 focus:ring-primary-500"
                        />
                        <span className="min-w-0 flex-1 truncate text-gray-900">{u.name}</span>
                        {u.department_id != null && <span className="text-xs text-gray-500">{departmentName.get(u.department_id)}{viaDepartment(u.department_id) ? ' (whole department)' : ''}</span>}
                      </label>
                    </li>
                  ))}
                  {shownLecturers.length === 0 && <li className="px-3 py-2 text-xs text-gray-500">No lecturers found.</li>}
                </ul>
                <p className="mt-1.5 text-xs text-gray-600">{reach} of {people.lecturers.length} lecturers can use it.</p>
              </div>
            </>
          )}
          {nothingChosen && people && <p className="text-xs text-amber-800">Nobody but management will be able to use it until you choose someone.</p>}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-gray-100 p-4">
          <button type="button" onClick={onClose} disabled={saving} className="rounded-md px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100">Cancel</button>
          <button type="button" onClick={save} disabled={saving || (mode === 'selected' && !people)} className="inline-flex items-center gap-1.5 rounded-md bg-primary-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-primary-700 disabled:opacity-50">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
          </button>
        </div>
      </div>
    </div>
  );
}
