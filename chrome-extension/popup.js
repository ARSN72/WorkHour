import { todayISO, currentTimeInput, formatDuration, formatClock } from "./js/modules/date-time.js";
import { repository } from "./js/modules/storage.js";
import { calculate, targetMinutes, totalBreakMinutes } from "./js/modules/calculator.js";
import { summarizeAttendance, estimatedExitMinute } from "./js/modules/keka.js";

const $ = id => document.getElementById(id);
const KEKA_PERMISSION = { permissions: ["scripting"], origins: ["https://walkover.keka.com/*"] };
let activeDate = todayISO();
let activeDay = null;
let viewDate = todayISO();
let kekaFetchResult = null;
let kekaFetchPromise = null;
let tickHandle;
let activeMode = "view";

function showNotice(message = "") {
  $("notice").textContent = message;
}

function clampInteger(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

// Punch times are shown to the minute, as Keka shows them.
function clockText(seconds, date) {
  return formatClock(Math.floor(seconds / 60), date);
}

// Estimates round up, so they never suggest leaving before the target is met.
function exitText(minutes, date) {
  return formatClock(Math.ceil(minutes - 1e-9), date);
}

function saveActive() {
  if (!activeDay) return false;
  activeDay.date = activeDate;
  activeDay.startTime = $("startTime").value;
  activeDay.endTime = $("endTime").value;
  activeDay.target = $("targetHours").value;
  activeDay.customHours = clampInteger($("customHours").value, 0, 24, 8);
  activeDay.customMinutes = clampInteger($("customMinutes").value, 0, 59, 0);
  activeDay.halfDay = $("halfDay").value;
  const saved = repository.saveDay(activeDay);
  if (saved && activeDate === todayISO() && globalThis.chrome?.storage?.local) {
    chrome.storage.local.set({
      liveWorkPolicy: { date: activeDate, targetMinutes: targetMinutes(activeDay) }
    }).catch(error => console.error("Could not save the live work policy for the toolbar badge:", error));
  }
  showNotice(saved ? "" : "Could not save. Extension storage may be unavailable or full.");
  return saved;
}

function loadDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    showNotice("Choose a valid date.");
    $("workDate").value = activeDate;
    return;
  }
  saveActive();
  activeDate = date;
  activeDay = repository.getDay(activeDate) || repository.getOrCreateDay(activeDate);
  $("workDate").value = activeDate;
  $("startTime").value = activeDay.startTime;
  $("endTime").value = activeDay.endTime;
  $("targetHours").value = activeDay.target || repository.settings().target || "8";
  $("customHours").value = activeDay.customHours ?? 8;
  $("customMinutes").value = activeDay.customMinutes ?? 0;
  $("halfDay").value = activeDay.halfDay || "full";
  $("customTargetWrap").classList.toggle("hidden", $("targetHours").value !== "custom");
  renderBreaks();
  saveActive();
  render();
}

function renderBreaks() {
  const list = $("breakList");
  list.replaceChildren();
  for (const item of activeDay.breaks) {
    const row = document.createElement("li");
    row.className = "break-item";
    const label = document.createElement("span");
    label.textContent = `${item.label} · ${item.minutes} min`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-break";
    remove.dataset.removeBreak = item.id;
    remove.setAttribute("aria-label", `Remove ${item.label}`);
    remove.textContent = "Remove";
    row.append(label, remove);
    list.append(row);
  }
}

function render() {
  if (!activeDay) return;
  const today = todayISO();
  if (today !== viewDate) {
    // The popup stayed open past midnight: Live now refers to the new day.
    viewDate = today;
    if (kekaFetchResult?.date !== viewDate) kekaFetchResult = null;
  }
  $("liveClock").textContent = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit", minute: "2-digit", second: "2-digit"
  }).format(new Date());
  renderKekaView();
  if (activeMode === "custom") renderCustomView();
}

