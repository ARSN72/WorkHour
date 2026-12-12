// Receives the latest Keka reading shared by the Work Hour Calculator Chrome extension.
// In the desktop app it comes from the app itself; in Chrome it comes from the extension's page script.
// The callback gets the record, or null when nothing is shared.
const FROM_EXTENSION = "work-hour-extension";
const FROM_PAGE = "work-hour-page";

export function subscribeKekaAttendance(callback) {
  const desktop = window.desktopWidget;
  if (desktop?.getKekaAttendance) {
    desktop.getKekaAttendance()
      .then(record => callback(record || null))
      .catch(error => console.error("Could not read Keka attendance from the desktop app:", error));
    desktop.onKekaAttendance?.(record => callback(record || null));
    return;
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (data?.source !== FROM_EXTENSION || data.type !== "keka-attendance") return;
    callback(data.record && typeof data.record === "object" ? data.record : null);
  });
  // Ask in case the extension's script loaded before this one.
  window.postMessage({ source: FROM_PAGE, type: "request-keka-attendance" }, location.origin);
}
