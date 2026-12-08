/**
 * Puter.js client, strict JSON extraction, schema validation and one retry.
 *
 * The AI is asked for JSON. This module assumes it will sometimes disobey.
 */

import {
  AI_MODEL,
  SCHEMA_VERSION,
  SYSTEM_PROMPT,
  buildAnalysisPrompt,
  buildRepairPrompt,
} from "./prompts.js";

const BREAKDOWN_KEYS = [
  "ats_compatibility",
  "domain_fit",
  "impact_metrics",
  "skills_relevance",
  "structure_formatting",
  "language_tone",
  "level_appropriateness",
];

const SEVERITIES = new Set(["ERROR", "WARN", "INFO"]);

export class AIError extends Error {
  constructor(message, { code = "ai_error", details = "", raw = "", validationErrors = [] } = {}) {
    super(message);
    this.name = "AIError";
    this.code = code;
    this.details = details;
    this.raw = raw;
    this.validationErrors = validationErrors;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForPuter(timeout = 12000) {
  if (globalThis.puter) return globalThis.puter;
  const started = Date.now();
  while (Date.now() - started < timeout) {
    await sleep(150);
    if (globalThis.puter) return globalThis.puter;
  }
  throw new AIError(
    "Puter.js did not load. Check your connection, then allow js.puter.com if a blocker is active.",
    { code: "puter_unavailable" },
  );
}

function friendlyPuterError(error) {
  const message = String(error?.message || error || "").toLowerCase();
  if (message.includes("popup") || message.includes("blocked") || message.includes("window")) {
    return "The Puter sign-in window was blocked. Allow popups for this site, then try again.";
  }
  if (message.includes("network") || message.includes("fetch") || message.includes("offline")) {
    return "Could not reach Puter. Check your connection and try again.";
  }
  if (message.includes("auth") || message.includes("sign")) {
    return "Puter sign-in is required before the AI review can run.";
  }
  return "Puter could not complete the AI review. Try again.";
}

export async function ensurePuterAuth() {
  const puter = await waitForPuter();
  const auth = puter?.auth;
  if (!auth) return false;

  let signedIn = false;
  try {
    const value = auth.isSignedIn?.();
    signedIn = value && typeof value.then === "function" ? await value : Boolean(value);
  } catch (_) {
    signedIn = false;
  }
  if (signedIn) return true;

  if (typeof auth.signIn !== "function") return false;
  try {
    await auth.signIn();
    return true;
  } catch (error) {
    throw new AIError(
      friendlyPuterError(error),
      { code: "auth_failed", details: String(error?.message || error) },
    );
  }
}

function contentToText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        return part?.text || part?.content || "";
      })
      .join("");
  }
  if (content && typeof content === "object") {
    return contentToText(content.text ?? content.content ?? "");
  }
  return "";
}

export function normalizePuterResponse(response) {
  if (typeof response === "string") return response;
  const candidates = [
    response?.message?.content,
    response?.text,
    response?.content,
    response?.choices?.[0]?.message?.content,
  ];
  for (const candidate of candidates) {
    const text = contentToText(candidate);
    if (text.trim()) return text;
  }
  return "";
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new AIError("The AI review timed out after three minutes.", {
        code: "ai_timeout",
      })), ms);
    }),
  ]);
}

async function callPuter(messages) {
  const puter = await waitForPuter();
  if (!puter?.ai?.chat) {
    throw new AIError("Puter AI is not available in this browser.", { code: "puter_unavailable" });
  }

  const options = { model: AI_MODEL, temperature: 0.2 };
  let response;
  try {
    response = await withTimeout(puter.ai.chat(messages, options), 180000);
  } catch (error) {
    const detail = String(error?.message || error);
    if (/model|unsupported|not found|invalid/i.test(detail)) {
      try {
        response = await withTimeout(puter.ai.chat(messages), 180000);
        return { text: normalizePuterResponse(response), model: "puter-default" };
      } catch (fallbackError) {
        throw new AIError(friendlyPuterError(fallbackError), {
          code: "ai_request_failed",
          details: String(fallbackError?.message || fallbackError),
        });
      }
    }
    throw new AIError(friendlyPuterError(error), { code: "ai_request_failed", details: detail });
  }

  const text = normalizePuterResponse(response);
  if (!text.trim()) {
    throw new AIError("Puter returned an empty response.", { code: "empty_ai_response" });
  }
  return { text, model: AI_MODEL };
}

