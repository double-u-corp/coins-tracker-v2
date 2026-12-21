/**
 * Shared neutral coin event-research prompt (Home on-hold, Spot, LONG-scan).
 * No buy/add/sell ranking — strict Watch date lines for Coin watch dates scraper.
 */

export type CoinNewsCoin = { symbol: string; name?: string | null };

export type CoinNewsMode = "holding" | "not_holding" | "board";

function baseName(c: CoinNewsCoin): string {
  return (c.name || c.symbol.replace(/PHP$/i, "") || c.symbol).trim();
}

/** Exact labels the Coin watch dates parser accepts (leadership/legal → event). */
const WATCH_LABELS =
  "unlock | delisting | event | integration | listing | hardfork (use **event** for leadership, legal, lawsuit, CEO/founder, governance fights, insolvency)";

/**
 * @param mode holding → present + next 30d only
 *             not_holding / board → past 30d + present + next 30d
 */
export function buildCoinNewsResearchPrompt(args: {
  coins: CoinNewsCoin[];
  mode: CoinNewsMode;
  /** Shown in journal block, e.g. "Home · On hold", "Spot · Agent", "LONG-scan" */
  promptLabel: string;
  /** Optional one-line context (price etc.) — no S/R ladder advice */
  extraContext?: string[];
}): string {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const lines: string[] = [];
  const holding = args.mode === "holding";
  const bases = args.coins
    .map((c) => baseName(c))
    .filter(Boolean)
    .join(", ");

  lines.push(`You are a neutral crypto research assistant (Philippines PHP spot context).`);
  lines.push(`Analysis date (Manila): **${today}**.`);
  lines.push(``);
  lines.push(`## Task`);
  if (holding) {
    lines.push(
      `Research **current / ongoing** catalysts and **next ~30 calendar days only** for the coin(s) below.`
    );
    lines.push(
      `The trader **already holds** — do **not** ask whether to buy more, add, average down, sell, or size in.`
    );
  } else {
    lines.push(
      `Research **verified** catalysts for the coin(s) below across **past ~30 days**, **present / ~72h**, and **next ~30 calendar days**.`
    );
    lines.push(
      `Do **not** recommend buy, sell, hold, add, average down, rank for ₱10k, or size in.`
    );
  }
  lines.push(
    `Do **not** invent position size, cost basis, P&L, or holdings. Treat this as **activity / event research only**.`
  );
  lines.push(
    `Search **beyond** protocol roadmaps and token-unlock calendars. Include company / foundation / issuer news that can move token confidence.`
  );
  lines.push(``);
  lines.push(`## Coins (search by project name / base ticker — not the PHP pair spelling)`);
  for (const c of args.coins) {
    const sym = String(c.symbol || "").toUpperCase();
    if (!sym) continue;
    lines.push(`- **${baseName(c)}** (local pair ${sym})`);
  }
  if (args.extraContext?.length) {
    lines.push(``);
    lines.push(`## App snapshot (context only — not entry advice)`);
    for (const x of args.extraContext) lines.push(`- ${x}`);
  }
  lines.push(``);
  lines.push(`## Research windows`);
  if (holding) {
    lines.push(`1. **Present / last ~72h** — verified news (protocol **and** corporate/legal/leadership).`);
    lines.push(
      `2. **Next ~30 days** — dated unlocks, upgrades, governance votes, listings/delistings, court dates, leadership transitions, conferences (confirmed dates only).`
    );
    lines.push(
      `3. **Do not** dig historical pumps or past-30d narratives unless needed to name a **forward** dated item.`
    );
  } else {
    lines.push(
      `1. **Past ~30 days** — verified news that may explain the path into today (include corporate/legal/leadership).`
    );
    lines.push(`2. **Present / last ~72h** — verified news, listings, exploits, outages, official posts.`);
    lines.push(
      `3. **Next ~30 days** — dated unlocks, upgrades, governance votes, listings/delistings, court/hearing dates, conferences (confirmed dates only).`
    );
  }
  lines.push(
    `4. **Security (last ~90d)** — exploit / hack / bridge / chain halt if still relevant; else **searched, none found**.`
  );
  lines.push(``);
  lines.push(`## Mandatory research categories (EVERY coin — expanded search)`);
  lines.push(
    `Do **not** stop at protocol announcements and token calendars. For **each** coin, search verified developments in:`
  );
  lines.push(
    `1. **Leadership & governance** — founder death, CEO/CFO/board changes, succession disputes, resignations, appointments, corporate-control battles (e.g. ONDO / Ondo Finance executive or VP news).`
  );
  lines.push(
    `2. **Legal & regulatory** — lawsuits, court rulings, investigations, SEC/CFTC (or local regulator) actions, sanctions, trading restrictions.`
  );
  lines.push(
    `3. **Corporate & reputational risk** — insolvency, inheritance/ownership disputes, financial distress, major stakeholder conflicts, controversial executive actions.`
  );
  lines.push(
    `4. **Institutional** — partnerships, acquisitions, major customers, ETF filings/approvals, institutional product launches.`
  );
  lines.push(
    `5. **Token-specific** — treasury moves, insider allocations, unlocks, supply changes, migrations, material tokenomics changes.`
  );
  lines.push(
    `6. **Protocol / product** — upgrades, mainnet, governance votes, listings/delistings, outages (still required).`
  );
  lines.push(``);
  lines.push(`## Mandatory breaking-news cross-check (per coin)`);
  lines.push(
    `Search **project name AND ticker** with terms: controversy, lawsuit, court, founder, CEO, VP, executive, governance, investigation, exploit, insolvency, resignation, appointment, board.`
  );
  lines.push(
    `Check credible crypto outlets **and** official project/company statements. **Do not exclude** a story because it concerns the **company/foundation** rather than the chain protocol.`
  );
  lines.push(
    `Distinguish allegations vs court findings vs interim orders vs final judgments. Material **negative** news has the **same** priority as positive catalysts.`
  );
  lines.push(
    `If nothing material after this expanded search → state **"None verified after expanded search."** (not silent omission).`
  );
  lines.push(
    `A project-level corporate or legal development that could affect token confidence **MUST** appear in bullets and, if dated, as a **Watch date** line — even when it is not a protocol event.`
  );
  lines.push(``);
  lines.push(`## Rules`);
  lines.push(`- Neutral. No buy / add / sell / rank / price-target verdict.`);
  lines.push(`- Verified sources only; no training-memory headlines; no invented dates.`);
  lines.push(`- Per category with nothing found after search → **none verified** or **None verified after expanded search.**`);
  lines.push(`- Prefer project name / base ticker in searches (e.g. Ondo / ONDO not ONDOPHP; XLM not XLMPHP).`);
  lines.push(``);
  lines.push(`## Output (strict — machine-parsed)`);
  if (holding) {
    lines.push(
      `1. Short bullets only: Coin | Now / 72h | Next 30d | Security | Corporate/legal/leadership (no tables required).`
    );
  } else {
    lines.push(
      `1. Short bullets only: Coin | Past 30d | Now / 72h | Next 30d | Security | Corporate/legal/leadership (no tables required).`
    );
  }
  lines.push(``);
  lines.push(`2. **Watch date lines — CRITICAL (Coin watch dates scraper).**`);
  lines.push(`   Every dated catalyst MUST be its own bullet in **exactly** this shape (copy the pattern):`);
  lines.push(``);
  lines.push(`   - **Watch date:** YYYY-MM-DD · <label> · <BASE> <short detail>`);
  lines.push(``);
  lines.push(`   **Hard rules:**`);
  lines.push(`   - Starts with: \`- **Watch date:**\` (markdown bullet + bold label + colon).`);
  lines.push(`   - Date = \`YYYY-MM-DD\` only (no time, no weekday).`);
  lines.push(`   - Separators = middle dot \`·\` (not commas, not pipes, not "on", not parentheses for the structure).`);
  lines.push(`   - \`<label>\` = **one** of: ${WATCH_LABELS}`);
  lines.push(
    `   - Leadership / lawsuit / CEO / founder / insolvency / regulatory → label **event** (put the role in the detail).`
  );
  lines.push(
    `   - \`<BASE>\` = project ticker **without** PHP (e.g. ONDO, BCH, ADA, XLM) as the **first word** of the detail.`
  );
  lines.push(`   - One catalyst per line. Repeat the full \`- **Watch date:** …\` line for each date.`);
  lines.push(`   - Do **not** put Watch dates only inside a table or a paragraph.`);
  lines.push(`   - Do **not** write "Watch date" without the bold + colon pattern above.`);
  lines.push(`   - If a coin has **no** dated item → omit Watch date lines for that coin (do not invent).`);
  lines.push(``);
  lines.push(`   **Valid examples:**`);
  lines.push(`   - **Watch date:** 2026-11-15 · event · BCH Faster Blocks lock-in target`);
  lines.push(`   - **Watch date:** 2026-11-24 · hardfork · XLM Bell Protocol 30 mainnet upgrade vote`);
  lines.push(`   - **Watch date:** 2026-11-29 · unlock · ASTER 2.25M ecosystem/community unlock`);
  lines.push(
    `   - **Watch date:** 2026-12-10 · event · ONDO VP / executive leadership change (use real verified date + role)`
  );
  lines.push(`   - **Watch date:** 2026-12-07 · event · ADA Intersect Annual Members Meeting`);
  lines.push(``);
  lines.push(`   **Invalid (will not save):**`);
  lines.push(`   - Watch date 2026-11-15: BCH event…`);
  lines.push(`   - 2026-11-15 | event | BCH…`);
  lines.push(`   - **Date:** 2026-11-15 — event for BCH…`);
  lines.push(``);
  lines.push(`3. End with **only** this fenced markdown block (trader pastes it to journal).`);
  lines.push(
    `   Inside the fence, include **Agent**, **Prompt**, **Coins covered**, every **Watch date** line again, then **Notes** (include any undated corporate/legal items).`
  );
  lines.push(``);
  lines.push("```markdown");
  lines.push(`## Coin research · ${today} (Manila)`);
  lines.push(`- **Agent:** Spot Trading Desk AI (name your model)`);
  lines.push(`- **Prompt:** ${args.promptLabel}`);
  lines.push(`- **Coins covered:** ${bases || "…"}`);
  lines.push(`- **Watch date:** 2026-11-15 · event · BCH example detail`);
  lines.push(`- **Watch date:** 2026-12-10 · event · ONDO example leadership detail`);
  lines.push(`- **Notes:** short neutral bullets only; no buy/sell advice`);
  lines.push("```");
  lines.push(``);
  lines.push(
    `Failure mode: free-form dates without the exact \`- **Watch date:** YYYY-MM-DD · label · BASE detail\` lines will **not** appear in Coin watch dates.`
  );
  lines.push(
    `Failure mode: protocol-only research that skips leadership/legal/corporate cross-check is incomplete.`
  );
  return lines.join("\n");
}

