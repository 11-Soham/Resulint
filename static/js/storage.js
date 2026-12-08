/**
 * localStorage history and sessionStorage handoff. No resume text is stored:
 * the report keeps findings, scores and short evidence quotes only.
 */

export const HISTORY_KEY = "resulint.history.v1";
export const PENDING_KEY = "resulint.pending.v1";
export const MAX_HISTORY = 30;

export class StorageError extends Error {
  constructor(message, { code = "storage_error" } = {}) {
    super(message);
    this.name = "StorageError";
    this.code = code;
  }
}

function isReport(value) {
  return Boolean(
    value &&
    typeof value === "object" &&
    typeof value.id === "string" &&
    value.target &&
    value.rules,
  );
}

export function getHistory() {
  try {
    const raw = globalThis.localStorage?.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isReport);
  } catch (_) {
    return [];
  }
}

export function getReport(id) {
  if (!id) return null;
  return getHistory().find((report) => report.id === id) || null;
}

export function saveReport(report) {
  if (!isReport(report)) {
    throw new StorageError("The report is not valid and cannot be saved.", { code: "invalid_report" });
  }
  const history = getHistory().filter((item) => item.id !== report.id);
  history.unshift(report);
  const trimmed = history.slice(0, MAX_HISTORY);
  try {
    globalThis.localStorage.setItem(HISTORY_KEY, JSON.stringify(trimmed));
  } catch (error) {
    const quota = error?.name === "QuotaExceededError" || error?.code === 22;
    throw new StorageError(
      quota
        ? "Browser storage is full. Delete an older report and try again."
        : "This browser refused to save the report.",
      { code: quota ? "quota_exceeded" : "storage_unavailable" },
    );
  }
  return report;
}

export function deleteReport(id) {
  const history = getHistory().filter((report) => report.id !== id);
  try {
    globalThis.localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch (error) {
    throw new StorageError("Could not update browser storage.", { code: "storage_unavailable" });
  }
  return history;
}

export function clearHistory() {
  try {
    globalThis.localStorage.removeItem(HISTORY_KEY);
  } catch (error) {
    throw new StorageError("Could not clear browser storage.", { code: "storage_unavailable" });
  }
}

export function setPending(report) {
  try {
    globalThis.sessionStorage.setItem(PENDING_KEY, JSON.stringify(report));
    return true;
  } catch (_) {
    return false;
  }
}

export function getPending() {
  try {
    const raw = globalThis.sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isReport(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

export function clearPending() {
  try {
    globalThis.sessionStorage.removeItem(PENDING_KEY);
  } catch (_) {
    // Nothing useful to do.
  }
}

export function historyBytes() {
  try {
    return new Blob([globalThis.localStorage.getItem(HISTORY_KEY) || ""]).size;
  } catch (_) {
    return 0;
  }
}