export function extractJsonObject(raw) {
  let text = String(raw || "").replace(/^\uFEFF/, "").trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "").trim();
  }

  const start = text.indexOf("{");
  if (start === -1) {
    throw new AIError("The AI response did not contain a JSON object.", {
      code: "malformed_json",
      raw: text,
    });
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        const candidate = text.slice(start, index + 1);
        try {
          return JSON.parse(candidate);
        } catch (error) {
          const cleaned = candidate.replace(/,\s*([}\]])/g, "$1");
          try {
            return JSON.parse(cleaned);
          } catch (_) {
            throw new AIError("The AI returned JSON that could not be parsed.", {
              code: "malformed_json",
              details: error.message,
              raw: text,
            });
          }
        }
      }
    }
  }

  throw new AIError("The AI response contained an unfinished JSON object.", {
    code: "malformed_json",
    raw: text,
  });
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function addError(errors, path, message) {
  errors.push(`${path}: ${message}`);
}

function readObject(source, key, path, errors) {
  const value = source?.[key];
  if (!isObject(value)) {
    addError(errors, path, "expected an object");
    return {};
  }
  return value;
}

function readString(source, key, path, errors, { allowEmpty = false } = {}) {
  const value = source?.[key];
  if (typeof value !== "string") {
    addError(errors, path, "expected a string");
    return "";
  }
  const trimmed = value.trim();
  if (!allowEmpty && !trimmed) addError(errors, path, "must not be empty");
  return trimmed;
}

function readScore(source, key, path, errors) {
  const raw = source?.[key];
  let value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) && typeof raw === "string") {
    const match = raw.match(/-?\d+(?:\.\d+)?/);
    value = match ? Number(match[0]) : Number.NaN;
  }
  if (!Number.isFinite(value)) {
    addError(errors, path, "expected a number from 0 to 100");
    return 0;
  }
  if (value < 0 || value > 100) {
    addError(errors, path, "must be between 0 and 100");
  }
  return Math.round(Math.min(100, Math.max(0, value)));
}

function readArray(source, key, path, errors, { min = 0, max = Infinity } = {}) {
  const value = source?.[key];
  if (!Array.isArray(value)) {
    addError(errors, path, "expected an array");
    return [];
  }
  if (value.length < min) addError(errors, path, `expected at least ${min} item(s)`);
  if (value.length > max) addError(errors, path, `expected at most ${max} item(s)`);
  return value;
}

function readStringArray(source, key, path, errors, { min = 0, max = Infinity } = {}) {
  return readArray(source, key, path, errors, { min, max }).map((item, index) => {
    if (typeof item !== "string" || !item.trim()) {
      addError(errors, `${path}[${index}]`, "expected a non-empty string");
      return "";
    }
    return item.trim();
  }).filter(Boolean);
}