/** Compact version for Google ?q= URL limits. */

/**
 * Short prompt for Google ?q= (~fits URL). Research + Watch date markdown only.
 * No price, RSI, SMA, oversold, or entry advice.
 */
export function buildCoinNewsResearchPromptGoogleShort(args: {
  coins: CoinNewsCoin[];
  mode: CoinNewsMode;
}): string {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const holding = args.mode === "holding";
  const list = args.coins
    .map((c) => {
      const base = baseName(c);
      const sym = String(c.symbol || "").toUpperCase();
      return `${base}${sym ? ` (${sym})` : ""}`;
    })
    .filter(Boolean)
    .slice(0, 6)
    .join(", ");
  const bases = args.coins.map((c) => baseName(c)).filter(Boolean).slice(0, 6);
  const baseEx = bases[0] || "TICKER";
  const windows = holding
    ? "Windows: current/~72h + next ~30d only (holding — no past dig)."
    : "Windows: past ~30d + current/~72h + next ~30d.";

  // Newlines in the prompt help the model emit real markdown lines for our scraper.
  return [
    `Neutral crypto research (PH PHP spot). Manila ${today}. Coin(s): ${list || "n/a"}.`,
    windows,
    `Search live sources only. Beyond protocol/unlock calendars: also leadership (CEO/VP/founder), lawsuits, governance fights, insolvency, institutional deals, tokenomics.`,
    `Cross-check each ticker + project name with: lawsuit, court, CEO, VP, founder, resignation, investigation, exploit, insolvency.`,
    `Do not skip company-level news that can affect token confidence (e.g. ONDO executive/VP). No buy/sell/add/rank. No price/RSI/SMA. No invented dates.`,
    `If none after expanded search: None verified after expanded search.`,
    ``,
    `YOUR REPLY must be markdown. Every dated catalyst on its OWN LINE in EXACTLY this form:`,
    `- **Watch date:** YYYY-MM-DD · unlock|delisting|event|integration|listing|hardfork · ${baseEx} short detail`,
    `Leadership/legal → label event. Example: - **Watch date:** 2026-12-10 · event · ONDO VP leadership change (verified)`,
    ``,
    `Examples:`,
    `- **Watch date:** 2026-11-29 · unlock · ${baseEx} 2.25M ecosystem unlock`,
    `- **Watch date:** 2026-12-04 · event · ${baseEx} Stage 6 claim window closes`,
    ``,
    `End block:`,
    `## Coin research · ${today}`,
    `- **Agent:** (model name)`,
    `- **Coins covered:** ${bases.join(", ") || "…"}`,
    `- **Watch date:** (repeat each real date as its own bullet)`,
    `- **Notes:** brief neutral bullets`,
  ].join("\n");
}


