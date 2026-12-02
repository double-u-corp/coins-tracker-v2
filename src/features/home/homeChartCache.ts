/**
 * Home chart cache — same poll-window rules as Spot / Timing / Calendar.
 * Re-exports shared lib so existing Home imports keep working.
 */
export {
  SLOT_HOURS,
  nextManilaPollSlot,
  lastCompletedManilaPollSlot,
  isOlderThanLastPoll,
  currentPollWindowKey,
  readPollCache as readChartCache,
  writePollCache as writeChartCache,
  clearPollWindowCache as clearHomeChartCache,
} from "@/lib/pollWindowCache";