export function validateReport(data) {
  const errors = [];
  if (!isObject(data)) {
    return { ok: false, errors: ["root: expected a JSON object"], data: null };
  }

  const normalized = {
    schema_version: typeof data.schema_version === "string" ? data.schema_version.trim() : SCHEMA_VERSION,
    overall_score: readScore(data, "overall_score", "overall_score", errors),
    verdict: readString(data, "verdict", "verdict", errors),
    breakdown: {},
    strengths: [],
    issues: [],
    bullet_rewrites: [],
    skills_gap: { present: [], missing_must_have: [], nice_to_have: [] },
    keyword_heatmap: { found: [], missing: [] },
    section_feedback: {},
    red_flags: [],
    role_fit: { target_fit: 0, suggested_titles: [] },
    action_plan: { today: [], this_week: [], long_term: [] },
    recommendations: { projects: [], certifications: [], resources: [] },
    summary_variants: [],
    interview_questions: [],
  };

  const breakdown = readObject(data, "breakdown", "breakdown", errors);
  for (const key of BREAKDOWN_KEYS) {
    const item = readObject(breakdown, key, `breakdown.${key}`, errors);
    normalized.breakdown[key] = {
      score: readScore(item, "score", `breakdown.${key}.score`, errors),
      note: readString(item, "note", `breakdown.${key}.note`, errors, { allowEmpty: true }),
    };
  }

  normalized.strengths = readArray(data, "strengths", "strengths", errors, { min: 1, max: 8 })
    .map((item, index) => {
      const entry = isObject(item) ? item : {};
      if (!isObject(item)) addError(errors, `strengths[${index}]`, "expected an object");
      return {
        title: readString(entry, "title", `strengths[${index}].title`, errors),
        evidence: readString(entry, "evidence", `strengths[${index}].evidence`, errors, { allowEmpty: true }),
        why: readString(entry, "why", `strengths[${index}].why`, errors),
      };
    });

  normalized.issues = readArray(data, "issues", "issues", errors, { min: 1, max: 30 })
    .map((item, index) => {
      const entry = isObject(item) ? item : {};
      if (!isObject(item)) addError(errors, `issues[${index}]`, "expected an object");
      const severity = readString(entry, "severity", `issues[${index}].severity`, errors).toUpperCase();
      if (!SEVERITIES.has(severity)) {
        addError(errors, `issues[${index}].severity`, "expected ERROR, WARN or INFO");
      }
      const category = readString(entry, "category", `issues[${index}].category`, errors, { allowEmpty: true }) || "General";
      return {
        id: readString(entry, "id", `issues[${index}].id`, errors, { allowEmpty: true }) || `ISS-${index + 1}`,
        severity: SEVERITIES.has(severity) ? severity : "INFO",
        category,
        title: readString(entry, "title", `issues[${index}].title`, errors, { allowEmpty: true }) || category,
        section: readString(entry, "section", `issues[${index}].section`, errors, { allowEmpty: true }) || "General",
        quote: readString(entry, "quote", `issues[${index}].quote`, errors, { allowEmpty: true }),
        why: readString(entry, "why", `issues[${index}].why`, errors),
        fix: readString(entry, "fix", `issues[${index}].fix`, errors),
      };
    });

  normalized.bullet_rewrites = readArray(data, "bullet_rewrites", "bullet_rewrites", errors, { min: 5, max: 8 })
    .map((item, index) => {
      const entry = isObject(item) ? item : {};
      if (!isObject(item)) addError(errors, `bullet_rewrites[${index}]`, "expected an object");
      return {
        section: readString(entry, "section", `bullet_rewrites[${index}].section`, errors, { allowEmpty: true }) || "Experience",
        original: readString(entry, "original", `bullet_rewrites[${index}].original`, errors),
        improved: readString(entry, "improved", `bullet_rewrites[${index}].improved`, errors),
        technique: readString(entry, "technique", `bullet_rewrites[${index}].technique`, errors, { allowEmpty: true }) || "XYZ",
      };
    });

  const skills = readObject(data, "skills_gap", "skills_gap", errors);
  normalized.skills_gap = {
    present: readStringArray(skills, "present", "skills_gap.present", errors),
    missing_must_have: readStringArray(skills, "missing_must_have", "skills_gap.missing_must_have", errors),
    nice_to_have: readStringArray(skills, "nice_to_have", "skills_gap.nice_to_have", errors),
  };

  const heatmap = readObject(data, "keyword_heatmap", "keyword_heatmap", errors);
  normalized.keyword_heatmap = {
    found: readStringArray(heatmap, "found", "keyword_heatmap.found", errors),
    missing: readStringArray(heatmap, "missing", "keyword_heatmap.missing", errors),
  };

  const feedback = readObject(data, "section_feedback", "section_feedback", errors);
  for (const key of ["summary", "skills", "experience", "projects", "education"]) {
    normalized.section_feedback[key] = readString(feedback, key, `section_feedback.${key}`, errors);
  }

  normalized.red_flags = readArray(data, "red_flags", "red_flags", errors, { min: 1, max: 8 })
    .map((item, index) => {
      const entry = isObject(item) ? item : {};
      if (!isObject(item)) addError(errors, `red_flags[${index}]`, "expected an object");
      return {
        flag: readString(entry, "flag", `red_flags[${index}].flag`, errors),
        evidence: readString(entry, "evidence", `red_flags[${index}].evidence`, errors, { allowEmpty: true }),
      };
    });

  const roleFit = readObject(data, "role_fit", "role_fit", errors);
  normalized.role_fit = {
    target_fit: readScore(roleFit, "target_fit", "role_fit.target_fit", errors),
    suggested_titles: readArray(roleFit, "suggested_titles", "role_fit.suggested_titles", errors, { min: 1, max: 8 })
      .map((item, index) => {
        const entry = isObject(item) ? item : {};
        if (!isObject(item)) addError(errors, `role_fit.suggested_titles[${index}]`, "expected an object");
        return {
          title: readString(entry, "title", `role_fit.suggested_titles[${index}].title`, errors),
          fit: readScore(entry, "fit", `role_fit.suggested_titles[${index}].fit`, errors),
        };
      }),
  };

  const plan = readObject(data, "action_plan", "action_plan", errors);
  normalized.action_plan = {
    today: readStringArray(plan, "today", "action_plan.today", errors, { min: 1, max: 10 }),
    this_week: readStringArray(plan, "this_week", "action_plan.this_week", errors, { min: 1, max: 10 }),
    long_term: readStringArray(plan, "long_term", "action_plan.long_term", errors, { min: 1, max: 10 }),
  };

  const recommendations = readObject(data, "recommendations", "recommendations", errors);
  normalized.recommendations = {
    projects: readStringArray(recommendations, "projects", "recommendations.projects", errors, { min: 1, max: 10 }),
    certifications: readStringArray(recommendations, "certifications", "recommendations.certifications", errors, { min: 1, max: 10 }),
    resources: readStringArray(recommendations, "resources", "recommendations.resources", errors, { min: 1, max: 10 }),
  };

  normalized.summary_variants = readStringArray(data, "summary_variants", "summary_variants", errors, { min: 3, max: 3 });
  normalized.interview_questions = readStringArray(data, "interview_questions", "interview_questions", errors, { min: 8, max: 8 });

  return { ok: errors.length === 0, errors, data: errors.length === 0 ? normalized : null };
}

export async function runAIReview(payload, { onStatus } = {}) {
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildAnalysisPrompt(payload) },
  ];
  const started = performance.now();
  let raw = "";
  let lastErrors = [];

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    onStatus?.(attempt === 1 ? "Contacting Puter..." : "Repairing the AI response...");
    const result = await callPuter(messages);
    raw = result.text;

    try {
      const parsed = extractJsonObject(raw);
      const validation = validateReport(parsed);
      if (validation.ok) {
        return {
          data: validation.data,
          raw,
          attempts: attempt,
          model: result.model,
          duration_ms: Math.round(performance.now() - started),
        };
      }
      lastErrors = validation.errors;
    } catch (error) {
      lastErrors = [error.message];
    }

    if (attempt === 1) {
      messages.push({ role: "assistant", content: raw.slice(0, 24000) });
      messages.push({ role: "user", content: buildRepairPrompt(lastErrors) });
    }
  }

  throw new AIError(
    "The AI returned a report that did not match the schema after one retry.",
    { code: "invalid_schema", raw, validationErrors: lastErrors },
  );
}
