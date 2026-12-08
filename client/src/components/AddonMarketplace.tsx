import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Cpu, GripVertical, Loader2, Plus, Puzzle, RefreshCw, Settings2, Trash2, Users, Wrench, XCircle } from 'lucide-react';
import { marketplaceAPI, type AddonSetupInput, type MarketplaceAddon, type MarketplaceView } from '../services/api';
import AddonSetupForm from './AddonSetupForm';
import AddonUsagePanel from './AddonUsagePanel';
import AddonAccessDialog from './AddonAccessDialog';
import { useAuth } from '../contexts/AuthContext';
import { addonsToAdd, addonsToRemove, byCategory, isAdded } from '../utils/marketplace';

const POLL_MS = 3000;
const DRAG_TYPE = 'application/x-acex-addon';

const STATUS: Record<string, { label: string; className: string }> = {
  installing: { label: 'Setting up…', className: 'bg-primary-100 text-primary-800' },
  active: { label: 'Active', className: 'bg-emerald-100 text-emerald-800' },
  needs_attention: { label: 'Needs attention', className: 'bg-amber-100 text-amber-800' },
  failed: { label: 'Setup failed', className: 'bg-red-100 text-red-800' }
};

type Pending = { kind: 'add' | 'remove' | 'configure'; addon: MarketplaceAddon };

/**
 * Add-on marketplace: drag an add-on into "Your organisation" (or press Add) to switch it on;
 * it is set up in the background and checked. Drag it back (or press Remove) to switch it off.
 */