export function buildCoinNewsResearchPromptCompact(args: {
  coins: CoinNewsCoin[];
  mode: CoinNewsMode;
  promptLabel: string;
}): string {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Manila" });
  const holding = args.mode === "holding";
  const names = args.coins
    .map((c) => baseName(c))
    .filter(Boolean)
    .slice(0, 12)
    .join(", ");
  const windows = holding
    ? "CURRENT + next ~30d only (already holding; no deep past)"
    : "past ~30d + present/~72h + next ~30d";
  const parts = [
    `Neutral PHP spot research (${args.promptLabel}). Coins: ${names || "n/a"}. Manila ${today}.`,
    `Windows: ${windows}. No buy/add/sell/rank. Verified only; no invented dates.`,
    `Expanded search mandatory: leadership/CEO/VP/founder, lawsuit/court, governance fights, insolvency, institutional deals, unlocks — not protocol-only. Company news that affects token confidence must be included (e.g. ONDO executive).`,
    `Per coin cross-check: controversy lawsuit court founder CEO VP investigation exploit insolvency resignation. If none: None verified after expanded search.`,
    `CRITICAL machine format — every dated catalyst MUST be exactly:`,
    `- **Watch date:** YYYY-MM-DD · unlock|delisting|event|integration|listing|hardfork · BASE short detail`,
    `Leadership/legal → event. Examples: - **Watch date:** 2026-11-15 · event · BCH Faster Blocks | - **Watch date:** 2026-12-10 · event · ONDO VP leadership change`,
    `BASE = ticker without PHP as first word of detail. One line per date. Not tables. Omit line if none verified.`,
    `End with markdown journal: Agent, Prompt, Coins covered, all Watch date lines, Notes.`,
  ];
  return parts.join(" ");
}
