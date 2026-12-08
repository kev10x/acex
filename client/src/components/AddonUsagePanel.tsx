import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { marketplaceAPI, getApiErrorMessage, type MarketplaceUsage } from '../services/api';

const PERIODS = [7, 30, 90];
const money = (value: number) => (value > 0 && value < 0.01 ? '< $0.01' : `$${value.toFixed(2)}`);
const count = (value: number) => value.toLocaleString();
const shortDate = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

function StatTile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-3">
      <p className="text-xs font-medium text-gray-500">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-gray-900">{value}</p>
      {note && <p className="mt-0.5 text-[11px] text-gray-500">{note}</p>}
    </div>
  );
}

// AI calls per day: one series (no legend), a tooltip per bar, and a table view.
function DailyChart({ daily }: { daily: MarketplaceUsage['daily'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const max = Math.max(1, ...daily.map((d) => d.calls));
  const active = hover == null ? null : daily[hover];
  const labelEvery = Math.ceil(daily.length / 6);

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-gray-800">AI calls per day</h4>
        <button type="button" onClick={() => setAsTable((v) => !v)} className="text-xs font-medium text-primary-700 hover:underline">
          {asTable ? 'Show chart' : 'Show as table'}
        </button>
      </div>
      {asTable ? (
        <div className="max-h-56 overflow-y-auto">
          <table className="w-full text-xs">
            <thead><tr className="text-left text-gray-500"><th className="py-1 font-medium">Day</th><th className="py-1 text-right font-medium">Calls</th><th className="py-1 text-right font-medium">Est. cost</th></tr></thead>
            <tbody>
              {[...daily].reverse().map((d) => (
                <tr key={d.date} className="border-t border-gray-100"><td className="py-1">{shortDate(d.date)}</td><td className="py-1 text-right tabular-nums">{count(d.calls)}</td><td className="py-1 text-right tabular-nums">{money(d.cost_usd)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative">
          <div className="h-5 text-xs text-gray-700" aria-live="polite">
            {active ? <span><span className="font-semibold">{shortDate(active.date)}</span>: {count(active.calls)} call{active.calls === 1 ? '' : 's'} · {money(active.cost_usd)}</span> : <span className="text-gray-400">Hover over a bar for the day's figures</span>}
          </div>
          <div className="flex h-32 items-end gap-[2px] border-b border-gray-200" onMouseLeave={() => setHover(null)}>
            {daily.map((d, index) => (
              <div
                key={d.date}
                className="flex h-full min-w-0 flex-1 items-end"
                onMouseEnter={() => setHover(index)}
                onFocus={() => setHover(index)}
                tabIndex={0}
                aria-label={`${shortDate(d.date)}: ${d.calls} calls, ${money(d.cost_usd)}`}
              >
                <div
                  className={`w-full rounded-t-[4px] ${hover === index ? 'bg-primary-700' : 'bg-primary-500'}`}
                  style={{ height: d.calls ? `${Math.max(3, (d.calls / max) * 100)}%` : '0%' }}
                />
              </div>
            ))}
          </div>
          <div className="mt-1 flex text-[10px] text-gray-400">
            {daily.map((d, index) => (
              <span key={d.date} className="min-w-0 flex-1 overflow-visible whitespace-nowrap">{index % labelEvery === 0 ? shortDate(d.date) : ''}</span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** AI usage and estimated cost for the organisation, by add-on, person and day. */
export default function AddonUsagePanel({ organisationId }: { organisationId: number | null }) {
  const [days, setDays] = useState(30);
  const [usage, setUsage] = useState<MarketplaceUsage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setUsage(null);
    setError(null);
    marketplaceAPI.usage(organisationId, days)
      .then((res) => { if (!cancelled) setUsage(res.data); })
      .catch((e) => { if (!cancelled) setError(getApiErrorMessage(e, 'Could not load usage.')); });
    return () => { cancelled = true; };
  }, [organisationId, days]);

  const maxCost = Math.max(0.000001, ...(usage?.by_feature || []).map((f) => f.cost_usd));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-gray-600">
          AI calls made by your organisation and their estimated cost, from token counts at list prices. Calls made before this was introduced are not included.
        </p>
        <div role="group" aria-label="Period" className="flex rounded-md border border-gray-300 text-xs">
          {PERIODS.map((p) => (
            <button key={p} type="button" onClick={() => setDays(p)} aria-pressed={days === p} className={`px-2.5 py-1 ${days === p ? 'bg-primary-600 text-white' : 'text-gray-700 hover:bg-gray-50'} first:rounded-l-md last:rounded-r-md`}>
              {p} days
            </button>
          ))}
        </div>
      </div>

      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {!usage && !error && <p className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading usage…</p>}

      {usage && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label="AI calls" value={count(usage.totals.calls)} />
            <StatTile label="Tokens" value={count(usage.totals.tokens)} />
            <StatTile label="Estimated cost" value={money(usage.totals.cost_usd)} note="USD" />
            <StatTile label="Failed calls" value={count(usage.totals.errors)} note={usage.totals.calls ? `${Math.round((usage.totals.errors / usage.totals.calls) * 100)}% of calls` : undefined} />
          </div>

          {usage.totals.calls === 0 ? (
            <p className="rounded-lg border border-dashed border-gray-300 p-6 text-center text-sm text-gray-500">No AI calls in this period.</p>
          ) : (
            <>
              <DailyChart daily={usage.daily} />
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
                  <table className="w-full text-sm">
                    <caption className="px-3 pt-3 text-left text-sm font-semibold text-gray-800">By add-on</caption>
                    <thead>
                      <tr className="text-left text-xs text-gray-500">
                        <th className="px-3 py-2 font-medium">Add-on</th>
                        <th className="px-3 py-2 text-right font-medium">Calls</th>
                        <th className="px-3 py-2 text-right font-medium">Est. cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.by_feature.map((f) => (
                        <tr key={f.feature} className="border-t border-gray-100">
                          <td className="px-3 py-2">
                            <span className="text-gray-900">{f.name}</span>
                            <div className="mt-1 h-1.5 w-full max-w-[10rem] rounded-full bg-gray-100">
                              <div className="h-1.5 rounded-full bg-primary-500" style={{ width: `${(f.cost_usd / maxCost) * 100}%` }} />
                            </div>
                            {f.errors > 0 && <span className="text-[11px] text-amber-700">{f.errors} failed</span>}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-700">{count(f.calls)}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-900">{money(f.cost_usd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
                  <table className="w-full text-sm">
                    <caption className="px-3 pt-3 text-left text-sm font-semibold text-gray-800">Top users</caption>
                    <thead>
                      <tr className="text-left text-xs text-gray-500">
                        <th className="px-3 py-2 font-medium">Person</th>
                        <th className="px-3 py-2 text-right font-medium">Calls</th>
                        <th className="px-3 py-2 text-right font-medium">Est. cost</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.by_user.map((u) => (
                        <tr key={u.user_id ?? 'background'} className="border-t border-gray-100">
                          <td className="px-3 py-2 text-gray-900">{u.name}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-700">{count(u.calls)}</td>
                          <td className="px-3 py-2 text-right tabular-nums text-gray-900">{money(u.cost_usd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
