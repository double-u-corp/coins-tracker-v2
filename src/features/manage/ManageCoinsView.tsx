import { useState, useMemo } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import AlertBanner from "@/components/AlertBanner";
import { formatPhp } from "@/lib/format";
import {
  getCoinTier,
  getCoinTierMeta,
  getTierMeta,
  compareByTier,
  isHiddenFromManage,
  type CoinTier,
} from "@/lib/coinPriorityTiers";
import {
  CATEGORY_BADGE,
  CATEGORY_ORDER,
  getCoinCategory,
  getCoinInfo,
  type CoinCategory,
  type CoinInfo,
} from "@/lib/coinDescriptions";
import type { CoinSummary } from "@/validators/recordSchema";
import { useManageCoinsLogic } from "./useManageCoinsLogic";

type MonitoredCoin = CoinSummary & {
  trackingEnabled?: boolean | null;
};

function formatRawPrice(value: number): string {
  return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 8 });
}

// Solid fill for the selected tier chip (full class strings so Tailwind sees them)
const TIER_CHIP: Record<CoinTier, { label: string; active: string }> = {
  S: { label: "S · Core", active: "border-amber-500 bg-amber-500 text-white" },
  A: { label: "A · Priority", active: "border-emerald-600 bg-emerald-600 text-white" },
  B: { label: "B · Conditional", active: "border-sky-600 bg-sky-600 text-white" },
  C: { label: "C · Low", active: "border-slate-600 bg-slate-600 text-white" },
};