export default function AddonMarketplace() {
  const { refreshUser } = useAuth();
  const refreshUserRef = useRef(refreshUser);
  refreshUserRef.current = refreshUser;
  const [view, setView] = useState<MarketplaceView | null>(null);
  const [organisationId, setOrganisationId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [dropTarget, setDropTarget] = useState<'org' | 'catalogue' | null>(null);
  const [section, setSection] = useState<'addons' | 'usage'>('addons');
  const [accessFor, setAccessFor] = useState<MarketplaceAddon | null>(null);

  const load = useCallback(async (orgId: number | null, quiet = false) => {
    try {
      const res = await marketplaceAPI.get(orgId);
      setView(res.data);
      if (!quiet) setError(null);
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not load the marketplace.');
    }
  }, []);

  useEffect(() => { load(organisationId); }, [load, organisationId]);

  const addons = useMemo(() => view?.addons || [], [view]);
  const installing = addons.some((a) => a.status === 'installing');

  // Follow background setup until it finishes, then refresh the menus for the new add-ons.
  useEffect(() => {
    if (!installing) return undefined;
    const timer = window.setInterval(() => load(organisationId, true), POLL_MS);
    return () => {
      window.clearInterval(timer);
      refreshUserRef.current().catch(() => {});
    };
  }, [installing, load, organisationId]);

  const available = addons.filter((a) => a.status === 'available');
  const attention = addons.filter((a) => a.status === 'needs_attention' || a.status === 'failed');
  const added = addons.filter((a) => a.status !== 'available');
  const nameOf = (id: string) => addons.find((a) => a.id === id)?.name || id;

  const [notice, setNotice] = useState<string | null>(null);

  const confirm = async (setup?: AddonSetupInput) => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (pending.kind === 'configure') {
        const res = await marketplaceAPI.configure(pending.addon.id, organisationId, setup || { answers: {} });
        setView(res.data);
        setNotice(res.data.summary ? `${pending.addon.name}: ${res.data.summary}` : `${pending.addon.name} settings saved.`);
        setPending(null);
        return;
      }
      const res = pending.kind === 'add'
        ? await marketplaceAPI.install(pending.addon.id, organisationId, setup)
        : await marketplaceAPI.remove(pending.addon.id, organisationId);
      setView(res.data);
      setPending(null);
      if (pending.kind === 'remove') await refreshUser().catch(() => {});
    } catch (e: any) {
      setError(e?.response?.data?.error || 'That did not work. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const runChecks = async () => {
    setChecking(true);
    setError(null);
    try {
      setView((await marketplaceAPI.check(organisationId)).data);
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not run the checks.');
    } finally {
      setChecking(false);
    }
  };

  const onDrop = (target: 'org' | 'catalogue') => (event: React.DragEvent) => {
    event.preventDefault();
    setDropTarget(null);
    const addon = addons.find((a) => a.id === event.dataTransfer.getData(DRAG_TYPE));
    if (!addon) return;
    if (target === 'org' && !isAdded(addon)) setPending({ kind: 'add', addon });
    if (target === 'catalogue' && isAdded(addon) && addon.status !== 'installing') setPending({ kind: 'remove', addon });
  };
  const dropProps = (target: 'org' | 'catalogue') => ({
    onDragOver: (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
      event.preventDefault();
      setDropTarget(target);
    },
    onDragLeave: () => setDropTarget(null),
    onDrop: onDrop(target)
  });
  const dragProps = (addon: MarketplaceAddon) => ({
    draggable: addon.status !== 'installing',
    onDragStart: (event: React.DragEvent) => {
      event.dataTransfer.setData(DRAG_TYPE, addon.id);
      event.dataTransfer.effectAllowed = 'move';
    }
  });

  if (!view) {
    return (
      <div className="flex justify-center p-10">
        {error ? <p className="text-sm text-red-700">{error}</p> : <Loader2 className="h-6 w-6 animate-spin text-primary-600" />}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-semibold text-gray-900"><Puzzle className="h-5 w-5 text-primary-600" /> Add-on Marketplace</h2>
          <p className="mt-1 max-w-2xl text-sm text-gray-600">
            Every organisation has the basic setup. Drag an add-on into <strong>Your organisation</strong> (or press <strong>Add</strong>) to switch it on for your organisation (you can limit it to some lecturers); it is set up and checked automatically. Add-ons are free for now.
          </p>
        </div>
        {view.organisations && (
          <label className="flex items-center gap-2 text-sm">
            <span className="font-medium text-gray-700">Organisation</span>
            <select
              value={organisationId ?? view.organisation_id ?? ''}
              onChange={(e) => setOrganisationId(e.target.value ? Number(e.target.value) : null)}
              className="rounded-md border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500"
            >
              {(organisationId ?? view.organisation_id) == null && <option value="">Choose an organisation</option>}
              {view.organisations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>
        )}
      </header>

      {notice && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 ring-1 ring-inset ring-emerald-200">{notice}</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-inset ring-red-200">{error}</p>}

      {view.addons !== null && (
        <div role="tablist" aria-label="Marketplace sections" className="flex gap-1 border-b border-gray-200">
          {([['addons', 'Add-ons'], ['usage', 'Usage']] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={section === value}
              onClick={() => setSection(value)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${section === value ? 'border-primary-600 text-primary-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* Problems the health checks could not fix themselves. */}
      {section === 'addons' && attention.length > 0 && (
        <p role="status" className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
          <span>{attention.length === 1 ? `${attention[0].name} needs attention.` : `${attention.length} add-ons need attention: ${attention.map((a) => a.name).join(', ')}.`} The details are on each card below.</span>
        </p>
      )}

      {view.addons === null ? (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">Choose the organisation whose add-ons you want to manage.</p>
      ) : section === 'usage' ? (
        <AddonUsagePanel organisationId={organisationId} />
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {/* Catalogue */}
          <section
            aria-label="Available add-ons"
            {...dropProps('catalogue')}
            className={`rounded-xl border-2 border-dashed p-4 transition-colors ${dropTarget === 'catalogue' ? 'border-red-300 bg-red-50/40' : 'border-transparent bg-gray-50'}`}
          >
            <h3 className="mb-3 text-sm font-semibold text-gray-800">Available add-ons</h3>
            {available.length === 0 && <p className="text-sm text-gray-500">Your organisation has every add-on.</p>}
            <div className="space-y-4">
              {byCategory(available).map((group) => (
                <div key={group.category}>
                  <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500">{group.category}</h4>
                  <ul className="space-y-2">
                    {group.addons.map((addon) => (
                      <li key={addon.id} {...dragProps(addon)} className="flex cursor-grab items-start gap-2 rounded-lg border border-gray-200 bg-white p-3 shadow-sm active:cursor-grabbing">
                        <GripVertical className="mt-0.5 hidden h-4 w-4 flex-shrink-0 text-gray-300 sm:block" aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-gray-900">{addon.name}</p>
                          <p className="mt-0.5 text-xs text-gray-600">{addon.description}</p>
                          {addon.requires.length > 0 && <p className="mt-1 text-[11px] text-gray-500">Needs: {addon.requires.map(nameOf).join(', ')}</p>}
                          {addon.ai_use && <p className="mt-1 flex items-center gap-1 text-[11px] text-gray-500"><Cpu className="h-3 w-3" /> {addon.ai_use}</p>}
                        </div>
                        <button
                          type="button"
                          onClick={() => setPending({ kind: 'add', addon })}
                          className="inline-flex flex-shrink-0 items-center gap-1 rounded-md bg-primary-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-primary-700"
                          aria-label={`Add ${addon.name}`}
                        >
                          <Plus className="h-3.5 w-3.5" /> Add
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          {/* The organisation */}
          <section
            aria-label="Your organisation"
            {...dropProps('org')}
            className={`rounded-xl border-2 border-dashed p-4 transition-colors ${dropTarget === 'org' ? 'border-primary-400 bg-primary-50/50' : 'border-primary-200 bg-white'}`}
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-gray-800">Your organisation</h3>
              <button
                type="button"
                onClick={runChecks}
                disabled={checking}
                className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Run health checks
              </button>
            </div>

            <details className="mb-3 rounded-lg bg-gray-50 px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium text-gray-700">Basic setup ({view.core.length} included)</summary>
              <ul className="mt-2 space-y-1 text-xs text-gray-600">
                {view.core.map((feature) => <li key={feature.id}><span className="font-medium text-gray-800">{feature.name}</span>: {feature.description}</li>)}
              </ul>
            </details>

            {added.length === 0 && (
              <p className="rounded-lg border border-dashed border-gray-300 p-6 text-center text-sm text-gray-500">
                Drag add-ons here to add them to your organisation.
              </p>
            )}
            <ul className="space-y-2">
              {added.map((addon) => {
                const status = STATUS[addon.status] || STATUS.active;
                const problems = (addon.health?.results || []).filter((r) => !r.ok);
                const fixes = (addon.health?.results || []).filter((r) => r.fixed);
                return (
                  <li key={addon.id} {...dragProps(addon)} className="rounded-lg border border-gray-200 bg-white p-3 shadow-sm">
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-gray-900">
                          {addon.name}
                          <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${status.className}`}>
                            {addon.status === 'installing' && <Loader2 className="h-3 w-3 animate-spin" />}
                            {addon.status === 'active' && <CheckCircle2 className="h-3 w-3" />}
                            {addon.status === 'needs_attention' && <AlertTriangle className="h-3 w-3" />}
                            {addon.status === 'failed' && <XCircle className="h-3 w-3" />}
                            {status.label}
                          </span>
                        </p>
                        {addon.config?.summary && addon.status !== 'installing' && <p className="mt-1 text-xs text-gray-600">{addon.config.summary}</p>}
                        {(addon.status === 'active' || addon.status === 'needs_attention') && (
                          <button type="button" onClick={() => setAccessFor(addon)} className="mt-1 inline-flex items-center gap-1 text-xs text-gray-600 hover:text-primary-700" aria-label={`Who can use ${addon.name}`}>
                            <Users className="h-3.5 w-3.5" />
                            {addon.access?.mode === 'selected'
                              ? `Limited to ${[
                                addon.access.department_ids.length ? `${addon.access.department_ids.length} department${addon.access.department_ids.length === 1 ? '' : 's'}` : null,
                                addon.access.user_ids.length ? `${addon.access.user_ids.length} lecturer${addon.access.user_ids.length === 1 ? '' : 's'}` : null
                              ].filter(Boolean).join(' and ') || 'management only'}`
                              : 'All lecturers'}
                            <span className="text-primary-700 underline-offset-2 hover:underline">· change</span>
                          </button>
                        )}
                        {problems.map((p) => <p key={p.id} className="mt-1 text-xs text-amber-800">{p.message}</p>)}
                        {fixes.map((p) => <p key={p.id} className="mt-1 flex items-start gap-1 text-xs text-emerald-700"><Wrench className="mt-0.5 h-3 w-3 flex-shrink-0" /> {p.message}</p>)}
                        {addon.checked_at && addon.status !== 'installing' && (
                          <p className="mt-1 text-[11px] text-gray-400">Checked {new Date(addon.checked_at).toLocaleString()}</p>
                        )}
                      </div>
                      {addon.status === 'failed' ? (
                        <button type="button" onClick={() => setPending({ kind: 'add', addon })} className="rounded-md border border-gray-300 px-2 py-1 text-xs text-gray-700 hover:bg-gray-50">Try again</button>
                      ) : addon.status !== 'installing' && (
                        <div className="flex flex-shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center">
                          {addon.setup_questions.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setPending({ kind: 'configure', addon })}
                              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-gray-700 hover:bg-gray-100"
                              aria-label={`Settings for ${addon.name}`}
                            >
                              <Settings2 className="h-3.5 w-3.5" /> Settings
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setPending({ kind: 'remove', addon })}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-red-700 hover:bg-red-50"
                            aria-label={`Remove ${addon.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Remove
                          </button>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      )}

      {accessFor && (
        <AddonAccessDialog
          addon={accessFor}
          organisationId={organisationId}
          onClose={() => setAccessFor(null)}
          onSaved={(next) => {
            setView(next);
            setAccessFor(null);
            setNotice(`Saved who can use ${accessFor.name}.`);
            refreshUserRef.current().catch(() => {});
          }}
        />
      )}

      {pending && view.addons && (
        <ConfirmDialog
          pending={pending}
          addons={view.addons}
          organisationId={organisationId}
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={confirm}
        />
      )}
    </div>
  );
}

function ConfirmDialog({ pending, addons, organisationId, busy, onCancel, onConfirm }: {
  pending: Pending;
  addons: MarketplaceAddon[];
  organisationId: number | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (setup?: AddonSetupInput) => void;
}) {
  const [setup, setSetup] = useState<AddonSetupInput | null>(null);
  const { kind, addon } = pending;
  const adding = kind === 'add';
  const configuring = kind === 'configure';
  const affected = adding ? addonsToAdd(addons, addon.id) : configuring ? [addon] : addonsToRemove(addons, addon.id);
  const others = affected.filter((a) => a.id !== addon.id);
  const notes = adding ? affected.map((a) => a.setup_note).filter(Boolean) : [];
  const hasQuestions = !adding && !configuring ? false : affected.some((a) => a.setup_questions.length > 0);
  const waiting = hasQuestions && !setup;
  const title = adding ? `Add ${addon.name}?` : configuring ? `${addon.name} settings` : `Remove ${addon.name}?`;
  const confirmLabel = configuring
    ? 'Save and apply'
    : adding ? (others.length ? `Add ${affected.length} add-ons` : 'Add') : (others.length ? `Remove ${affected.length} add-ons` : 'Remove');
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/50 p-4" role="dialog" aria-modal="true" aria-labelledby="addon-dialog-title">
      <div className={`max-h-[90vh] w-full overflow-y-auto rounded-xl bg-white p-5 shadow-xl ${hasQuestions ? 'max-w-lg' : 'max-w-md'}`}>
        <h3 id="addon-dialog-title" className="text-base font-semibold text-gray-900">{title}</h3>
        <p className="mt-2 text-sm text-gray-600">{addon.description}</p>
        {others.length > 0 && (
          <p className="mt-3 rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">
            {adding ? 'It needs, so this also adds: ' : 'These depend on it and will also be removed: '}
            <strong>{others.map((a) => a.name).join(', ')}</strong>
          </p>
        )}
        {notes.map((note) => (
          <p key={note} className="mt-3 flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" /> {note}
          </p>
        ))}
        {hasQuestions && (
          <AddonSetupForm
            addonId={addon.id}
            organisationId={organisationId}
            mode={configuring ? 'configure' : 'add'}
            current={configuring ? addon.config?.answers : undefined}
            onChange={setSetup}
          />
        )}
        {kind === 'remove' && (
          <p className="mt-3 text-sm text-gray-600">
            Its features are switched off for everyone in your organisation. Work already done (results, revisions, reports) is kept, and you can add it again at any time.
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={busy} className="rounded-md px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100">Cancel</button>
          <button
            type="button"
            onClick={() => onConfirm(setup || undefined)}
            disabled={busy || waiting}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50 ${kind === 'remove' ? 'bg-red-600 hover:bg-red-700' : 'bg-primary-600 hover:bg-primary-700'}`}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
