/**
 * Proxy Bitget spot tickers for monitored coins (USDT pairs).
 * Avoids browser CORS; does not persist — client stores in localStorage.
 */
import type { NextApiRequest, NextApiResponse } from "next";
import prisma from "@/lib/prisma";

const BITGET_TICKERS = "https://api.bitget.com/api/v3/market/tickers";

/** App PHP pair → Bitget SPOT USDT symbol (when base ≠ strip PHP). */
const BITGET_SYMBOL_OVERRIDE: Record<string, string> = {
  SOLPHP: "SOLUSDT",
  // tokenized gold on some venues
  XAUTPHP: "XAUTUSDT",
};

type BitgetRow = {
  category?: string;
  symbol?: string;
  lastPrice?: string;
  openPrice24h?: string;
  highPrice24h?: string;
  lowPrice24h?: string;
  price24hPcnt?: string;
  volume24h?: string;
  turnover24h?: string;
  ts?: string;
};

function toBitgetSymbol(appSymbol: string): string {
  const u = appSymbol.toUpperCase();
  if (BITGET_SYMBOL_OVERRIDE[u]) return BITGET_SYMBOL_OVERRIDE[u];
  const base = u.replace(/PHP$/i, "");
  return `${base}USDT`;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    let coins: { symbol: string; name: string }[] = [];
    try {
      coins = await prisma.coin.findMany({
        where: { trackingEnabled: true },
        select: { symbol: true, name: true },
        orderBy: { symbol: "asc" },
      });
    } catch {
      coins = await prisma.coin.findMany({
        select: { symbol: true, name: true },
        orderBy: { symbol: "asc" },
      });
    }

    // Direction anchors still useful on this board even if filtered elsewhere
    const wanted = coins.map((c) => ({
      symbol: c.symbol.toUpperCase(),
      name: c.name || c.symbol.replace(/PHP$/i, ""),
      bitgetSymbol: toBitgetSymbol(c.symbol),
    }));

    // Prefer one bulk SPOT tickers call
    let byBitget = new Map<string, BitgetRow>();
    try {
      const bulk = await fetch(`${BITGET_TICKERS}?category=SPOT`, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (bulk.ok) {
        const j = (await bulk.json()) as { code?: string; data?: BitgetRow[] };
        if (j.code === "00000" && Array.isArray(j.data)) {
          for (const row of j.data) {
            if (row.symbol) byBitget.set(String(row.symbol).toUpperCase(), row);
          }
        }
      }
    } catch {
      /* fall through to per-symbol */
    }

    const missing = wanted.filter((w) => !byBitget.has(w.bitgetSymbol));
    // Limited parallel fill for symbols not in bulk payload
    const CONCURRENCY = 6;
    for (let i = 0; i < missing.length; i += CONCURRENCY) {
      const batch = missing.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (w) => {
          try {
            const url = `${BITGET_TICKERS}?category=SPOT&symbol=${encodeURIComponent(w.bitgetSymbol)}`;
            const r = await fetch(url, {
              headers: { Accept: "application/json" },
              cache: "no-store",
            });
            if (!r.ok) return;
            const j = (await r.json()) as { code?: string; data?: BitgetRow[] };
            if (j.code === "00000" && Array.isArray(j.data) && j.data[0]) {
              byBitget.set(w.bitgetSymbol, j.data[0]);
            }
          } catch {
            /* skip */
          }
        })
      );
    }

    const rows = wanted.map((w) => {
      const t = byBitget.get(w.bitgetSymbol);
      const lastPrice = t?.lastPrice != null ? Number(t.lastPrice) : null;
      const open24h = t?.openPrice24h != null ? Number(t.openPrice24h) : null;
      const high24h = t?.highPrice24h != null ? Number(t.highPrice24h) : null;
      const low24h = t?.lowPrice24h != null ? Number(t.lowPrice24h) : null;
      // Bitget price24hPcnt is often a fraction (0.01533 = +1.533%)
      let pct24h: number | null = null;
      if (t?.price24hPcnt != null && t.price24hPcnt !== "") {
        const raw = Number(t.price24hPcnt);
        if (Number.isFinite(raw)) {
          pct24h = raw * 100; // always a fraction
        }
      } else if (lastPrice != null && open24h != null && open24h > 0) {
        pct24h = ((lastPrice - open24h) / open24h) * 100;
      }
      return {
        symbol: w.symbol,
        name: w.name,
        bitgetSymbol: w.bitgetSymbol,
        lastPrice: lastPrice != null && Number.isFinite(lastPrice) ? lastPrice : null,
        openPrice24h: open24h != null && Number.isFinite(open24h) ? open24h : null,
        highPrice24h: high24h != null && Number.isFinite(high24h) ? high24h : null,
        lowPrice24h: low24h != null && Number.isFinite(low24h) ? low24h : null,
        price24hPcnt: pct24h != null && Number.isFinite(pct24h) ? pct24h : null,
        volume24h: t?.volume24h != null ? Number(t.volume24h) : null,
        turnover24h: t?.turnover24h != null ? Number(t.turnover24h) : null, // USDT traded
        available: lastPrice != null && Number.isFinite(lastPrice),
      };
    });

    return res.status(200).json({
      fetchedAt: new Date().toISOString(),
      count: rows.length,
      available: rows.filter((r) => r.available).length,
      rows,
    });
  } catch (e) {
    return res.status(500).json({ error: (e as Error).message });
  }
}
