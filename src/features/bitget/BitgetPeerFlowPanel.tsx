import { useEffect, useState } from "react";
import type { SignalResult } from "./BitgetCardSignal";
import { labelOf } from "./BitgetCardSignal";
import {
  GROUP_LABEL,
  IDEA_GROUPS,
  breadthOfGroup,
  groupOf,
  newsTagsOf,
  type CoinGroup,
  type GroupBreadth,
} from "@/lib/coinGroups";

const KEY = "bitget-peerflow-v1";

export type PeerFlowSaved = {
  at: number;
  groups: GroupBreadth[];
  members: { name: string; symbol: string; group: CoinGroup; label15: string; tags: string[] }[];
};

type Props = {
  coins: { name: string; symbol: string }[];
  signals: Record<string, SignalResult>;
  autoRun?: boolean;
  onAutoDone?: () => void;
};

function scan(coins: Props["coins"], signals: Record<string, SignalResult>): PeerFlowSaved {
  const members = coins.map((c) => {
    const g = groupOf(c.name, c.symbol);
    const label15 = labelOf(signals[c.symbol]?.m15) || labelOf(signals[c.symbol]) || "";
    const tags = newsTagsOf(c.name, c.symbol);
    return { name: c.name, symbol: c.symbol, group: g, label15, tags };
  });
  const groups: GroupBreadth[] = [];
  for (const g of IDEA_GROUPS) {
    const list = members.filter((m) => m.group === g);
    if (!list.length) continue;
    groups.push(breadthOfGroup(g, list));
  }
  return { at: Date.now(), groups, members };
}

export default function BitgetPeerFlowPanel({ coins, signals, autoRun, onAutoDone }: Props) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<PeerFlowSaved | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      const s: PeerFlowSaved | null = JSON.parse(localStorage.getItem(KEY) || "null");
      if (s?.groups) setSaved(s);
    } catch {
      /* ignore */
    }
  }, []);

  const run = () => {
    setError("");
    if (!Object.keys(signals).length) {
      setError("No signals yet. Run Prices & signals first.");
      return;
    }
    const next = scan(coins, signals);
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
      run();
      await new Promise((r) => setTimeout(r, 150));
      if (!cancelled) onAutoDone?.();
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  const bullish = (saved?.groups ?? []).filter((g) => g.side === "bullish");
  const bearish = (saved?.groups ?? []).filter((g) => g.side === "bearish");
  const mixed = (saved?.groups ?? []).filter((g) => g.side === "mixed");

  return (
    <section className="rounded-xl border border-slate-200 bg-white text-xs text-slate-800 shadow-sm">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-bold text-slate-900">Peer flow</h2>
            {saved && (
              <span className="text-[11px] text-slate-500">
                {bullish.length} bull · {bearish.length} bear · {mixed.length} mixed · updated{" "}
                {new Date(saved.at).toLocaleTimeString()}
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Collapse peer flow" : "Expand peer flow"}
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
          <button type="button" onClick={() => run()} className="w-fit rounded-md border border-slate-400 px-3 py-1 font-bold">
            {saved ? "↻ Rescan peers" : "Scan peers"}
          </button>
          {error && (
            <p role="alert" className="text-rose-700">
              {error}
            </p>
          )}
          {saved && (
            <>
              <p className="text-[11px] text-slate-600">
                Official groups: <b>BTC</b> reference · <b>ALTS</b> only for general alt breadth ·{" "}
                <b>Quantum / Independent / Gold</b> monitored separately (not in ALTS breadth). News tags (AI, Quantum)
                are labels only — not auto signals.
              </p>

              <div className="rounded-md border border-emerald-200 bg-emerald-50/80 px-2 py-1.5">
                <div className="font-bold text-emerald-900">Bullish groups</div>
                {bullish.length ? (
                  <ul className="mt-0.5 list-disc pl-4 text-emerald-900">
                    {bullish.map((g) => (
                      <li key={g.group}>
                        {GROUP_LABEL[g.group]} · {g.bull} bull / {g.bear} bear / {g.mixed} flat (n={g.n})
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-emerald-800/80">None right now.</p>
                )}
              </div>

              <div className="rounded-md border border-rose-200 bg-rose-50/80 px-2 py-1.5">
                <div className="font-bold text-rose-900">Bearish groups</div>
                {bearish.length ? (
                  <ul className="mt-0.5 list-disc pl-4 text-rose-900">
                    {bearish.map((g) => (
                      <li key={g.group}>
                        {GROUP_LABEL[g.group]} · {g.bull} bull / {g.bear} bear / {g.mixed} flat (n={g.n})
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-rose-800/80">None right now.</p>
                )}
              </div>

              {mixed.length > 0 && (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5">
                  <div className="font-bold text-slate-800">Mixed groups</div>
                  <ul className="mt-0.5 list-disc pl-4 text-slate-700">
                    {mixed.map((g) => (
                      <li key={g.group}>
                        {GROUP_LABEL[g.group]} · {g.bull} bull / {g.bear} bear / {g.mixed} flat (n={g.n})
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
