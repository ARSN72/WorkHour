import { summarizeAttendance, estimatedExitMinute } from "./js/modules/keka.js";

const KEKA_ORIGIN = "https://walkover.keka.com";
const KEKA_ATTENDANCE_URL = `${KEKA_ORIGIN}/#/me/attendance/logs`;
const KEKA_PERMISSION = { origins: [`${KEKA_ORIGIN}/*`] };
const AUTO_FETCH_DELAY_MS = 1200;
const BADGE_ALARM = "attendance-badge-toggle";
const DEFAULT_TARGET_MINUTES = 480;
const activeTabFetches = new Map();
let showEstimatedExit = false;

function localDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function policyTarget(record, policy) {
  return policy?.date === record?.date && Number.isFinite(policy?.targetMinutes)
    ? Math.max(0, policy.targetMinutes)
    : DEFAULT_TARGET_MINUTES;
}

function badgeEstimate(record, policy) {
  const summary = summarizeAttendance(record);
  if (!summary?.clockedIn) return null;
  return estimatedExitMinute(summary, policyTarget(record, policy));
}

function minuteOfDay(totalMinutes) {
  // Round up so an estimate never suggests leaving before the target is met.
  return ((Math.ceil(totalMinutes - 1e-9) % 1440) + 1440) % 1440;
}

function formatBadgeTime(totalMinutes) {
  const minute = minuteOfDay(totalMinutes);
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

function formatTitleTime(totalMinutes) {
  const minute = minuteOfDay(totalMinutes);
  const date = new Date();
  date.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

async function clearBadge() {
  await chrome.alarms.clear(BADGE_ALARM);
  await chrome.action.setBadgeText({ text: "" });
  await chrome.action.setTitle({ title: "Work Hour Calculator" });
}

async function updateActionBadge(record, policy) {
  const summary = record?.date === localDateKey() ? summarizeAttendance(record) : null;
  if (!summary) {
    await clearBadge();
    return;
  }

  if (summary.clockedIn) {
    const estimatedExit = estimatedExitMinute(summary, policyTarget(record, policy));
    showEstimatedExit = false;
    await chrome.action.setBadgeBackgroundColor({ color: "#198754" });
    await chrome.action.setBadgeText({ text: "IN" });
    await chrome.action.setTitle({
      title: estimatedExit === null
        ? "Clocked in"
        : `Clocked in · estimated exit ${formatTitleTime(estimatedExit)}`
    });
    if (estimatedExit === null) await chrome.alarms.clear(BADGE_ALARM);
    else await chrome.alarms.create(BADGE_ALARM, { periodInMinutes: 0.5 });
    return;
  }

  await chrome.alarms.clear(BADGE_ALARM);
  await chrome.action.setBadgeBackgroundColor({ color: "#d93025" });
  await chrome.action.setBadgeText({ text: "OUT" });
  await chrome.action.setTitle({
    title: summary.clockOutSec === null
      ? "Clocked out"
      : `Clocked out at ${formatTitleTime(Math.floor(summary.clockOutSec / 60))}`
  });
}

async function refreshActionBadge() {
  const { lastKekaClockInFetch, liveWorkPolicy } = await chrome.storage.local.get([
    "lastKekaClockInFetch",
    "liveWorkPolicy"
  ]);
  await updateActionBadge(lastKekaClockInFetch, liveWorkPolicy);
}

// Shares the latest successful Keka reading with the Work Hour Calculator desktop app, if it is running.
// The app listens only on this computer (127.0.0.1); when it is closed the request simply fails.
const DESKTOP_ENDPOINT = "http://127.0.0.1:47615/api/keka-attendance";
const DESKTOP_SYNC_ALARM = "desktop-sync";

function shareableRecord(record) {
  if (!record || record.error || !record.clockIn || typeof record.clockedIn !== "boolean") return null;
  return {
    date: record.date,
    clockIn: record.clockIn,
    clockOut: record.clockOut || "",
    clockedIn: record.clockedIn,
    punches: Array.isArray(record.punches) ? record.punches : [],
    fetchedAt: record.fetchedAt,
    workedSeconds: record.workedSeconds,
    breakSeconds: record.breakSeconds
  };
}

async function shareWithDesktopApp() {
  const { lastKekaClockInFetch } = await chrome.storage.local.get("lastKekaClockInFetch");
  const record = shareableRecord(lastKekaClockInFetch);
  if (!record || record.date !== localDateKey()) return;
  try {
    await fetch(DESKTOP_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Work-Hour-Extension": "1" },
      body: JSON.stringify(record),
      cache: "no-store"
    });
  } catch {
    // Desktop app not running.
  }
}

async function ensureDesktopSyncAlarm() {
  // Re-creating an alarm resets its timer, so only create it when missing.
  if (!await chrome.alarms.get(DESKTOP_SYNC_ALARM)) {
    await chrome.alarms.create(DESKTOP_SYNC_ALARM, { periodInMinutes: 5 });
  }
}

ensureDesktopSyncAlarm().catch(error => console.error("Could not schedule desktop app sync:", error));

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === DESKTOP_SYNC_ALARM) {
    shareWithDesktopApp().catch(error => console.error("Could not share attendance with the desktop app:", error));
  }
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== BADGE_ALARM) return;
  chrome.storage.local.get(["lastKekaClockInFetch", "liveWorkPolicy"]).then(async values => {
    const record = values.lastKekaClockInFetch;
    const estimate = record?.date === localDateKey() ? badgeEstimate(record, values.liveWorkPolicy) : null;
    if (estimate === null) {
      await updateActionBadge(record, values.liveWorkPolicy);
      return;
    }
    showEstimatedExit = !showEstimatedExit;
    await chrome.action.setBadgeText({
      text: showEstimatedExit ? formatBadgeTime(estimate) : "IN"
    });
  }).catch(error => console.error("Could not update the attendance toolbar badge:", error));
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || (!changes.lastKekaClockInFetch && !changes.liveWorkPolicy)) return;
  refreshActionBadge().catch(error => console.error("Could not refresh the attendance toolbar badge:", error));
  if (changes.lastKekaClockInFetch) {
    shareWithDesktopApp().catch(error => console.error("Could not share attendance with the desktop app:", error));
  }
});

