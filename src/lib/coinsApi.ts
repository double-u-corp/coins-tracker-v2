const TICKER_PRICE_URL = "https://api.pro.coins.ph/openapi/quote/v1/ticker/price";
const CMC_QUOTE_URL = "https://pro-api.coinmarketcap.com/v1/cryptocurrency/quotes/latest";
const FOREX_API_URL = "https://open.er-api.com/v6/latest/USD";
const BITGET_TICKERS = "https://api.bitget.com/api/v3/market/tickers";

/**
 * Which coins get tracked is now driven by the `Coin` table (see
 * /api/available-coins + the Manage Coins page to add/remove symbols at
 * runtime). This list is only used to seed a *brand new* database via
 * `prisma/seed.ts` — it has no effect once coins already exist in the DB.
 *
 * Price source (2026-12): primary = Bitget SPOT USDT × live USD→PHP mid rate.
 * That feeds cron → Record → Spot chart + 3h polls. Coins.ph / CMC remain
 * fallbacks when Bitget has no pair or is temporarily down.
 */
export const DEFAULT_SEED_COINS: { symbol: string; name: string }[] = [
  { symbol: "BTCPHP", name: "Bitcoin" },
  { symbol: "ETHPHP", name: "Ethereum" },
  { symbol: "XRPPHP", name: "Ripple" },
  { symbol: "SOLPHP", name: "Solana" },
  { symbol: "ADAPHP", name: "Cardano" },
  { symbol: "DOGEPHP", name: "Dogecoin" },
];

interface CoinsTickerResponse {
  symbol: string;
  price: string;
}

type BitgetRow = {
  symbol?: string;
  lastPrice?: string;
};

/** App PHP pair → Bitget SPOT USDT symbol when base strip is wrong. */
const BITGET_SYMBOL_OVERRIDE: Record<string, string> = {
  SOLPHP: "SOLUSDT",
  XAUTPHP: "XAUTUSDT",
};

function toBitgetSymbol(phpOrAppSymbol: string): string {
  const u = phpOrAppSymbol.toUpperCase();
  if (BITGET_SYMBOL_OVERRIDE[u]) return BITGET_SYMBOL_OVERRIDE[u];
  const base = u.replace(/PHP$/i, "");
  return `${base}USDT`;
}

/** Short-lived process cache so a full cron run does not N× hit Bitget / FX. */
let cachedUsdPhp: { rate: number; at: number } | null = null;
let cachedBitget: { map: Map<string, number>; at: number } | null = null;
const FX_TTL_MS = 60_000;
const BITGET_TTL_MS = 45_000;

async function fetchUsdToPhpRate(): Promise<number> {
  const now = Date.now();
  if (cachedUsdPhp && now - cachedUsdPhp.at < FX_TTL_MS) {
    return cachedUsdPhp.rate;
  }
  const fxRes = await fetch(FOREX_API_URL, { cache: "no-store" });
  if (!fxRes.ok) throw new Error(`Forex API error for USD→PHP (${fxRes.status})`);
  const fxData = (await fxRes.json()) as { rates?: { PHP?: number } };
  const rate = Number(fxData?.rates?.PHP);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error("Forex API returned invalid PHP rate");
  }
  cachedUsdPhp = { rate, at: now };
  return rate;
}

