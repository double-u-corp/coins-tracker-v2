import { useState } from "react";
import HomeCoinWatchDates from "@/features/home/HomeCoinWatchDates";
import HomeMacroWatch from "@/features/home/HomeMacroWatch";
import JournalSidebar from "@/features/chart/JournalSidebar";
import { useHomeLogic } from "@/features/home/useHomeLogic";
import { buildGrokNearestCatalystPrompt } from "@/features/home/HomeTable";

export default function ResearchView() {
  const {
    allCoins,
    journalEntries,
    journalLoading,
    journalError,
    authenticated,
    addJournalEntry,
    deleteJournalEntry,
    updateJournalEntry,
  } = useHomeLogic();

  const [grokCatalystCopied, setGrokCatalystCopied] = useState(false);

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-0 sm:px-0">
      <div>
        <h1 className="text-xl font-extrabold text-slate-900">Research</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Coin watch dates · Macro watch · General journal. Moved off Home to keep the dashboard lighter.
        </p>
      </div>

      <HomeCoinWatchDates journalEntries={journalEntries} allCoins={allCoins} />
      <HomeMacroWatch />

      <div className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 pb-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold text-gray-900">
              🌍 General Market Journal &amp; Notes
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Track macro updates, news, and notes not tied to a specific coin.
            </p>
          </div>
        </div>

        <div className="mb-4 rounded-lg border border-violet-200 bg-violet-50/80 px-3 py-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-violet-950">
                Grok · nearest catalysts (lead developer)
              </p>
              <p className="mt-0.5 text-[11px] leading-snug text-violet-900/80">
                Paste into <strong>this Grok chat</strong> only — not Google / other models.
              </p>
            </div>
            <button
              type="button"
              className="shrink-0 rounded-md border border-violet-300 bg-white px-3 py-1.5 text-[11px] font-bold text-violet-900 shadow-sm hover:bg-violet-100 disabled:opacity-50"
              disabled={grokCatalystCopied}
              onClick={async () => {
                const tracked = (allCoins || []).filter(
                  (c) => (c as { trackingEnabled?: boolean }).trackingEnabled !== false
                );
                const text = buildGrokNearestCatalystPrompt(
                  tracked.map((c) => ({ symbol: c.symbol, name: c.name }))
                );
                try {
                  await navigator.clipboard.writeText(text);
                  setGrokCatalystCopied(true);
                  window.setTimeout(() => setGrokCatalystCopied(false), 2500);
                } catch {
                  /* ignore */
                }
              }}
            >
              {grokCatalystCopied ? "✅ Copied" : "📋 Copy Grok catalyst prompt"}
            </button>
          </div>
        </div>

        <JournalSidebar
          entries={(journalEntries || []).filter(
            (e) =>
              !e.symbol &&
              !/^LONG-SCAN\b/i.test((e.title || "").trim()) &&
              !(e.title || "").trim().startsWith("[LONG-SCAN]")
          )}
          loading={journalLoading}
          error={journalError}
          defaultSymbol=""
          authenticated={authenticated}
          onAdd={addJournalEntry}
          onDelete={deleteJournalEntry}
          onUpdate={updateJournalEntry}
        />
      </div>
    </div>
  );
}
