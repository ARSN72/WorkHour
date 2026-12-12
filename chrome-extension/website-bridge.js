// Runs on the Work Hour Calculator website (and local previews of it).
// Passes the extension's latest Keka reading to the page; the page never gets access to Keka itself.
(() => {
  const FROM_EXTENSION = "work-hour-extension";
  const FROM_PAGE = "work-hour-page";

  function shareable(record) {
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

  function send(record) {
    window.postMessage({ source: FROM_EXTENSION, type: "keka-attendance", record: shareable(record) }, location.origin);
  }

  async function sendLatest() {
    try {
      const { lastKekaClockInFetch } = await chrome.storage.local.get("lastKekaClockInFetch");
      send(lastKekaClockInFetch);
    } catch {
      // The extension was reloaded or removed; this page keeps its own calculator.
    }
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (event.data?.source === FROM_PAGE && event.data.type === "request-keka-attendance") sendLatest();
  });

  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && changes.lastKekaClockInFetch) sendLatest();
    });
  } catch {}

  sendLatest();
})();
