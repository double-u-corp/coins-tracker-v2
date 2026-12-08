import Link from "next/link";
import { formatPhp } from "@/lib/format";
import {
  VENUES,
  VENUE_LABELS,
  VENUE_COLORS,
  normalizeVenue,
  type VenueId,
} from "@/lib/venues";
import type { CoinAnalytics } from "@/features/trade/useTradeLogic";

export type VenueScore = {
  venue: VenueId;
  realizedPnl: number;
  totalBoughtPhp: number;
  /** Realized ÷ lifetime buy capital on this venue */
  realizedPct: number | null;
  unrealizedPnl: number;
  hasUnrealized: boolean;
  openBags: number;
  hasActivity: boolean;
};

/** Lifetime realized / open P&L rolled up per venue (Coins.ph · Maya · GCash · GoTyme). */
export function buildVenueScores(rows: CoinAnalytics[]): VenueScore[] {
  return VENUES.map((venue) => {
    const subset = rows.filter((r) => normalizeVenue(r.venue) === venue);
    let realizedPnl = 0;
    let totalBoughtPhp = 0;
    let unrealizedPnl = 0;
    let hasUnrealized = false;
    let openBags = 0;
    for (const r of subset) {
      realizedPnl += Number(r.realizedPnl) || 0;
      totalBoughtPhp += Number(r.totalBoughtPhp) || 0;
      if (r.unrealizedPnl != null && Number.isFinite(r.unrealizedPnl)) {
        unrealizedPnl += r.unrealizedPnl;
        hasUnrealized = true;
      }
      if ((r.holdings ?? 0) > 1e-8) openBags += 1;
    }
    const hasActivity =
      subset.length > 0 &&
      (Math.abs(realizedPnl) > 0.005 ||
        totalBoughtPhp > 0.005 ||
        openBags > 0 ||
        hasUnrealized);
    const realizedPct =
      totalBoughtPhp > 0.5 ? (realizedPnl / totalBoughtPhp) * 100 : null;
    return {
      venue,
      realizedPnl,
      totalBoughtPhp,
      realizedPct,
      unrealizedPnl,
      hasUnrealized,
      openBags,
      hasActivity,
    };
  });
}

function toneClass(pnl: number, muted: boolean): string {
  if (muted) return "text-slate-500";
  if (pnl > 0.5) return "text-emerald-700";
  if (pnl < -0.5) return "text-rose-700";
  return "text-slate-700";
}

/**
 * Four venue cards — lifetime realized % since first logged trade on that platform.
 * Not session-based; uses the same cycle ledger as Trade / Buy·Sell.
 */
export default function HomeVenueScorecard({ scores }: { scores: VenueScore[] }) {
  const anyActivity = scores.some((s) => s.hasActivity);

  return (
    <section className="mb-6 rounded-xl border border-slate-200 bg-white p-3 sm:p-4 shadow-sm">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-extrabold text-slate-900">Venue scorecard</h2>
          <p className="mt-0.5 text-[11px] leading-snug text-slate-500 max-w-xl">
            Per platform: <span className="font-semibold">realized</span> = locked from sells;{" "}
            <span className="font-semibold">open</span> = still in bags (mark vs avg). Optional % is
            vs lifetime buy volume — not your deposit. Not a trade signal.
          </p>
        </div>
        <Link
          href="/trade"
          className="shrink-0 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-800 hover:bg-slate-100"
        >
          Buy / Sell →
        </Link>
      </div>

      {!anyActivity ? (
        <p className="text-[11px] text-slate-500 py-2">
          No buy/sell history yet on any venue. Log trades on Buy / Sell to populate this.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {scores.map((s) => {
            const color = VENUE_COLORS[s.venue];
            const muted = !s.hasActivity;
            const pct = s.realizedPct;
            return (
              <div
                key={s.venue}
                className={`relative overflow-hidden rounded-xl border bg-white p-3 shadow-sm ${
                  muted ? "border-slate-100 opacity-70" : "border-slate-200"
                }`}
              >
                <div
                  className="absolute inset-y-0 left-0 w-1"
                  style={{ backgroundColor: color }}
                  aria-hidden
                />
                <div className="pl-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-extrabold text-slate-900">
                      {VENUE_LABELS[s.venue]}
                    </span>
                    {s.openBags > 0 && (
                      <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-600">
                        {s.openBags} open
                      </span>
                    )}
                  </div>

                  {muted ? (
                    <p className="mt-2 text-[11px] text-slate-400">No trades yet</p>
                  ) : (
                    <>
                      <div
                        className={`mt-1.5 text-lg font-black tabular-nums leading-none ${toneClass(
                          s.realizedPnl,
                          false
                        )}`}
                      >
                        {s.realizedPnl >= 0 ? "+" : ""}
                        {formatPhp(s.realizedPnl)}
                      </div>
                      <div className="mt-0.5 text-[10px] font-semibold text-slate-500">
                        realized
                        {pct != null && (
                          <span className="ml-1 tabular-nums text-slate-400">
                            ({pct >= 0 ? "+" : ""}
                            {pct.toFixed(1)}% vs buys)
                          </span>
                        )}
                      </div>
                      {s.hasUnrealized ? (
                        <div
                          className={`mt-1.5 text-xs font-bold tabular-nums ${toneClass(
                            s.unrealizedPnl,
                            false
                          )}`}
                        >
                          {s.unrealizedPnl >= 0 ? "+" : ""}
                          {formatPhp(s.unrealizedPnl)}{" "}
                          <span className="font-semibold text-slate-500">open</span>
                        </div>
                      ) : (
                        <div className="mt-1.5 text-[10px] text-slate-400">No open bags</div>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