async function ensureBitgetLastPrices(): Promise<Map<string, number>> {
  const now = Date.now();
  if (cachedBitget && now - cachedBitget.at < BITGET_TTL_MS) {
    return cachedBitget.map;
  }
  const map = new Map<string, number>();
  const bulk = await fetch(`${BITGET_TICKERS}?category=SPOT`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  if (!bulk.ok) {
    throw new Error(`Bitget bulk tickers HTTP ${bulk.status}`);
  }
  const j = (await bulk.json()) as { code?: string; data?: BitgetRow[]; msg?: string };
  if (j.code !== "00000" || !Array.isArray(j.data)) {
    throw new Error(`Bitget bulk tickers failed: ${j.msg || j.code || "unknown"}`);
  }
  for (const row of j.data) {
    if (!row.symbol) continue;
    const p = Number(row.lastPrice);
    if (Number.isFinite(p) && p > 0) {
      map.set(String(row.symbol).toUpperCase(), p);
    }
  }
  cachedBitget = { map, at: now };
  return map;
}

async function fetchUsdFromBitget(bitgetSymbol: string): Promise<number> {
  const map = await ensureBitgetLastPrices();
  const hit = map.get(bitgetSymbol.toUpperCase());
  if (hit != null && hit > 0) return hit;

  // Single-symbol fill (rare / newly listed)
  const url = `${BITGET_TICKERS}?category=SPOT&symbol=${encodeURIComponent(bitgetSymbol)}`;
  const r = await fetch(url, {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  if (!r.ok) throw new Error(`Bitget ${bitgetSymbol} HTTP ${r.status}`);
  const j = (await r.json()) as { code?: string; data?: BitgetRow[]; msg?: string };
  if (j.code !== "00000" || !Array.isArray(j.data) || !j.data[0]) {
    throw new Error(`Bitget ${bitgetSymbol}: ${j.msg || "no data"}`);
  }
  const p = Number(j.data[0].lastPrice);
  if (!Number.isFinite(p) || p <= 0) {
    throw new Error(`Bitget ${bitgetSymbol}: invalid lastPrice`);
  }
  map.set(bitgetSymbol.toUpperCase(), p);
  return p;
}

async function fetchPriceFromBitgetPhp(phpSymbol: string): Promise<number> {
  const bitgetSymbol = toBitgetSymbol(phpSymbol);
  const [usd, usdToPhp] = await Promise.all([
    fetchUsdFromBitget(bitgetSymbol),
    fetchUsdToPhpRate(),
  ]);
  const php = usd * usdToPhp;
  if (!Number.isFinite(php) || php <= 0) {
    throw new Error(`Bitget→PHP invalid for ${phpSymbol} (${bitgetSymbol})`);
  }
  return php;
}

async function fetchPriceFromCmc(baseSymbol: string): Promise<number> {
  const key = process.env.CMC_API_KEY || "";
  if (!key) {
    throw new Error(`CMC_API_KEY is missing — required for ${baseSymbol} fallback`);
  }
  const cmcRes = await fetch(`${CMC_QUOTE_URL}?symbol=${encodeURIComponent(baseSymbol)}`, {
    headers: { "X-CMC_PRO_API_KEY": key },
    cache: "no-store",
  });
  const bodyText = await cmcRes.text();
  let cmcData: {
    status?: { error_message?: string; error_code?: number };
    data?: Record<string, { quote?: { USD?: { price?: number } } }>;
  } = {};
  try {
    cmcData = JSON.parse(bodyText) as typeof cmcData;
  } catch {
    throw new Error(`CoinMarketCap non-JSON for ${baseSymbol}: ${bodyText.slice(0, 120)}`);
  }
  if (!cmcRes.ok) {
    const msg = cmcData?.status?.error_message || cmcRes.statusText;
    throw new Error(`CoinMarketCap HTTP ${cmcRes.status} for ${baseSymbol}: ${msg}`);
  }
  const usdPrice = Number(cmcData?.data?.[baseSymbol]?.quote?.USD?.price);
  if (!Number.isFinite(usdPrice) || usdPrice <= 0) {
    const keys = cmcData?.data ? Object.keys(cmcData.data).join(",") : "none";
    throw new Error(
      `CoinMarketCap has no USD price for ${baseSymbol} (data keys: ${keys}). Check CMC symbol.`
    );
  }
  const usdToPhp = await fetchUsdToPhpRate();
  return usdPrice * usdToPhp;
}

async function fetchPriceFromCoinsPh(phpSymbol: string): Promise<number> {
  const res = await fetch(`${TICKER_PRICE_URL}?symbol=${encodeURIComponent(phpSymbol)}`, {
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Coins.ph API error for ${phpSymbol}: ${res.status} ${res.statusText}`);
  }
  const data = (await res.json()) as CoinsTickerResponse;
  const price = parseFloat(data.price);
  if (Number.isNaN(price) || price <= 0) {
    throw new Error(`Coins.ph invalid price for ${phpSymbol}: ${JSON.stringify(data)}`);
  }
  return price;
}

/**
 * Current price in PHP for a monitored symbol (e.g. SOLPHP).
 *
 * Order:
 * 1. Bitget SPOT USDT last × live USD→PHP (primary — cron / Spot / 3h)
 * 2. CoinMarketCap USD × USD→PHP
 * 3. Coins.ph PHP pair (last resort)
 */
export async function fetchPrice(symbol: string): Promise<number> {
  const raw = (symbol || "").trim().toUpperCase();
  const phpSymbol = raw.endsWith("PHP") ? raw : `${raw}PHP`;
  const baseSymbol = phpSymbol.replace(/PHP$/, "") || raw;

  const errors: string[] = [];

  try {
    return await fetchPriceFromBitgetPhp(phpSymbol);
  } catch (e) {
    errors.push(`Bitget: ${(e as Error).message}`);
  }

  try {
    return await fetchPriceFromCmc(baseSymbol);
  } catch (e) {
    errors.push(`CMC: ${(e as Error).message}`);
  }

  try {
    return await fetchPriceFromCoinsPh(phpSymbol);
  } catch (e) {
    errors.push(`Coins.ph: ${(e as Error).message}`);
  }

  throw new Error(`${phpSymbol} price failed. ${errors.join(" · ")}`);
}

/**
 * Fetches current prices for every symbol the exchange lists. Useful as a
 * fallback / for debugging. Prefer fetchPrice() in cron so one failing
 * symbol does not block the rest.
 */
export async function fetchAllPrices(): Promise<CoinsTickerResponse[]> {
  const res = await fetch(TICKER_PRICE_URL, { cache: "no-store" });

  if (!res.ok) {
    throw new Error(`Coins.ph API error: ${res.status} ${res.statusText}`);
  }

  return (await res.json()) as CoinsTickerResponse[];
}

// Common quote assets Coins.ph pairs base coins against. Stripping these off
// a symbol gives a reasonable default display name, e.g. "BTCUSDT" -> "BTC".
const KNOWN_QUOTE_ASSETS = ["USDT", "USDC", "BUSD", "PHP", "BTC", "ETH", "BNB"];

/** Derives a sensible default display name from a raw ticker symbol. */
export function deriveNameFromSymbol(symbol: string): string {
  const quote = KNOWN_QUOTE_ASSETS.find((q) => symbol.endsWith(q) && symbol.length > q.length);
  return quote ? symbol.slice(0, symbol.length - quote.length) : symbol;
}

/**
 * Derives the PHP-quoted trading pair for a symbol, e.g. "BTCUSDT" -> "BTCPHP".
 * Monitored coins are expected to already be PHP pairs (see DEFAULT_SEED_COINS
 * above), so this is mostly a no-op passthrough — it exists as a safety net
 * for the Trade page in case a coin was added using a non-PHP pair (e.g. a
 * USDT pair, for a base asset with no direct PHP listing at add time).
 * If the symbol is already PHP-quoted, it's returned unchanged.
 */
export function toPhpSymbol(symbol: string): string {
  if (symbol.endsWith("PHP")) return symbol;
  const base = deriveNameFromSymbol(symbol);
  return `${base}PHP`;
}
