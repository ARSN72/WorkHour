// "Live from Keka" panel: shown only when the Chrome extension (or desktop app) shares today's Keka punches.
// Without shared data the panel stays hidden and the page works from its own calculator.
import { $ } from "./dom.js";
import { todayISO, formatClock, formatDuration } from "./date-time.js";
import { summarizeAttendance, estimatedExitMinute } from "./keka.js";
import { subscribeKekaAttendance } from "./keka-bridge.js";

let latestRecord = null;

const clockText = seconds => formatClock(Math.floor(seconds / 60));
// Estimates round up so they never suggest leaving before the target is met.
const exitText = minutes => formatClock(Math.ceil(minutes - 1e-9));

export function renderKekaPanel(targetMinutes) {
  const panel = $("kekaLivePanel");
  if (!panel) return;
  const record = latestRecord?.date === todayISO() ? latestRecord : null;
  const summary = record ? summarizeAttendance(record) : null;
  panel.classList.toggle("hidden", !summary);
  if (!summary) return;

  const fmt = formatDuration;
  const targetSec = Math.max(0, targetMinutes) * 60;
  const workedSec = summary.workedSec;
  const remainingSec = workedSec === null ? null : Math.max(0, targetSec - workedSec);

  const status = $("kekaLiveStatus");
  status.className = `status-pill ${summary.clockedIn ? "status-active" : "status-complete"}`;
  status.textContent = summary.clockedIn ? "Clocked in" : "Clocked out";

  $("kekaLiveIn").textContent = clockText(summary.clockInSec);
  if (summary.clockedIn) {
    $("kekaLiveOutLabel").textContent = "Estimated exit";
    $("kekaLiveOut").textContent = exitText(estimatedExitMinute(summary, targetMinutes));
  } else {
    $("kekaLiveOutLabel").textContent = "Clock-out";
    $("kekaLiveOut").textContent = summary.clockOutSec === null ? "—" : clockText(summary.clockOutSec);
  }
  $("kekaLiveWorked").textContent = workedSec === null ? "—" : fmt(workedSec);
  $("kekaLiveRemaining").textContent = remainingSec === null ? "—" : remainingSec === 0 ? "Done" : fmt(remainingSec);
  $("kekaLiveBreaks").textContent = summary.breakSec === null ? "—" : fmt(summary.breakSec, true);

  const updated = Number.isFinite(record.fetchedAt)
    ? `Updated ${new Date(record.fetchedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    : "Shared by the Chrome extension";
  $("kekaLiveHint").textContent = `${updated} · ${fmt(targetSec, true)} target from today's record · read-only, does not change your saved days.`;
}

export function startKekaPanel(getTargetMinutes) {
  subscribeKekaAttendance(record => {
    latestRecord = record;
    renderKekaPanel(getTargetMinutes());
  });
}
