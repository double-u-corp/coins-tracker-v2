/**
 * Client cache aligned to Manila 3h poll slots (:05).
 * Series / heavy reads only change when cron writes a new print.
 * Refreshing inside the same window reuses localStorage instead of re-hitting APIs.
 */

const PREFIX = "coinsTracker:pollWindow:v1:";

/** Manila cron hours (matches Home / Timing / cron). */
export const SLOT_HOURS = [2, 5, 8, 11, 14, 17, 20, 23] as const;

function manilaNowParts(): { h: number; m: number; dayKey: string } {
  const m = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return {
    h: m.getUTCHours(),
    m: m.getUTCMinutes(),
    dayKey: m.toISOString().slice(0, 10),
  };
}

/** Next poll slot boundary in Manila. After that, cache is stale. */
export function nextManilaPollSlot(): { hour: number; dayKey: string; label: string } {
  const { h, m, dayKey } = manilaNowParts();
  const mins = h * 60 + m;
  for (const slot of SLOT_HOURS) {
    const slotMins = slot * 60 + 5;
    if (mins < slotMins) {
      return { hour: slot, dayKey, label: `${String(slot).padStart(2, "0")}:05` };
    }
  }
  const tomorrow = new Date(Date.now() + 8 * 60 * 60 * 1000 + 24 * 60 * 60 * 1000);
  return {
    hour: 2,
    dayKey: tomorrow.toISOString().slice(0, 10),
    label: "02:05",
  };
}

/** Most recent poll slot that has already occurred (Manila). */
export function lastCompletedManilaPollSlot(): {
  hour: number;
  dayKey: string;
  label: string;
  /** Approximate UTC ms of that slot (Manila wall time → UTC). */
  atMs: number;
} {
  const { h, m, dayKey } = manilaNowParts();
  const mins = h * 60 + m;
  let hour: number = SLOT_HOURS[SLOT_HOURS.length - 1];
  let useDay = dayKey;
  let found = false;
  for (let i = SLOT_HOURS.length - 1; i >= 0; i--) {
    const slot = SLOT_HOURS[i];
    if (mins >= slot * 60 + 5) {
      hour = slot;
      found = true;
      break;
    }
  }
  if (!found) {
    // Before 02:05 Manila → yesterday 23:05
    hour = 23;
    const y = new Date(`${dayKey}T12:00:00Z`);
    y.setUTCDate(y.getUTCDate() - 1);
    useDay = y.toISOString().slice(0, 10);
  }
  // Manila local Y-M-D H:05 → UTC = that instant minus 8h
  const atMs = Date.parse(
    `${useDay}T${String(hour).padStart(2, "0")}:05:00+08:00`
  );
  return {
    hour,
    dayKey: useDay,
    label: `${String(hour).padStart(2, "0")}:05`,
    atMs: Number.isFinite(atMs) ? atMs : Date.now() - 3 * 3600 * 1000,
  };
}

/** True if a saved snapshot is older than the last completed 3h poll. */
export function isOlderThanLastPoll(isoOrMs: string | number | null | undefined): boolean {
  if (isoOrMs == null || isoOrMs === "") return true;
  const t = typeof isoOrMs === "number" ? isoOrMs : Date.parse(String(isoOrMs));
  if (!Number.isFinite(t)) return true;
  return t < lastCompletedManilaPollSlot().atMs;
}

/** Cache valid until this key changes (next Manila poll day+hour). */
export function currentPollWindowKey(): string {
  const next = nextManilaPollSlot();
  return `${next.dayKey}@${next.hour}`;
}

type CacheEnvelope<T> = {
  windowKey: string;
  savedAt: number;
  data: T;
};

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readPollCache<T>(key: string): T | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(PREFIX + key);
    if (!raw) return null;
    const env = JSON.parse(raw) as CacheEnvelope<T>;
    if (!env || env.windowKey !== currentPollWindowKey()) return null;
    return env.data ?? null;
  } catch {
    return null;
  }
}

export function writePollCache<T>(key: string, data: T): void {
  const s = storage();
  if (!s) return;
  try {
    const env: CacheEnvelope<T> = {
      windowKey: currentPollWindowKey(),
      savedAt: Date.now(),
      data,
    };
    s.setItem(PREFIX + key, JSON.stringify(env));
  } catch {
    /* quota / private mode */
  }
}

/** Drop all poll-window cache entries (optional force refresh). */
export function clearPollWindowCache(): void {
  const s = storage();
  if (!s) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && k.startsWith(PREFIX)) keys.push(k);
    }
    keys.forEach((k) => s.removeItem(k));
  } catch {
    /* ignore */
  }
}

/** Remove one key or all keys under our prefix (for manual Refresh). */
export function clearPollCache(key?: string): void {
  const s = storage();
  if (!s) return;
  try {
    if (key) {
      s.removeItem(PREFIX + key);
      return;
    }
    const toRemove: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k && k.startsWith(PREFIX)) toRemove.push(k);
    }
    for (const k of toRemove) s.removeItem(k);
  } catch {
    /* ignore */
  }
}

/**
 * Short UI hint: when the next 3h Manila poll lands, refresh buttons can show new data.
 * Cron writes around :05 Manila (02/05/08/11/14/17/20/23).
 */
export function pollRefreshHint(): {
  lastLabel: string;
  nextLabel: string;
  nextDayKey: string;
  /** One line for banners */
  line: string;
} {
  const last = lastCompletedManilaPollSlot();
  const next = nextManilaPollSlot();
  const nextDayNote =
    next.dayKey !== last.dayKey ? ` (${next.dayKey.slice(5)} next day)` : "";
  return {
    lastLabel: last.label,
    nextLabel: next.label,
    nextDayKey: next.dayKey,
    line: `Last 3h poll ${last.label} Manila · next print ~${next.label}${nextDayNote} — run Refresh after that for new data`,
  };
}