function renderCustomView() {
  const result = calculate(activeDay, repository.settings());
  const fmt = formatDuration;
  $("elapsedValue").textContent = fmt(result.netSec);
  $("remainingValue").textContent = fmt(result.remainingSec);
  $("exitLabel").textContent = result.completed ? "Clock-out" : "Estimated exit";
  const exitMinute = result.completed ? result.endMin : result.estimatedExitMin;
  $("exitValue").textContent = exitMinute === null ? "—" : formatClock(exitMinute, activeDay.date);
  $("elapsedHint").textContent = result.hasStart
    ? `${fmt(result.rawElapsedSec)} elapsed · ${fmt(result.breakMin * 60)} break`
    : "Enter a start time";
  $("remainingHint").textContent = !result.hasStart
    ? "Until your target"
    : result.remainingSec === 0 ? "Target reached" : `${fmt(result.targetSec, true)} target`;
  $("exitHint").textContent = result.completed
    ? "Recorded end time"
    : result.hasStart ? (result.breakMin ? "Includes logged breaks" : "Assumes no breaks") : "Enter a start time";
  $("breakTotal").textContent = fmt(totalBreakMinutes(activeDay) * 60, true);

  const percent = Math.round(result.percent);
  $("progressPercent").textContent = `${percent}%`;
  $("progressFill").style.width = `${result.percent}%`;
  $("progressBar").setAttribute("aria-valuenow", String(percent));

  $("leaveNowTitle").textContent = result.completed ? "Recorded shift result" : "If you leave now";
  if (!result.hasStart) {
    $("leaveNowDelta").textContent = `${fmt(result.targetSec, true)} short`;
    $("leaveNowMessage").textContent = "Enter a start time to see your projection.";
  } else if (result.deltaSec < 0) {
    $("leaveNowDelta").textContent = `${fmt(Math.abs(result.deltaSec), true)} short`;
    $("leaveNowMessage").textContent = `You are ${fmt(Math.abs(result.deltaSec))} below your work target.`;
  } else {
    $("leaveNowDelta").textContent = result.deltaSec === 0 ? "Target complete" : `${fmt(result.deltaSec, true)} extra`;
    $("leaveNowMessage").textContent = result.deltaSec === 0
      ? "Your required work target is complete."
      : `You have ${fmt(result.deltaSec)} extra work time.`;
  }
}

// The Live tab always uses today's target from Custom, whichever date Custom is showing.
function liveTargetMinutes() {
  const day = activeDay && activeDate === viewDate
    ? activeDay
    : repository.getDay(viewDate) || { target: repository.settings().target || "8", customHours: 8, customMinutes: 0, halfDay: "full" };
  return targetMinutes(day);
}

function currentKekaSummary() {
  const record = kekaFetchResult?.date === viewDate && !kekaFetchResult.error ? kekaFetchResult : null;
  return record ? summarizeAttendance(record) : null;
}

function renderKekaView() {
  const summary = currentKekaSummary();
  $("kekaClockInValue").textContent = summary ? clockText(summary.clockInSec, viewDate) : "—";
  $("kekaClockOutValue").textContent = summary && !summary.clockedIn && summary.clockOutSec !== null
    ? clockText(summary.clockOutSec, viewDate)
    : "—";
  if (activeMode !== "view") return;

  const fmt = formatDuration;
  const targetMin = liveTargetMinutes();
  const targetLabel = `${fmt(targetMin * 60, true)} target`;
  if (!summary) {
    $("elapsedValue").textContent = "--:--:--";
    $("remainingValue").textContent = "--:--:--";
    $("exitLabel").textContent = "Estimated exit";
    $("exitValue").textContent = "—";
    $("elapsedHint").textContent = "Waiting for Keka clock-in";
    $("remainingHint").textContent = targetLabel;
    $("exitHint").textContent = "Based on Keka attendance";
    return;
  }

  const workedSec = summary.workedSec;
  const remainingSec = workedSec === null ? null : Math.max(0, targetMin * 60 - workedSec);
  const breakSec = summary.breakSec;
  $("elapsedValue").textContent = workedSec === null ? "--:--:--" : fmt(workedSec);
  $("remainingValue").textContent = remainingSec === null ? "--:--:--" : fmt(remainingSec);
  $("elapsedHint").textContent = breakSec === null
    ? "Since clock-in · break punches unavailable"
    : breakSec > 0 ? `${fmt(breakSec, true)} break taken` : "No breaks taken";
  $("remainingHint").textContent = remainingSec === 0 ? "Target reached" : targetLabel;

  if (summary.clockedIn) {
    $("exitLabel").textContent = "Estimated exit";
    $("exitValue").textContent = exitText(estimatedExitMinute(summary, targetMin), viewDate);
    $("exitHint").textContent = breakSec === null
      ? "Breaks unavailable"
      : breakSec > 0 ? `Includes ${fmt(breakSec, true)} break` : "Assumes no breaks";
  } else {
    $("exitLabel").textContent = "Clocked out";
    $("exitValue").textContent = summary.clockOutSec === null ? "—" : clockText(summary.clockOutSec, viewDate);
    $("exitHint").textContent = remainingSec === null
      ? "From Keka attendance"
      : remainingSec > 0 ? `${fmt(remainingSec, true)} short of target` : "Target complete";
  }
}