chrome.runtime.onStartup.addListener(() => {
  shareWithDesktopApp().catch(error => console.error("Could not share attendance with the desktop app:", error));
  refreshActionBadge().catch(error => console.error("Could not restore the attendance toolbar badge:", error));
});

chrome.runtime.onInstalled.addListener(() => {
  shareWithDesktopApp().catch(error => console.error("Could not share attendance with the desktop app:", error));
  refreshActionBadge().catch(error => console.error("Could not initialize the attendance toolbar badge:", error));
});

refreshActionBadge().catch(error => console.error("Could not initialize the attendance toolbar badge:", error));

function withTimeout(promise, timeoutMs, message) {
  let timeout;
  return Promise.race([
    promise,
    new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
    })
  ]).finally(() => clearTimeout(timeout));
}

function waitForTab(tabId, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const cleanup = () => {
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
    const finish = (error, tab) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (error) reject(error);
      else resolve(tab);
    };
    const onUpdated = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") finish(null, tab);
    };
    const timeout = setTimeout(() => finish(
      new Error("Keka did not finish loading. Open Keka, sign in, and try again."),
      null
    ), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then(tab => {
      if (tab.status === "complete") finish(null, tab);
    }).catch(error => finish(error, null));
  });
}

async function getAttendanceTab(allowCreate) {
  const tabs = await chrome.tabs.query({ url: `${KEKA_ORIGIN}/*` });
  // Any signed-in Keka page can call the attendance API; prefer the attendance logs page.
  const existing = tabs.find(tab => /\/#\/me\/attendance\/logs/i.test(tab.url || "")) || tabs[0];
  if (existing) return waitForTab(existing.id);
  if (!allowCreate) return null;
  const created = await chrome.tabs.create({ url: KEKA_ATTENDANCE_URL, active: false });
  return waitForTab(created.id);
}

async function fetchAttendanceFromTab(tabId, date, startupDelayMs = 0) {
  if (!await chrome.permissions.contains({ ...KEKA_PERMISSION, permissions: ["scripting"] })) {
    throw new Error("Allow access to walkover.keka.com to read your attendance.");
  }
  if (activeTabFetches.has(tabId)) return activeTabFetches.get(tabId);
  const fetchPromise = (async () => {
    const [result] = await withTimeout(chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: fetchKekaClockInFromPage,
      args: [date, startupDelayMs]
    }), 22000, "Keka's attendance API took too long to respond. Refresh Keka and try again.");
    if (result?.result?.clockIn && typeof result.result.clockedIn === "boolean") return result.result;
    throw new Error(result?.result?.error || "Keka returned no clock-in for today.");
  })().finally(() => activeTabFetches.delete(tabId));
  activeTabFetches.set(tabId, fetchPromise);
  return fetchPromise;
}

