import type { NextApiRequest, NextApiResponse } from "next";

// Bitget's own announcements (listings, delistings, maintenance, security, news) from the last 30 days.
// This is exchange news only, not project news such as lawsuits or leadership changes.
const URL_BASE = "https://api.bitget.com/api/v3/public/annoucements"; // (sic) the path is spelled this way in Bitget's docs
const TYPES = ["coin_listings", "symbol_delisting", "maintenance_system_updates", "security", "latest_news"];
const MAX_PAGES = 6; // 10 items per page
type Item = { id: string; title: string; url: string; type: string; ts: number };
let cache: { until: number; items: Item[]; failed: string[] } | null = null;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchType(annType: string, since: number): Promise<Item[]> {
  const out: Item[] = [];
  let cursor = "";
  for (let page = 0; page < MAX_PAGES; page++) {
    const qs = `language=en_US&annType=${annType}&startTime=${since}&limit=10${cursor ? `&cursor=${cursor}` : ""}`;
    let data: { annId: string; annTitle: string; annUrl: string; annType: string; createdTime: string }[] | null = null;
    for (let attempt = 0; attempt < 3 && !data; attempt++) {
      const r = await fetch(`${URL_BASE}?${qs}`, { signal: AbortSignal.timeout(6000) });
      if (r.status === 429 || r.status >= 500) { await sleep(500 * 2 ** attempt); continue; }
      const j = await r.json();
      if (j.code !== "00000") throw new Error(j.msg || `Bitget error ${j.code}`);
      data = j.data;
    }
    if (!data) throw new Error("Bitget busy or rate limited");
    for (const x of data) out.push({ id: x.annId, title: x.annTitle, url: x.annUrl, type: x.annType, ts: Number(x.createdTime) });
    if (data.length < 10) break;
    cursor = data[data.length - 1].annId;
    await sleep(100);
  }
  return out;
}

export default async function handler(_req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!cache || Date.now() > cache.until) {
    const since = Date.now() - 30 * 24 * 36e5;
    const byId = new Map<string, Item>();
    const failed: string[] = [];
    for (const t of TYPES) {
      try {
        for (const x of await fetchType(t, since)) byId.set(x.id, x);
      } catch {
        failed.push(t);
      }
    }
    cache = { until: Date.now() + 30 * 60_000, items: [...byId.values()].sort((a, b) => b.ts - a.ts), failed };
  }
  return res.status(200).json({ items: cache.items, failed: cache.failed });
}
