import { useEffect, useState } from "react";

const KEY = "bitget-support30-v1";

export type Support30Row = {
  name: string;
  symbol: string;
  price: number;
  support30: number;
  high30: number;
  distPct: number;
  at: boolean;
  near: boolean;
  days: number;
};

type Saved = { at: number; failed: number; rows: Support30Row[] };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const px = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 5 });

export default function BitgetSupport30Panel({
  coins,
  autoRun,
  onAutoDone,
}: {
  coins: { name: string; symbol: string }[];
  autoRun?: boolean;
  onAutoDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      const s: Saved | null = JSON.parse(localStorage.getItem(KEY) || "null");
      if (s?.rows) setSaved(s);
    } catch {
      /* ignore */
    }
  }, []);

  const run = async () => {
    if (status || !coins.length) return;
    setError("");
    const rows: Support30Row[] = [];
    let failed = 0;
    for (const [i, c] of coins.entries()) {
      setStatus(`Loading ${i + 1} of ${coins.length}`);
      try {
        const r = await fetch(`/api/bitget-support30?symbol=${c.symbol}`);
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || "Failed");
        rows.push({
          name: c.name,
          symbol: c.symbol,
          price: j.price,
          support30: j.support30,
          high30: j.high30,
          distPct: j.distPct,
          at: !!j.at,
          near: !!j.near,
          days: j.days ?? 30,
        });
      } catch {
        failed++;
      }
      await sleep(250);
    }
    setStatus("");
    if (!rows.length) return setError("Could not load any coin. Try again in a minute.");
    const next: Saved = { at: Date.now(), failed, rows };
    try {
      localStorage.removeItem(KEY);
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* quota */
    }
    setSaved(next);
  };

  useEffect(() => {
    if (!autoRun) return;
    let cancelled = false;
    (async () => {
      await run();
      if (!cancelled) onAutoDone?.();
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  const atSupport = (saved?.rows ?? []).filter((r) => r.at).sort((a, b) => a.distPct - b.distPct);
  const nearSupport = (saved?.rows ?? []).filter((r) => r.near && !r.at).sort((a, b) => a.distPct - b.distPct);

  return (
    <section className="rounded-xl border border-slate-200 bg-white text-xs text-slate-800 shadow-sm">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900">30-day support</h2>
            {saved && (
              <span className="text-[11px] text-slate-500">
                {atSupport.length} at · {nearSupport.length} near · updated {new Date(saved.at).toLocaleTimeString()}
                {saved.failed ? ` · ${saved.failed} failed` : ""}
              </span>
            )}
            {status && <span className="text-[11px] font-bold text-indigo-700">{status}</span>}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse 30-day support" : "Expand 30-day support"}
          onClick={() => setOpen(!open)}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
        >
          <span className="text-sm leading-none" aria-hidden>
            {open ? "▲" : "▼"}
          </span>
        </button>
      </div>
      {open && (
        <div className="flex flex-col gap-2 border-t border-slate-100 px-3 pb-3 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!!status}
              onClick={() => void run()}
              className="rounded-md border border-slate-400 px-3 py-1 font-bold disabled:opacity-50"
            >
              {status || (saved ? "↻ Fetch 30d support" : "Fetch 30d support")}
            </button>
          </div>
          {error && (
            <p role="alert" className="text-rose-700">
              {error}
            </p>
          )}
          {saved && (
            <>
              <p className="text-[11px] text-slate-600">
                Support = lowest low of the last ~30 completed daily candles. <b>At</b> = within 1% of that low. <b>Near</b> = within 2.5%.
                Useful for spotting bounce zones while the broader market is weak — not an automatic entry.
              </p>
              <div>
                <p className="font-bold text-emerald-800">At 30-day support ({atSupport.length})</p>
                {atSupport.length === 0 ? (
                  <p className="text-slate-500">None right now.</p>
                ) : (
                  <ul className="mt-1 list-disc pl-4">
                    {atSupport.map((r) => (
                      <li key={r.symbol}>
                        <b>{r.name}</b> · price {px(r.price)} · support {px(r.support30)} · +{r.distPct.toFixed(2)}%
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <p className="font-bold text-amber-800">Near 30-day support ({nearSupport.length})</p>
                {nearSupport.length === 0 ? (
                  <p className="text-slate-500">None right now.</p>
                ) : (
                  <ul className="mt-1 list-disc pl-4">
                    {nearSupport.map((r) => (
                      <li key={r.symbol}>
                        <b>{r.name}</b> · price {px(r.price)} · support {px(r.support30)} · +{r.distPct.toFixed(2)}%
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
