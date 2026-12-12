import { calculate, targetMinutes, totalBreakMinutes } from "/js/modules/calculator.js";
import { formatClock, formatDuration, todayISO } from "/js/modules/date-time.js";
import { renderClock } from "/js/modules/clock.js";
import { summarizeAttendance, estimatedExitMinute, secondsOfDay } from "/js/modules/keka.js";

const $ = id => document.getElementById(id);
const STORAGE_KEY = "shiftmate.v1";
let spotlightTimer;
let spotlightIndex = 0;
let kekaRecord = null;

function readSavedState() {
  const state = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
  return { state, day: state?.days?.[todayISO()] || null };
}

function todayTargetMinutes(state, day) {
  return targetMinutes(day || { target: state?.settings?.target || "8", customHours: 8, customMinutes: 0, halfDay: "full" });
}

// Today's figures from Keka (shared by the Chrome extension), or null when none are available.
function kekaView(now) {
  const record = kekaRecord?.date === todayISO() ? kekaRecord : null;
  const summary = record ? summarizeAttendance(record, now) : null;
  if (!summary) return null;
  let saved = { state: null, day: null };
  try {
    saved = readSavedState();
  } catch {}
  const targetMin = todayTargetMinutes(saved.state, saved.day);
  const clockText = seconds => formatClock(Math.floor(seconds / 60));
  const sinceClockIn = summary.clockedIn
    ? Math.max(0, secondsOfDay(now) - summary.clockInSec)
    : summary.clockOutSec === null ? null : Math.max(0, summary.clockOutSec - summary.clockInSec);
  const remainingSec = summary.workedSec === null ? null : Math.max(0, targetMin * 60 - summary.workedSec);
  const overtimeSec = summary.workedSec === null ? null : Math.max(0, summary.workedSec - targetMin * 60);
  return {
    source: "Keka",
    hasStart: true,
    clockIn: clockText(summary.clockInSec),
    completed: !summary.clockedIn,
    clockOut: summary.clockedIn
      ? formatClock(Math.ceil(estimatedExitMinute(summary, targetMin) - 1e-9))
      : summary.clockOutSec === null ? "—" : clockText(summary.clockOutSec),
    breaks: summary.breakSec === null ? "—" : formatDuration(summary.breakSec, true),
    breakDetail: summary.breakSec === null ? "Break punches unavailable from Keka" : "From Keka punches",
    net: summary.workedSec === null ? "—" : formatDuration(summary.workedSec, true),
    elapsed: sinceClockIn === null ? "—" : formatDuration(sinceClockIn, true),
    remainingSec,
    overtimeSec,
    clockOutDetail: summary.clockedIn ? "Based on Keka punches and your target" : "Clock-out recorded on Keka"
  };
}

// Today's figures from the calculator's saved record, used when Keka data is not shared.
function calculatorView(now) {
  const { state, day } = readSavedState();
  if (!day) return null;
  const result = calculate(day, state.settings || {}, now);
  const breaks = totalBreakMinutes(day);
  const count = (day.breaks || []).length;
  return {
    source: "",
    hasStart: result.hasStart,
    clockIn: day.startTime || "—",
    completed: result.completed,
    clockOut: result.completed
      ? day.endTime
      : result.estimatedExitMin === null ? "—" : formatClock(result.estimatedExitMin, day.date),
    breaks: formatDuration(breaks * 60, true),
    breakDetail: `${count} break${count === 1 ? "" : "s"} recorded`,
    net: result.hasStart ? formatDuration(result.netSec, true) : "—",
    elapsed: result.hasStart ? formatDuration(result.rawElapsedSec, true) : "—",
    remainingSec: result.remainingSec,
    overtimeSec: result.overtimeSec,
    clockOutDetail: result.completed ? "Actual end time saved" : "Based on your target and logged breaks"
  };
}

function currentView() {
  const now = new Date();
  return kekaView(now) || calculatorView(now);
}

function renderStats() {
  renderClock();
  try {
    const view = currentView();
    $("sourceTag").textContent = view?.source ? `· ${view.source}` : "";
    if (!view) {
      $("clockInValue").textContent = "—";
      $("clockOutValue").textContent = "—";
      $("clockOutLabel").textContent = "Clock-out";
      $("breakValue").textContent = "0m";
      $("netWorkValue").textContent = "—";
      $("elapsedValue").textContent = "—";
      return;
    }
    $("clockInValue").textContent = view.clockIn;
    $("clockOutLabel").textContent = view.completed ? "Clocked out" : "Expected out";
    $("clockOutValue").textContent = view.clockOut;
    $("breakValue").textContent = view.breaks;
    $("netWorkValue").textContent = view.net;
    $("elapsedValue").textContent = view.elapsed;
  } catch (error) {
    console.error("Desktop widget could not read today's work record:", error);
  }
}

function getSpotlights() {
  const view = currentView();
  if (!view?.hasStart) {
    return [{
      title: "Work session",
      value: "Not clocked in",
      detail: "Set a start time in the calculator, or open Keka in Chrome with the extension installed."
    }];
  }
  return [
    { title: "Break taken", value: view.breaks, detail: view.breakDetail },
    { title: "Total time since clock-in", value: view.elapsed, detail: `Clocked in at ${view.clockIn}; includes break time` },
    {
      title: "Net work completed",
      value: view.net,
      detail: view.remainingSec === null
        ? "Work time unavailable"
        : view.remainingSec > 0
          ? `${formatDuration(view.remainingSec, true)} remaining to target`
          : `${formatDuration(view.overtimeSec, true)} overtime`
    },
    { title: view.completed ? "Clocked out" : "Estimated clock-out", value: view.clockOut, detail: view.clockOutDetail }
  ];
}

function showSpotlight() {
  try {
    const slides = getSpotlights();
    const slide = slides[spotlightIndex % slides.length];
    spotlightIndex += 1;
    $("spotlightTitle").textContent = slide.title;
    $("spotlightValue").textContent = slide.value;
    $("spotlightDetail").textContent = slide.detail;
  } catch (error) {
    console.error("Desktop widget could not prepare a summary:", error);
    $("spotlightTitle").textContent = "Work summary unavailable";
    $("spotlightValue").textContent = "Check saved data";
    $("spotlightDetail").textContent = "Open the calculator to verify today's saved record.";
  }
}

function startSpotlights() {
  clearInterval(spotlightTimer);
  $("spotlight").hidden = false;
  document.body.classList.add("spotlight-active");
  spotlightIndex = 0;
  showSpotlight();
  spotlightTimer = window.setInterval(showSpotlight, 2000);
}

function stopSpotlights() {
  clearInterval(spotlightTimer);
  $("spotlight").hidden = true;
  document.body.classList.remove("spotlight-active");
}

renderStats();
window.setInterval(renderStats, 1000);
window.addEventListener("storage", renderStats);

if (window.desktopWidget) {
  document.getElementById("hideWidget").addEventListener("click", () => window.desktopWidget.hide());
  document.getElementById("openCalculator").addEventListener("click", () => window.desktopWidget.openCalculator());
  window.desktopWidget.onSpotlight(mode => {
    if (mode === "start") startSpotlights();
    else stopSpotlights();
  });
  window.desktopWidget.getKekaAttendance?.().then(record => {
    kekaRecord = record || null;
    renderStats();
  }).catch(error => console.error("Could not read Keka attendance:", error));
  window.desktopWidget.onKekaAttendance?.(record => {
    kekaRecord = record || null;
    renderStats();
  });
} else {
  document.querySelector(".widget-actions").hidden = true;
}
