export type PromptCoin = { name: string; pair: string; line: string };

/** Research prompt to paste into a web-enabled agent. Output format is machine-parsed by the saved-reply list. */
export function buildCatalystPrompt(dateManila: string, coins: PromptCoin[], label = "Bitget · abnormal move") {
  const names = coins.map((c) => c.name).join(", ");
  return `You are a neutral crypto research assistant (Philippines PHP spot context).
Analysis date (Manila): **${dateManila}**.

## Task
Research **verified** catalysts for the coin(s) below across **past ~30 days**, **present / ~72h**, and **next ~30 calendar days**.
Do **not** recommend buy, sell, hold, add, average down, rank for ₱10k, or size in.
Do **not** invent position size, cost basis, P&L, or holdings. Treat this as **activity / event research only**.
Search **beyond** protocol roadmaps and token-unlock calendars. Include company / foundation / issuer news that can move token confidence.

## Coins (search by project name / base ticker — not the PHP pair spelling)
${coins.map((c) => `- **${c.name}** (local pair ${c.pair})`).join("\n")}

## App snapshot (context only — not entry advice)
- Monitor filter: **${label}** (${coins.length} coin(s)).
${coins.map((c) => `- ${c.line}`).join("\n")}

## Research windows
1. **Past ~30 days** — verified news that may explain the path into today (include corporate/legal/leadership).
2. **Present / last ~72h** — verified news, listings, exploits, outages, official posts.
3. **Next ~30 days** — dated unlocks, upgrades, governance votes, listings/delistings, court/hearing dates, conferences (confirmed dates only).
4. **Security (last ~90d)** — exploit / hack / bridge / chain halt if still relevant; else **searched, none found**.

## Mandatory research categories (EVERY coin — expanded search)
Do **not** stop at protocol announcements and token calendars. For **each** coin, search verified developments in:
1. **Leadership & governance** — founder death, CEO/CFO/board changes, succession disputes, resignations, appointments, corporate-control battles (e.g. ONDO / Ondo Finance executive or VP news).
2. **Legal & regulatory** — lawsuits, court rulings, investigations, SEC/CFTC (or local regulator) actions, sanctions, trading restrictions.
3. **Corporate & reputational risk** — insolvency, inheritance/ownership disputes, financial distress, major stakeholder conflicts, controversial executive actions.
4. **Institutional** — partnerships, acquisitions, major customers, ETF filings/approvals, institutional product launches.
5. **Token-specific** — treasury moves, insider allocations, unlocks, supply changes, migrations, material tokenomics changes.
6. **Protocol / product** — upgrades, mainnet, governance votes, listings/delistings, outages (still required).

## Mandatory breaking-news cross-check (per coin)
Search **project name AND ticker** with terms: controversy, lawsuit, court, founder, CEO, VP, executive, governance, investigation, exploit, insolvency, resignation, appointment, board.
Check credible crypto outlets **and** official project/company statements. **Do not exclude** a story because it concerns the **company/foundation** rather than the chain protocol.
Distinguish allegations vs court findings vs interim orders vs final judgments. Material **negative** news has the **same** priority as positive catalysts.
If nothing material after this expanded search → state **"None verified after expanded search."** (not silent omission).
A project-level corporate or legal development that could affect token confidence **MUST** appear in bullets and, if dated, as a **Watch date** line — even when it is not a protocol event.

## Rules
- Neutral. No buy / add / sell / rank / price-target verdict.
- Verified sources only; no training-memory headlines; no invented dates.
- Per category with nothing found after search → **none verified** or **None verified after expanded search.**
- Prefer project name / base ticker in searches (e.g. Ondo / ONDO not ONDOPHP; XLM not XLMPHP).

## Output (strict — machine-parsed)
1. Short bullets only: Coin | Past 30d | Now / 72h | Next 30d | Security | Corporate/legal/leadership (no tables required).

2. **Watch date lines — CRITICAL (Coin watch dates scraper).**
   Every dated catalyst MUST be its own bullet in **exactly** this shape (copy the pattern):

   - **Watch date:** YYYY-MM-DD · <label> · <BASE> <short detail>

   **Hard rules:**
   - Starts with: \`- **Watch date:**\` (markdown bullet + bold label + colon).
   - Date = \`YYYY-MM-DD\` only (no time, no weekday).
   - Separators = middle dot \`·\` (not commas, not pipes, not "on", not parentheses for the structure).
   - \`<label>\` = **one** of: unlock | delisting | event | integration | listing | hardfork (use **event** for leadership, legal, lawsuit, CEO/founder, governance fights, insolvency)
   - Leadership / lawsuit / CEO / founder / insolvency / regulatory → label **event** (put the role in the detail).
   - \`<BASE>\` = project ticker **without** PHP (e.g. ONDO, BCH, ADA, XLM) as the **first word** of the detail.
   - One catalyst per line. Repeat the full \`- **Watch date:** …\` line for each date.
   - Do **not** put Watch dates only inside a table or a paragraph.
   - Do **not** write "Watch date" without the bold + colon pattern above.
   - If a coin has **no** dated item → omit Watch date lines for that coin (do not invent).

   **Valid examples:**
   - **Watch date:** 2026-11-15 · event · BCH Faster Blocks lock-in target
   - **Watch date:** 2026-11-24 · hardfork · XLM Bell Protocol 30 mainnet upgrade vote
   - **Watch date:** 2026-11-29 · unlock · ASTER 2.25M ecosystem/community unlock
   - **Watch date:** 2026-12-10 · event · ONDO VP / executive leadership change (use real verified date + role)
   - **Watch date:** 2026-12-07 · event · ADA Intersect Annual Members Meeting

   **Invalid (will not save):**
   - Watch date 2026-11-15: BCH event…
   - 2026-11-15 | event | BCH…
   - **Date:** 2026-11-15 — event for BCH…

3. End with **only** this fenced markdown block (trader pastes it to journal).
   Inside the fence, include **Agent**, **Prompt**, **Coins covered**, every **Watch date** line again, then **Notes** (include any undated corporate/legal items).

\`\`\`markdown
## Coin research · ${dateManila} (Manila)
- **Agent:** Spot Trading Desk AI (name your model)
- **Prompt:** ${label}
- **Coins covered:** ${names}
- **Watch date:** 2026-11-15 · event · BCH example detail
- **Watch date:** 2026-12-10 · event · ONDO example leadership detail
- **Notes:** short neutral bullets only; no buy/sell advice
\`\`\`

Failure mode: free-form dates without the exact \`- **Watch date:** YYYY-MM-DD · label · BASE detail\` lines will **not** appear in Coin watch dates.
Failure mode: protocol-only research that skips leadership/legal/corporate cross-check is incomplete.`;
}
