/**
 * scheduler.js
 * Off-peak workload scheduler.
 * Off-peak window: 22:00–06:00 UTC
 * Auto-migration only triggers when ALL safety conditions pass.
 */

import { OFFPEAK } from "./config.js";

let autoEnabled = false;

export function isOffPeak() {
  const h = new Date().getUTCHours();
  return h >= OFFPEAK.start || h < OFFPEAK.end;
}

export function getScheduleStatus() {
  const now            = new Date();
  const h              = now.getUTCHours();
  const offPeakNow     = isOffPeak();

  const hoursUntilEnd  = (OFFPEAK.end   - h + 24) % 24;
  const hoursUntilStart = (OFFPEAK.start - h + 24) % 24;

  return {
    currentHourUTC:  h,
    isOffPeak:       offPeakNow,
    autoEnabled,
    window:          `${OFFPEAK.start}:00–${OFFPEAK.end}:00 UTC`,
    nextTransition:  offPeakNow
      ? `Peak hours in ${hoursUntilEnd}h`
      : `Off-peak in ${hoursUntilStart}h`,
    recommendation: offPeakNow
      ? "Good time for maintenance and migrations"
      : "Peak hours — avoid major changes"
  };
}

export function toggleAuto()    { autoEnabled = !autoEnabled; return autoEnabled; }
export function isAutoEnabled() { return autoEnabled; }

/**
 * Returns true only when ALL conditions pass:
 * 1. Currently off-peak
 * 2. Auto-migration enabled by operator
 * 3. Replication is healthy (both threads running)
 * 4. No active threshold breaches
 */
export function shouldAutoMigrate(analysis, replication) {
  return (
    isOffPeak() &&
    autoEnabled &&
    replication.io_running  === "Yes" &&
    replication.sql_running === "Yes" &&
    analysis.breaches.length === 0
  );
}