// --- FILTER CHIP (tier + category bars) ---
function FilterChip({
  label,
  count,
  active,
  onClick,
  activeClass = "border-brand-600 bg-brand-600 text-white",
  idleClass = "border-gray-300 bg-white text-gray-700 hover:bg-gray-50",
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
  activeClass?: string;
  idleClass?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
        active ? activeClass : idleClass
      }`}
    >
      {label} <span className="opacity-60">{count}</span>
    </button>
  );
}

// --- COIN DESCRIPTION (always visible) ---
function CoinDescription({ info }: { info: CoinInfo }) {
  return (
    <div className="mb-3 flex flex-col gap-3 rounded-lg border border-slate-200 bg-white px-3 py-3">
      <p className="text-xs leading-relaxed text-slate-700">{info.what}</p>

      <div className="rounded-md border-l-2 border-amber-300 bg-amber-50/60 px-2.5 py-1.5">
        <p className="text-[11px] leading-snug text-amber-950">
          <span className="font-semibold">Main long-term risk: </span>
          {info.risk}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-semibold text-slate-600">Related projects</span>
        {info.related.length === 0 ? (
          <p className="text-[11px] text-slate-500">
            Standalone, no direct tie to other coins on your list.
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {info.related.map((r) => (
              <li key={r.base} className="flex items-start gap-2 text-[11px] leading-snug">
                <span className="mt-px shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                  {r.base}
                </span>
                <span className="text-slate-600">{r.why}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// --- COIN CARD ---
function MonitoredCoinCard({
  coin,
  showActions,
  busy,
  deleting,
  onDelete,
}: {
  coin: MonitoredCoin;
  /** Spot + Delete buttons (hidden in the Spot modal) */
  showActions: boolean;
  /** Any coin is being added/removed right now */
  busy: boolean;
  /** This coin is being deleted right now */
  deleting: boolean;
  onDelete: (symbol: string) => void | Promise<void>;
}) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const trackingOn = coin.trackingEnabled !== false;
  const tierMeta = getCoinTierMeta(coin.symbol);
  const info = getCoinInfo(coin.symbol);

  return (
    <div className="flex flex-col rounded-xl border border-gray-200 bg-white p-5 shadow-sm hover:shadow-md transition-shadow">
      {/* Header */}
      <div className="flex flex-col gap-1.5 border-b border-gray-100 pb-4 mb-3">
        {/* Name, symbol, tier, category */}
        <div className="flex flex-wrap items-baseline gap-2">
          <h3 className="text-base font-bold text-gray-900">{coin.name}</h3>
          <span className="text-xs font-semibold text-gray-500 font-mono tracking-tight bg-gray-100 px-1.5 py-0.5 rounded">
            {coin.symbol}
          </span>
          <span
            title={tierMeta.short}
            className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${tierMeta.badgeClass}`}
          >
            {tierMeta.label}
          </span>
          {info && (
            <span
              className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${CATEGORY_BADGE[info.category]}`}
            >
              {info.category}
            </span>
          )}
          {!trackingOn && (
            <span className="text-[10px] font-bold uppercase text-amber-800 bg-amber-100 px-1.5 py-0.5 rounded border border-amber-200">
              Tracking paused
            </span>
          )}
        </div>

        {/* One-line description + tier meaning */}
        {info && (
          <p className="text-xs font-medium text-slate-700 max-w-md leading-snug">{info.tagline}</p>
        )}
        <p className="text-[10px] text-slate-500 max-w-md leading-snug">{tierMeta.short}</p>

        {/* Current price */}
        <div className="flex items-baseline gap-2">
          <span className="text-[11px] text-gray-500 uppercase tracking-wide font-medium">
            Current Price
          </span>
          <span className="text-base font-extrabold text-gray-900">
            {formatPhp(coin.currentPrice)}
          </span>
        </div>
      </div>

      {/* What it does, main risk, related projects */}
      {info ? (
        <CoinDescription info={info} />
      ) : (
        <p className="text-[11px] text-slate-500">No description written for this coin yet.</p>
      )}

      {/* Actions: bottom-right corner (Delete asks to confirm first) */}
      {showActions && (
        <div className="mt-auto pt-3">
          {confirmingDelete ? (
            <div
              role="alertdialog"
              aria-label={`Confirm delete ${coin.symbol}`}
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5"
            >
              <p className="text-[11px] leading-snug text-red-900">
                <span className="font-semibold">Delete {coin.symbol} permanently?</span> This removes
                its price history and transactions and can&apos;t be undone.
              </p>
              <div className="mt-2 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setConfirmingDelete(false)}
                  className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={async () => {
                    await onDelete(coin.symbol);
                    setConfirmingDelete(false);
                  }}
                  className="rounded-md border border-red-600 bg-red-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {deleting ? "Deleting…" : "Yes, delete forever"}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmingDelete(true)}
                aria-label={`Delete ${coin.symbol}`}
                className="inline-flex items-center justify-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold whitespace-nowrap text-red-700 shadow-sm hover:bg-red-50 disabled:opacity-50 transition-colors"
              >
                <span aria-hidden>🗑</span>
                <span>Delete</span>
              </button>
              <Link
                href={`/chart?symbol=${encodeURIComponent(coin.symbol.toUpperCase())}`}
                aria-label={`Open ${coin.symbol} on Spot`}
                className="inline-flex items-center justify-center gap-1 rounded-md border border-blue-200 bg-blue-50 text-blue-800 px-2.5 py-1.5 text-[11px] font-semibold whitespace-nowrap shadow-sm hover:bg-blue-100 transition-colors"
              >
                <span aria-hidden>📈</span>
                <span>Spot</span>
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type ManageCoinsViewProps = {
  /** Spot modal: only this coin’s target card */
  modalMode?: boolean;
  focusSymbol?: string | null;
};

export default function ManageCoinsView({
  modalMode = false,
  focusSymbol = null,
}: ManageCoinsViewProps = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const activeCoinFilter: string | null = (() => {
    const fromProp = focusSymbol?.trim();
    if (fromProp) return fromProp;
    return (
      searchParams?.get("symbol") ||
      searchParams?.get("coin") ||
      searchParams?.get("id") ||
      null
    );
  })();

  const {
    monitored,
    monitoredLoading,
    query,
    setQuery,
    searchResults,
    searchLoading,
    searchError,
    actionError,
    pendingSymbol,
    addCoin,
    setStartingPrice,
    removeCoin,
  } = useManageCoinsLogic();

  // Mode state for adding coins: "manual" | "browse" | null
  const [activeAddMode, setActiveAddMode] = useState<"manual" | "browse" | null>(null);

  // Tier (S/A/B/C) and category filters for the monitored list
  const [tierFilter, setTierFilter] = useState<CoinTier | "All">("All");
  const [categoryFilter, setCategoryFilter] = useState<CoinCategory | "All">("All");

  // Manual add state
  const [nameOverrides, setNameOverrides] = useState<Record<string, string>>({});
  const [manualSymbol, setManualSymbol] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualPrice, setManualPrice] = useState("");
  const [manualFormError, setManualFormError] = useState<string | null>(null);

  // Hide closed names (TX, TRUMP, SPX) and direction anchors (BTC, ETH, XAUT) by default.
  // This only hides them here: polling and history are untouched. An explicit
  // ?symbol= / focusSymbol still shows the coin so deep links keep working.
  const visibleMonitored = useMemo(
    () =>
      activeCoinFilter ? monitored : monitored.filter((c) => !isHiddenFromManage(c.symbol)),
    [monitored, activeCoinFilter]
  );

  // Which tiers / categories exist at all (so chips don't jump around while filtering)
  const presentTiers = useMemo(
    () =>
      (["S", "A", "B", "C"] as const).filter((t) =>
        visibleMonitored.some((c) => getCoinTier(c.symbol) === t)
      ),
    [visibleMonitored]
  );
  const presentCategories = useMemo(
    () =>
      CATEGORY_ORDER.filter((cat) => visibleMonitored.some((c) => getCoinCategory(c.symbol) === cat)),
    [visibleMonitored]
  );

  const matchesTier = (symbol: string) => tierFilter === "All" || getCoinTier(symbol) === tierFilter;
  const matchesCategory = (symbol: string) =>
    categoryFilter === "All" || getCoinCategory(symbol) === categoryFilter;

  // Each bar's counts respect the OTHER bar's selection, so a chip's number is what you'd get by clicking it
  const tierCount = (t: CoinTier | "All") =>
    visibleMonitored.filter(
      (c) => matchesCategory(c.symbol) && (t === "All" || getCoinTier(c.symbol) === t)
    ).length;
  const categoryCount = (cat: CoinCategory | "All") =>
    visibleMonitored.filter(
      (c) => matchesTier(c.symbol) && (cat === "All" || getCoinCategory(c.symbol) === cat)
    ).length;

  // Filter list based on URL coin parameter + tier + category; S → A → B → C order
  const filteredMonitored = useMemo(() => {
    let list: MonitoredCoin[];
    if (activeCoinFilter) {
      list = visibleMonitored.filter(
        (c) =>
          c.symbol.toLowerCase() === activeCoinFilter.toLowerCase() ||
          c.name.toLowerCase() === activeCoinFilter.toLowerCase()
      );
    } else {
      list = visibleMonitored.filter(
        (c) =>
          (tierFilter === "All" || getCoinTier(c.symbol) === tierFilter) &&
          (categoryFilter === "All" || getCoinCategory(c.symbol) === categoryFilter)
      );
    }
    return list.sort((a, b) => compareByTier(a.symbol, b.symbol, a.name, b.name));
  }, [visibleMonitored, activeCoinFilter, tierFilter, categoryFilter]);

  const filtersActive = tierFilter !== "All" || categoryFilter !== "All";

  function clearListFilters() {
    setTierFilter("All");
    setCategoryFilter("All");
  }

  async function submitManualAdd() {
    setManualFormError(null);
    const symbol = manualSymbol.trim().toUpperCase();
    const name = manualName.trim();
    if (!symbol) {
      setManualFormError("Enter a symbol");
      return;
    }
    if (!name) {
      setManualFormError("Enter a display name");
      return;
    }

    let startingPrice: number | null = null;
    if (manualPrice.trim() !== "") {
      const parsed = Number(manualPrice);
      if (Number.isNaN(parsed) || parsed <= 0) {
        setManualFormError("Starting price must be a number greater than 0 (or leave it blank)");
        return;
      }
      startingPrice = parsed;
    }

    await addCoin(symbol, name);
    if (startingPrice !== null) {
      await setStartingPrice(symbol, startingPrice);
    }
    setManualSymbol("");
    setManualName("");
    setManualPrice("");
    setActiveAddMode(null);
  }

  function clearCoinFilter() {
    router.push(window.location.pathname);
  }

  const showCategoryBar =
    !modalMode && !activeCoinFilter && !monitoredLoading && visibleMonitored.length > 1;

  return (
    <div className="flex flex-col gap-8">
      {actionError && <AlertBanner variant="error" message={actionError} />}

      {/* Navigation — same button size/style as Spot & Calendar */}
      {!modalMode && (
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 mb-2">
          <Link
            href="/"
            className="inline-flex items-center justify-center gap-1 rounded-md border border-slate-200 bg-white text-slate-700 px-2.5 py-1.5 text-[11px] sm:text-xs font-semibold whitespace-nowrap shadow-sm hover:bg-slate-50 transition-colors"
          >
            <span aria-hidden>←</span>
            <span>Home</span>
          </Link>
          <Link
            href={
              activeCoinFilter
                ? `/chart?symbol=${encodeURIComponent(activeCoinFilter.toUpperCase())}`
                : "/chart"
            }
            className="inline-flex items-center justify-center gap-1 rounded-md border border-blue-200 bg-blue-50 text-blue-800 px-2.5 py-1.5 text-[11px] sm:text-xs font-semibold whitespace-nowrap shadow-sm hover:bg-blue-100 transition-colors"
          >
            <span aria-hidden>📈</span>
            <span>Spot</span>
          </Link>
          <Link
            href={
              activeCoinFilter
                ? `/calendar?symbol=${encodeURIComponent(activeCoinFilter.toUpperCase())}`
                : "/calendar"
            }
            className="inline-flex items-center justify-center gap-1 rounded-md border border-purple-200 bg-purple-50 text-purple-800 px-2.5 py-1.5 text-[11px] sm:text-xs font-semibold whitespace-nowrap shadow-sm hover:bg-purple-100 transition-colors"
          >
            <span aria-hidden>📅</span>
            <span>Calendar</span>
          </Link>
        </div>
      )}

      {/* Currently Monitored Cards Section */}
      <section>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold text-gray-900">
            {modalMode ? "Coin info" : "Currently Monitored"}
          </h2>
          {activeCoinFilter && !modalMode && (
            <div className="flex items-center gap-2">
              <span className="text-xs bg-brand-50 text-brand-700 px-2.5 py-1 rounded-md font-medium border border-brand-200">
                Filtered: <strong>{activeCoinFilter.toUpperCase()}</strong>
              </span>
              <button
                type="button"
                onClick={clearCoinFilter}
                className="text-xs text-gray-500 hover:text-gray-800 underline"
              >
                Show All Coins
              </button>
            </div>
          )}
        </div>

        {/* Tier + category filters */}
        {showCategoryBar && (
          <div className="mb-4 flex flex-col gap-2">
            <div role="group" aria-label="Filter coins by tier" className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] font-semibold text-slate-500">Tier</span>
              <FilterChip
                label="All"
                count={tierCount("All")}
                active={tierFilter === "All"}
                onClick={() => setTierFilter("All")}
              />
              {presentTiers.map((t) => {
                const meta = getTierMeta(t);
                return (
                  <FilterChip
                    key={t}
                    label={TIER_CHIP[t].label}
                    count={tierCount(t)}
                    active={tierFilter === t}
                    onClick={() => setTierFilter(tierFilter === t ? "All" : t)}
                    idleClass={`${meta.badgeClass} hover:brightness-95`}
                    activeClass={TIER_CHIP[t].active}
                  />
                );
              })}
            </div>
            <div role="group" aria-label="Filter coins by category" className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] font-semibold text-slate-500">Category</span>
              <FilterChip
                label="All"
                count={categoryCount("All")}
                active={categoryFilter === "All"}
                onClick={() => setCategoryFilter("All")}
              />
              {presentCategories.map((cat) => (
                <FilterChip
                  key={cat}
                  label={cat}
                  count={categoryCount(cat)}
                  active={categoryFilter === cat}
                  onClick={() => setCategoryFilter(categoryFilter === cat ? "All" : cat)}
                />
              ))}
              {filtersActive && (
                <button
                  type="button"
                  onClick={clearListFilters}
                  className="ml-1 text-[11px] text-gray-500 underline hover:text-gray-800"
                >
                  Clear filters
                </button>
              )}
            </div>
          </div>
        )}

        {monitoredLoading ? (
          <p className="text-sm text-gray-500">Loading…</p>
        ) : filteredMonitored.length === 0 ? (
          <p className="text-sm text-gray-500">
            {activeCoinFilter
              ? `No monitored coin matching "${activeCoinFilter}".`
              : filtersActive
                ? "No coins match these filters."
                : "No coins yet — select an option below to add one."}
          </p>
        ) : (
          <div
            className={`grid gap-4 ${
              modalMode ? "grid-cols-1 max-w-lg mx-auto" : "grid-cols-1 md:grid-cols-2 lg:grid-cols-3"
            }`}
          >
            {filteredMonitored.map((coin) => (
              <MonitoredCoinCard
                key={coin.symbol}
                coin={coin}
                showActions={!modalMode}
                busy={pendingSymbol !== null}
                deleting={pendingSymbol === coin.symbol}
                onDelete={removeCoin}
              />
            ))}
          </div>
        )}

        {!modalMode && !monitoredLoading && filteredMonitored.length > 0 && (
          <p className="mt-4 text-[11px] leading-snug text-gray-500">
            Descriptions are reference notes from general knowledge, not live data. Related projects
            show shared origin, host chain or sector risk, not measured price correlation.
          </p>
        )}
      </section>

      {/* Action Choice Buttons + add panels (full page only) */}
      {!modalMode && (
        <>
          <section className="border-t border-gray-200 pt-6">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">Add Coins</p>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => setActiveAddMode(activeAddMode === "manual" ? null : "manual")}
                className={`px-4 py-2.5 rounded-lg text-xs font-bold transition border ${
                  activeAddMode === "manual"
                    ? "bg-brand-600 border-brand-600 text-white shadow-sm"
                    : "bg-white border-gray-300 text-gray-700 hover:bg-gray-50 shadow-sm"
                }`}
              >
                ➕ Add a coin manually
              </button>
              <button
                type="button"
                onClick={() => setActiveAddMode(activeAddMode === "browse" ? null : "browse")}
                className={`px-4 py-2.5 rounded-lg text-xs font-bold transition border ${
                  activeAddMode === "browse"
                    ? "bg-brand-600 border-brand-600 text-white shadow-sm"
                    : "bg-white border-gray-300 text-gray-700 hover:bg-gray-50 shadow-sm"
                }`}
              >
                🔍 Browse Coins.ph symbols
              </button>
            </div>
          </section>

          {/* Manual Add Panel */}
          {activeAddMode === "manual" && (
            <section className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <h2 className="text-base font-bold text-gray-900">Add a coin manually</h2>
                <button
                  type="button"
                  onClick={() => setActiveAddMode(null)}
                  className="rounded-md border border-gray-200 px-3 py-1 text-xs font-semibold text-gray-600 hover:bg-gray-100"
                >
                  Cancel
                </button>
              </div>
              <p className="text-xs text-gray-500">
                Type its exact Coins.ph ticker symbol (e.g. <span className="font-mono">TXPHP</span>).
              </p>

              <div className="flex flex-wrap items-end gap-3 pt-2">
                <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">
                  <span>Symbol</span>
                  <input
                    type="text"
                    value={manualSymbol}
                    onChange={(e) => setManualSymbol(e.target.value)}
                    placeholder="e.g. TXPHP"
                    className="w-32 rounded-md border border-gray-300 px-2 py-1.5 text-sm shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">
                  <span>Display name</span>
                  <input
                    type="text"
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="e.g. TX"
                    className="w-32 rounded-md border border-gray-300 px-2 py-1.5 text-sm shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">
                  <span>Starting price (optional)</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    value={manualPrice}
                    onChange={(e) => setManualPrice(e.target.value)}
                    placeholder="PHP, e.g. 5.20"
                    className="w-32 rounded-md border border-gray-300 px-2 py-1.5 text-sm shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                  />
                </label>
                <button
                  type="button"
                  onClick={submitManualAdd}
                  disabled={pendingSymbol !== null}
                  className="rounded-md bg-brand-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50 shadow-sm"
                >
                  {pendingSymbol !== null ? "Adding…" : "Add Coin"}
                </button>
              </div>
              {manualFormError && <p className="text-xs font-medium text-red-700">{manualFormError}</p>}
            </section>
          )}

          {/* Browse Symbols Panel */}
          {activeAddMode === "browse" && (
            <section className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <h2 className="text-base font-bold text-gray-900">Browse Coins.ph symbols</h2>
                <button
                  type="button"
                  onClick={() => setActiveAddMode(null)}
                  className="rounded-md border border-gray-200 px-3 py-1 text-xs font-semibold text-gray-600 hover:bg-gray-100"
                >
                  Cancel
                </button>
              </div>

              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search e.g. BTC, ETH, PHP…"
                aria-label="Search Coins.ph symbols"
                className="w-full max-w-md rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              />

              {searchError && <AlertBanner variant="error" message={`Search failed: ${searchError}`} />}
              {searchLoading && <p className="text-sm text-gray-500">Searching…</p>}

              {!searchLoading && searchResults.length === 0 && (
                <p className="text-sm text-gray-500">
                  {query ? "No matching symbols found." : "Type to search the full list of Coins.ph ticker symbols."}
                </p>
              )}

              <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-gray-50 shadow-sm max-h-96 overflow-y-auto">
                {searchResults.map((result, idx) => (
                  <li
                    key={`${result.symbol}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-white"
                  >
                    <div>
                      <div className="text-sm font-medium text-gray-900">{result.symbol}</div>
                      <div className="text-xs text-gray-500">Price: {formatRawPrice(result.price)}</div>
                    </div>

                    {result.alreadyMonitored ? (
                      <span className="rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-700">
                        Monitored
                      </span>
                    ) : (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={nameOverrides[result.symbol] ?? result.suggestedName}
                          onChange={(e) =>
                            setNameOverrides((prev) => ({ ...prev, [result.symbol]: e.target.value }))
                          }
                          className="w-28 rounded-md border border-gray-300 px-2 py-1.5 text-xs shadow-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                          aria-label={`Display name for ${result.symbol}`}
                        />
                        <button
                          type="button"
                          onClick={() => addCoin(result.symbol, nameOverrides[result.symbol] ?? result.suggestedName)}
                          disabled={pendingSymbol === result.symbol}
                          className="rounded-md bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                        >
                          {pendingSymbol === result.symbol ? "Adding…" : "Add"}
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
