// Turns a stored Keka attendance record into live figures for the current moment.
// Used by both the popup and the toolbar badge so they always agree.
import { parseTime } from "./date-time.js";

export function secondsOfDay(date = new Date()) {
  return date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
}

function validPunches(record) {
  if (!Array.isArray(record?.punches)) return [];
  return record.punches
    .filter(punch => punch && Number.isFinite(punch.seconds) && punch.seconds >= 0 && punch.seconds < 86400
      && (punch.type === "in" || punch.type === "out"))
    .sort((a, b) => a.seconds - b.seconds);
}

/**
 * Returns null when the record has no usable clock-in. Otherwise:
 *  clockInSec   first clock-in, seconds after midnight
 *  clockOutSec  last clock-out while currently clocked out, else null
 *  clockedIn    whether the latest punch is a clock-in
 *  workedSec    work time up to `now` (breaks excluded when punch details exist), or null if unknown
 *  breakSec     completed break time between punches, or null if Keka gave no punch details
 *  detailed     true when the figures come from the full punch list
 */
export function summarizeAttendance(record, now = new Date()) {
  if (!record || record.error) return null;
  const nowSec = secondsOfDay(now);
  const punches = validPunches(record);

  if (!punches.length) {
    // Records saved by the earlier version of the extension: clock-in plus a snapshot.
    const startMinute = parseTime(record.clockIn);
    if (startMinute === null) return null;
    const clockInSec = startMinute * 60;
    const clockedIn = record.clockedIn !== false;
    let workedSec = null;
    if (Number.isFinite(record.workedSeconds)) {
      const sinceFetch = clockedIn && Number.isFinite(record.fetchedAt)
        ? Math.max(0, (now.getTime() - record.fetchedAt) / 1000)
        : 0;
      workedSec = record.workedSeconds + sinceFetch;
    } else if (clockedIn) {
      workedSec = Math.max(0, nowSec - clockInSec);
    }
    return {
      clockInSec,
      clockOutSec: null,
      clockedIn,
      workedSec: workedSec === null ? null : Math.floor(workedSec),
      breakSec: Number.isFinite(record.breakSeconds) ? record.breakSeconds : null,
      detailed: false
    };
  }

  let firstIn = null;
  let workStart = null;
  let lastOut = null;
  let workedSec = 0;
  let breakSec = 0;
  for (const punch of punches) {
    if (punch.type === "in") {
      if (firstIn === null) firstIn = punch.seconds;
      if (lastOut !== null) breakSec += Math.max(0, punch.seconds - lastOut);
      if (workStart === null) workStart = punch.seconds;
      lastOut = null;
    } else {
      if (workStart !== null) {
        workedSec += Math.max(0, punch.seconds - workStart);
        workStart = null;
      }
      if (firstIn !== null) lastOut = punch.seconds;
    }
  }
  if (firstIn === null) return null;
  const clockedIn = workStart !== null;
  if (clockedIn) workedSec += Math.max(0, nowSec - workStart);

  return {
    clockInSec: firstIn,
    clockOutSec: clockedIn ? null : lastOut,
    clockedIn,
    workedSec: Math.floor(workedSec),
    breakSec: Math.floor(breakSec),
    detailed: true
  };
}

/** Minute of the day when the target is reached, assuming no more breaks. */
export function estimatedExitMinute(summary, targetMinutes) {
  if (!summary || !Number.isFinite(targetMinutes)) return null;
  return (summary.clockInSec + (summary.breakSec || 0)) / 60 + targetMinutes;
}