async function saveSuccess(date, attendance) {
  const record = { ...attendance, date, fetchedAt: Date.now(), error: "" };
  await chrome.storage.local.set({ lastKekaClockInFetch: record });
  return record;
}

// A failed refresh never replaces attendance that was already read successfully today.
async function saveFailure(date, message) {
  const { lastKekaClockInFetch: previous } = await chrome.storage.local.get("lastKekaClockInFetch");
  if (previous?.date === date && !previous.error && previous.clockIn) return { kept: true };
  await chrome.storage.local.set({
    lastKekaClockInFetch: { date, clockIn: "", fetchedAt: Date.now(), error: message }
  });
  return { kept: false };
}

function scheduleAutomaticAttendanceFetch(tabId) {
  (async () => {
    const date = localDateKey();
    let lastError;
    for (const delay of [AUTO_FETCH_DELAY_MS, 1500, 3000]) {
      try {
        const attendance = await fetchAttendanceFromTab(tabId, date, delay);
        await saveSuccess(date, attendance);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    try {
      await saveFailure(date, lastError instanceof Error ? lastError.message : "Could not read Keka attendance.");
    } catch (storageError) {
      console.error("Could not save the Keka attendance error:", storageError);
    }
  })().catch(error => console.error("Could not automatically refresh Keka attendance:", error));
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = tab.url || changeInfo.url || "";
  if (!url.startsWith(`${KEKA_ORIGIN}/`)) return;
  if (changeInfo.status === "complete" || changeInfo.url && tab.status === "complete") {
    scheduleAutomaticAttendanceFetch(tabId);
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  activeTabFetches.delete(tabId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "fetch-keka-clock-in" || !/^\d{4}-\d{2}-\d{2}$/.test(message.date || "")) return false;
  (async () => {
    try {
      const attendance = await withTimeout((async () => {
        const tab = await getAttendanceTab(message.openTab !== false);
        return tab ? fetchAttendanceFromTab(tab.id, message.date) : null;
      })(), 38000, "Keka did not respond in time. Keep Keka open, then try refreshing again.");
      if (!attendance) {
        // Popup opened without a Keka tab: keep the saved result and do not open a tab.
        sendResponse({ ok: false, skipped: true, date: message.date, error: "" });
        return;
      }
      let result;
      try {
        result = await saveSuccess(message.date, attendance);
      } catch (error) {
        console.error("Could not save the fetched Keka attendance:", error);
        result = {
          ...attendance, date: message.date, fetchedAt: Date.now(), error: "",
          warning: "Attendance was read from Keka but could not be saved locally."
        };
      }
      sendResponse({ ok: true, ...result });
    } catch (error) {
      const text = error instanceof Error ? error.message : "Could not read the Keka attendance page.";
      let kept = false;
      try {
        kept = (await saveFailure(message.date, text)).kept;
      } catch (storageError) {
        console.error("Could not save the Keka fetch error:", storageError);
      }
      sendResponse({ ok: false, kept, date: message.date, clockIn: "", fetchedAt: Date.now(), error: text });
    }
  })();
  return true;
});

// Runs inside the Keka page (MAIN world), so it must stay self-contained.
async function fetchKekaClockInFromPage(dateKey, startupDelayMs = 0) {
  if (startupDelayMs > 0) await new Promise(resolve => setTimeout(resolve, startupDelayMs));
  const endpoint = `${location.origin}/k/attendance/api/mytime/attendance/attendancedayrequests`;
  const jwtPattern = /(?:^|[\s"'])(?:Bearer\s+)?([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)(?:$|[\s"'])/i;
  const candidates = [];
  const addCandidate = (key, value, depth = 0) => {
    if (depth > 4 || value === null || value === undefined) return;
    if (typeof value === "string") {
      const match = value.match(jwtPattern);
      if (!match) return;
      const token = match[1];
      let expiresAt = 0;
      try {
        const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
        expiresAt = Number(payload.exp) || 0;
      } catch {
        return;
      }
      if (expiresAt > Date.now() / 1000) {
        const priority = /access.?token/i.test(key) ? 2 : /auth.?token|^token$/i.test(key) ? 1 : 0;
        candidates.push({ key, token, priority });
      }
      return;
    }
    if (typeof value === "object") {
      for (const [nestedKey, nestedValue] of Object.entries(value)) {
        addCandidate(`${key}.${nestedKey}`, nestedValue, depth + 1);
      }
    }
  };
  for (const storeName of ["localStorage", "sessionStorage"]) {
    try {
      const store = window[storeName];
      for (let index = 0; index < store.length; index += 1) {
        const key = store.key(index);
        const value = store.getItem(key);
        addCandidate(key, value);
        try {
          addCandidate(key, JSON.parse(value));
        } catch {}
      }
    } catch {
      // Some browser privacy modes can block access to a web storage area.
    }
  }
  candidates.sort((a, b) => b.priority - a.priority);

  let response;
  const accessTokens = [...new Set(candidates.slice(0, 5).map(candidate => candidate.token))];
  const authOptions = accessTokens.length ? [...accessTokens, null] : [null];
  for (const token of authOptions) {
    const headers = { accept: "application/json, text/plain, */*" };
    if (token) headers.authorization = `Bearer ${token}`;
    try {
      response = await fetch(endpoint, {
        method: "GET",
        credentials: "include",
        headers,
        cache: "no-store"
      });
    } catch {
      return { error: "Could not reach Keka attendance. Check your connection and sign in to Keka again." };
    }
    if (response.status !== 401 && response.status !== 403) break;
  }
  if (response.status === 401 || response.status === 403) {
    return { error: "Keka rejected the current session. Sign in to Keka again, then refresh attendance." };
  }
  if (!response.ok) {
    return { error: `Keka attendance request failed (HTTP ${response.status}). Refresh Keka and try again.` };
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { error: "Keka returned an unreadable attendance response. Refresh the Keka page and try again." };
  }
  if (payload?.success === false || payload?.succeeded === false) {
    return { error: "Keka did not return attendance data. Sign in to Keka again and retry." };
  }

  const pad = value => String(value).padStart(2, "0");
  const localKey = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const secondsOf = date => date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
  const normalizeKey = key => String(key).replace(/[_\-\s]/g, "").toLowerCase();

  // Reads one timestamp: { date: "YYYY-MM-DD", or "" when the value has no date; seconds after local midnight }.
  const parseMoment = value => {
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value < 1e9) return null;
      const date = new Date(value > 1e11 ? value : value * 1000);
      return Number.isNaN(date.getTime()) ? null : { date: localKey(date), seconds: secondsOf(date) };
    }
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}/.test(text)) {
      // ISO date-time: the browser applies any Z or ±hh:mm offset and treats a bare value as local time.
      // .NET can send up to 7 fractional digits; keep 3 so the value always parses.
      const iso = text.replace(" ", "T").replace(/(\.\d{3})\d+/, "$1");
      const date = new Date(iso);
      return Number.isNaN(date.getTime()) ? null : { date: localKey(date), seconds: secondsOf(date) };
    }
    const clock = text.match(/^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?(?:\.\d+)?\s*(?:([ap])\.?\s*m\.?)?$/i);
    if (clock) {
      let hours = Number(clock[1]);
      if (clock[4]) {
        if (hours < 1 || hours > 12) return null;
        hours = hours % 12 + (clock[4].toLowerCase() === "p" ? 12 : 0);
      } else if (hours > 23) {
        return null;
      }
      return { date: "", seconds: hours * 3600 + Number(clock[2]) * 60 + Number(clock[3] || 0) };
    }
    if (/\d{1,2}:\d{2}/.test(text) && /\d{4}/.test(text)) {
      const date = new Date(text);
      return Number.isNaN(date.getTime()) ? null : { date: localKey(date), seconds: secondsOf(date) };
    }
    return null;
  };

  const parseDateValue = value => {
    if (typeof value !== "string" && typeof value !== "number") return "";
    const text = String(value).trim();
    // A plain date, or a date at midnight with no offset, names the calendar day directly.
    const plain = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ]00:00(?::00(?:\.0+)?)?)?$/);
    if (plain) return `${plain[1]}-${plain[2]}-${plain[3]}`;
    return parseMoment(value)?.date || "";
  };

  const DATE_KEYS = /^(date|day|attendancedate|punchdate|logdate|workdate|shiftdate)$/;
  const DIRECTION_KEYS = ["punchstatus", "direction", "punchtype", "type", "eventtype",
    "attendanceevent", "status", "originalpunchstatus"];
  const NUMERIC_DIRECTION_KEYS = ["punchstatus", "direction", "punchtype", "originalpunchstatus"];
  const IN_WORDS = /^(in|clockin|punchin|checkin|firstin|entryin)$/;
  const OUT_WORDS = /^(out|clockout|punchout|checkout|lastout|entryout|break)$/;
  const IN_KEY = /(clockin|punchin|checkin|firstin|intime)/;
  const OUT_KEY = /(clockout|punchout|checkout|lastout|outtime)/;
  const TIME_KEYS = ["actualtimestamp", "timestamp", "punchtimestamp", "punchtime", "actualtime",
    "time", "punch", "logtime", "datetime", "entry"];
  const IGNORED_TIME_KEY = /(created|modified|updated|requested|approved|deleted|expir|server)/;

  const scalarFields = object => Object.entries(object || {})
    .filter(([, value]) => value === null || typeof value !== "object")
    .map(([key, value]) => ({ key: normalizeKey(key), value }));

  const dateOf = object => {
    for (const field of scalarFields(object)) {
      if (DATE_KEYS.test(field.key)) {
        const date = parseDateValue(field.value);
        if (date) return date;
      }
    }
    return "";
  };

  const directionOf = fields => {
    for (const name of DIRECTION_KEYS) {
      const field = fields.find(item => item.key === name);
      if (!field || field.value === null || field.value === "") continue;
      if (typeof field.value === "number") {
        if (NUMERIC_DIRECTION_KEYS.includes(name)) return { numeric: field.value };
        continue;
      }
      const word = String(field.value).toLowerCase().replace(/[^a-z]/g, "");
      if (IN_WORDS.test(word)) return { type: "in" };
      if (OUT_WORDS.test(word)) return { type: "out" };
    }
    return {};
  };

  // Each element of a time-entry list is one punch, or one in/out pair.
  const readEntry = (entry, inheritedDate, depth = 0) => {
    if (depth > 1 || !entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const fields = scalarFields(entry);
    const entryDate = dateOf(entry) || inheritedDate;
    const found = [];
    const keep = (moment, details) => {
      if (!moment) return;
      const date = moment.date || entryDate;
      if (date && date !== dateKey) return; // another day's punch
      found.push({ seconds: moment.seconds, ...details });
    };

    const pairFields = fields.filter(field => !IGNORED_TIME_KEY.test(field.key)
      && (IN_KEY.test(field.key) || OUT_KEY.test(field.key)) && parseMoment(field.value));
    if (pairFields.length) {
      for (const field of pairFields) {
        keep(parseMoment(field.value), { type: OUT_KEY.test(field.key) ? "out" : "in", explicit: true });
      }
      return found;
    }

    let timeField = null;
    for (const name of TIME_KEYS) {
      timeField = fields.find(field => field.key === name && parseMoment(field.value));
      if (timeField) break;
    }
    if (!timeField) {
      timeField = fields.find(field => /(timestamp|time)$/.test(field.key)
        && !IGNORED_TIME_KEY.test(field.key) && parseMoment(field.value));
    }
    if (timeField) {
      const direction = directionOf(fields);
      keep(parseMoment(timeField.value), {
        type: direction.type || null,
        explicit: Boolean(direction.type),
        numeric: direction.numeric
      });
      return found;
    }

    // One level of nesting, for example { punch: { timestamp, punchStatus } }.
    for (const child of Object.values(entry)) {
      if (child && typeof child === "object" && !Array.isArray(child)) {
        found.push(...readEntry(child, entryDate, depth + 1));
      }
    }
    return found;
  };

  const punches = [];
  const walk = (value, inheritedDate = "", key = "", depth = 0) => {
    if (depth > 10 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      const name = normalizeKey(key);
      if (name.includes("timeentr") || name.includes("punch")) {
        for (const item of value) punches.push(...readEntry(item, inheritedDate));
        return;
      }
      for (const item of value) walk(item, inheritedDate, key, depth + 1);
      return;
    }
    if (typeof value !== "object") return;
    const ownDate = dateOf(value) || inheritedDate;
    for (const [childKey, child] of Object.entries(value)) walk(child, ownDate, childKey, depth + 1);
  };
  walk(payload);

  // The same punch can appear in more than one list; keep one copy, preferring a known direction.
  const unique = [];
  for (const punch of punches.sort((a, b) => a.seconds - b.seconds)) {
    const existing = unique.find(item => item.seconds === punch.seconds);
    if (!existing) unique.push(punch);
    else if (!existing.type && punch.type) Object.assign(existing, punch);
  }

  // Numeric punch status (0 = in, 1 = out) is used only when every punch has one and the day starts with 0.
  const hasWordDirections = unique.some(punch => punch.explicit);
  const useNumeric = !hasWordDirections && unique.length > 0
    && unique.every(punch => punch.numeric === 0 || punch.numeric === 1)
    && unique[0].numeric === 0;

  let nextType = "in";
  let clockedIn = false;
  let firstClockIn = null;
  let lastClockOut = null;
  let hasExplicitPunchTypes = false;
  const ordered = [];
  for (const punch of unique) {
    let type = punch.type || (useNumeric ? (punch.numeric === 0 ? "in" : "out") : null);
    if (type) hasExplicitPunchTypes = true;
    else type = nextType;
    if (type === "in") {
      if (firstClockIn === null) firstClockIn = punch.seconds;
      clockedIn = true;
      nextType = "out";
    } else {
      if (firstClockIn !== null) lastClockOut = punch.seconds;
      clockedIn = false;
      nextType = "in";
    }
    ordered.push({ seconds: punch.seconds, type });
  }
  if (firstClockIn === null) return { error: "Keka responded, but no clock-in was present in today's attendance data." };

  const toClock = seconds => `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds % 3600 / 60))}`;
  return {
    clockIn: toClock(firstClockIn),
    clockOut: !clockedIn && lastClockOut !== null ? toClock(lastClockOut) : "",
    punches: ordered,
    punchCount: ordered.length,
    hasExplicitPunchTypes,
    clockedIn
  };
}
