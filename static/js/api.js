/** Typed-ish wrappers around the Flask API. */

export class ApiError extends Error {
  constructor(message, { code = "api_error", status = 0 } = {}) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

async function parseJson(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

export async function requestJson(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json", ...(options.headers || {}) },
      ...options,
    });
  } catch (error) {
    throw new ApiError(
      "Could not reach the server. Check that Flask is running and try again.",
      { code: "network_error" },
    );
  }

  const payload = await parseJson(response);
  if (!response.ok) {
    throw new ApiError(
      payload?.error?.message || `The server returned HTTP ${response.status}.`,
      { code: payload?.error?.code || "http_error", status: response.status },
    );
  }
  if (payload === null) {
    throw new ApiError("The server returned an empty response.", {
      code: "empty_response",
      status: response.status,
    });
  }
  return payload;
}

export async function extractResume(file) {
  const form = new FormData();
  form.append("file", file, file.name);
  return requestJson("/api/extract", { method: "POST", body: form });
}

export async function runRules(payload) {
  return requestJson("/api/rules", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function getMeta() {
  return requestJson("/api/meta");
}
