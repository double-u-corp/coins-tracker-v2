/** Trading venues — holdings/cash are per venue; 3h price polls stay per coin only. */
export const VENUES = ["coins_ph", "maya", "gcash", "gotyme", "bitget"] as const;
export type VenueId = (typeof VENUES)[number];

export const VENUE_LABELS: Record<VenueId, string> = {
  coins_ph: "Coins.ph",
  maya: "Maya",
  gcash: "GCash",
  gotyme: "GoTyme",
  bitget: "Bitget",
};

export function normalizeVenue(v: unknown): VenueId {
  const s = String(v || "coins_ph").toLowerCase().trim().replace(/[\s_-]+/g, "");
  if (s === "maya") return "maya";
  if (s === "gcash" || s === "g-cash") return "gcash";
  if (s === "gotyme" || s === "gotymbank") return "gotyme";
  if (s === "bitget" || s === "bidget") return "bitget";
  if (s.includes("gotyme")) return "gotyme";
  if (s.includes("gcash")) return "gcash";
  if (s.includes("bitget") || s.includes("bidget")) return "bitget";
  return "coins_ph";
}

export function venueLabel(v: string | null | undefined): string {
  return VENUE_LABELS[normalizeVenue(v)] || String(v || "Coins.ph");
}

export function portfolioKey(symbol: string, venue: string): string {
  return `${String(symbol).toUpperCase()}::${normalizeVenue(venue)}`;
}

/** Chart buy-dot colors per venue (keep distinct on line chart). */
export const VENUE_COLORS: Record<VenueId, string> = {
  coins_ph: "#7c3aed", // violet
  maya: "#059669", // emerald
  gcash: "#0284c7", // sky
  gotyme: "#ea580c", // orange
  bitget: "#e11d48", // rose — distinct on line chart / trade pills
};

export function venueColor(v: string | null | undefined): string {
  return VENUE_COLORS[normalizeVenue(v)] || VENUE_COLORS.coins_ph;
}