function showKekaStatus(message) {
  $("kekaStatus").textContent = message;
}

function attendanceStatus(record) {
  const summary = summarizeAttendance(record);
  if (!summary) return "Keka returned an invalid clock-in time. Refresh and try again.";
  const updated = Number.isFinite(record.fetchedAt)
    ? ` · updated ${new Date(record.fetchedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    : "";
  return `${summary.clockedIn ? "Clocked in" : "Clocked out"} on Keka${updated}`;
}

function getExtensionApi() {
  const api = globalThis.chrome;
  return api?.storage?.local && api?.permissions && api?.runtime?.sendMessage ? api : null;
}

function withTimeout(promise, timeoutMs, message) {
  let timeout;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timeout = window.setTimeout(() => reject(new Error(message)), timeoutMs);
    })
  ]).finally(() => window.clearTimeout(timeout));
}

function restoreKekaResult(result) {
  kekaFetchResult = result?.date === viewDate ? result : null;
  if (kekaFetchResult?.error) showKekaStatus(kekaFetchResult.error);
  else if (kekaFetchResult?.clockIn) showKekaStatus(attendanceStatus(kekaFetchResult));
  render();
}

async function restoreKekaFetch() {
  const api = getExtensionApi();
  if (!api) {
    showKekaStatus("Open Work Hour Calculator from Chrome's Extensions menu to connect to Keka.");
    return;
  }
  try {
    const { lastKekaClockInFetch } = await api.storage.local.get("lastKekaClockInFetch");
    restoreKekaResult(lastKekaClockInFetch);
    if (await api.permissions.contains(KEKA_PERMISSION)) {
      // Refresh quietly from an open Keka tab; only the button opens a new tab.
      await fetchKekaClockIn({ requestPermission: false, openTab: false });
    } else if (!kekaFetchResult) {
      showKekaStatus("Connect to Keka to fetch attendance automatically.");
    }
  } catch (error) {
    console.error("Could not restore the Keka clock-in:", error);
    showKekaStatus("Could not load the saved Keka result.");
  }
}

function fetchKekaClockIn(options) {
  if (kekaFetchPromise) return kekaFetchPromise;
  kekaFetchPromise = performKekaFetch(options).finally(() => {
    kekaFetchPromise = null;
  });
  return kekaFetchPromise;
}

async function performKekaFetch({ requestPermission, openTab }) {
  const button = $("fetchKekaBtn");
  const requestedDate = viewDate;
  const hadResult = Boolean(kekaFetchResult && !kekaFetchResult.error);
  button.disabled = true;
  button.textContent = "Refreshing…";
  if (openTab) showKekaStatus("Opening Keka attendance and reading today's punches…");
  else if (!hadResult) showKekaStatus("Checking Keka for today's attendance…");
  try {
    const api = getExtensionApi();
    if (!api) {
      showKekaStatus("Open Work Hour Calculator from Chrome's Extensions menu to connect to Keka.");
      return;
    }
    const permitted = requestPermission
      ? await api.permissions.request(KEKA_PERMISSION)
      : await api.permissions.contains(KEKA_PERMISSION);
    if (!permitted) {
      showKekaStatus("Keka access was not allowed. Grant access to fetch here, or use Custom.");
      return;
    }
    const result = await withTimeout(api.runtime.sendMessage({
      type: "fetch-keka-clock-in",
      date: requestedDate,
      openTab
    }), 45000, "Keka is taking too long to respond. Keep its Attendance Logs page open and try again.");
    if (result?.ok) {
      restoreKekaResult(result);
      if (result.warning) showKekaStatus(result.warning);
    } else if (result?.skipped) {
      if (kekaFetchResult?.error) showKekaStatus(kekaFetchResult.error);
      else if (kekaFetchResult) showKekaStatus(attendanceStatus(kekaFetchResult));
      else showKekaStatus("Open Keka in a tab, or click Connect / refresh Keka.");
    } else if (result?.kept && hadResult) {
      showKekaStatus(`${result.error} Showing the last reading.`);
    } else {
      restoreKekaResult(result || { date: requestedDate, error: "Could not read the Keka attendance page." });
    }
  } catch (error) {
    console.error("Could not fetch the Keka attendance:", error);
    showKekaStatus(error instanceof Error ? error.message : "Could not connect to Keka. Open its attendance page and try again.");
  } finally {
    button.disabled = false;
    button.textContent = "Connect / refresh Keka";
  }
}

function setActiveTab(tab) {
  const viewSelected = tab === "view";
  activeMode = viewSelected ? "view" : "custom";
  $("viewTab").classList.toggle("active", viewSelected);
  $("viewTab").setAttribute("aria-selected", String(viewSelected));
  $("viewTab").tabIndex = viewSelected ? 0 : -1;
  $("customTab").classList.toggle("active", !viewSelected);
  $("customTab").setAttribute("aria-selected", String(!viewSelected));
  $("customTab").tabIndex = viewSelected ? -1 : 0;
  $("viewPanel").hidden = !viewSelected;
  $("customPanel").hidden = viewSelected;
  render();
}

function updateDay() {
  saveActive();
  render();
}

function addBreak(minutes, label) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    showNotice("Breaks must be between 1 and 1,440 minutes.");
    return;
  }
  activeDay.breaks.push({ id: repository.newId(), minutes, label });
  renderBreaks();
  updateDay();
}

function bindEvents() {
  $("viewTab").addEventListener("click", () => setActiveTab("view"));
  $("customTab").addEventListener("click", () => setActiveTab("custom"));
  $("viewTab").parentElement.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const target = event.key === "Home"
      ? "view"
      : event.key === "End"
        ? "custom"
        : $("viewTab").getAttribute("aria-selected") === "true" ? "custom" : "view";
    setActiveTab(target);
    $(`${target}Tab`).focus();
  });
  $("workDate").addEventListener("change", () => {
    loadDate($("workDate").value);
  });
  ["startTime", "endTime", "targetHours", "halfDay", "customHours", "customMinutes"].forEach(id => {
    $(id).addEventListener("change", () => {
      let settingsSaved = true;
      if (id === "targetHours") {
        $("customTargetWrap").classList.toggle("hidden", $("targetHours").value !== "custom");
        settingsSaved = repository.updateSettings({ target: $("targetHours").value });
      }
      if (id === "customHours") $("customHours").value = String(clampInteger($("customHours").value, 0, 24, 8));
      if (id === "customMinutes") $("customMinutes").value = String(clampInteger($("customMinutes").value, 0, 59, 0));
      const daySaved = saveActive();
      if (!settingsSaved) showNotice("Could not save your default target.");
      else if (daySaved) showNotice("");
      render();
    });
  });

  $("startNowBtn").addEventListener("click", () => {
    $("startTime").value = currentTimeInput();
    $("endTime").value = "";
    updateDay();
  });
  $("endNowBtn").addEventListener("click", () => {
    if (!$("startTime").value) {
      showNotice("Enter a start time first.");
      return;
    }
    $("endTime").value = currentTimeInput();
    updateDay();
  });
  $("fetchKekaBtn").addEventListener("click", () => fetchKekaClockIn({ requestPermission: true, openTab: true }));
  const api = getExtensionApi();
  api?.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName === "local" && changes.lastKekaClockInFetch) {
      restoreKekaResult(changes.lastKekaClockInFetch.newValue);
    }
  });

  document.querySelectorAll("[data-break]").forEach(button => {
    button.addEventListener("click", () => {
      const minutes = Number(button.dataset.break);
      addBreak(minutes, `${minutes}-minute break`);
    });
  });
  $("customBreakForm").addEventListener("submit", event => {
    event.preventDefault();
    const input = $("customBreakMinutes");
    const minutes = Number(input.value);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      showNotice("Enter a break between 1 and 1,440 minutes.");
      return;
    }
    addBreak(minutes, `${minutes}-minute custom break`);
    input.value = "";
  });
  $("breakList").addEventListener("click", event => {
    const button = event.target.closest("button[data-remove-break]");
    if (!button) return;
    activeDay.breaks = activeDay.breaks.filter(item => item.id !== button.dataset.removeBreak);
    renderBreaks();
    updateDay();
  });
  window.addEventListener("pagehide", saveActive);
}

function init() {
  bindEvents();
  loadDate(activeDate);
  restoreKekaFetch();
  tickHandle = window.setInterval(render, 1000);
  window.addEventListener("pagehide", () => window.clearInterval(tickHandle));
}

document.addEventListener("DOMContentLoaded", init);
