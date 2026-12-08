/** Analyze page controller: upload, target, progress, AI review, handoff. */

import { extractResume, runRules, ApiError } from "./api.js";
import { ensurePuterAuth, runAIReview, AIError } from "./puterClient.js";
import { saveReport, setPending } from "./storage.js";
import {
  $,
  escapeHtml,
  formatBytes,
  formatClock,
  getAppVersion,
  showToast,
  uid,
} from "./utils.js";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set(["pdf", "docx", "txt"]);
const STEP_ORDER = ["extract", "sections", "rules", "ai", "compile"];

const levelsScript = $("#levels-config");
const levels = levelsScript ? JSON.parse(levelsScript.textContent) : [];
const levelById = new Map(levels.map((level) => [level.id, level]));

const els = {
  form: $("#analyze-form"),
  fileInput: $("#resume-file"),
  dropzone: $("[data-dropzone]"),
  fileCard: $("[data-file-card]"),
  fileName: $("[data-file-name]"),
  fileMeta: $("[data-file-meta]"),
  fileType: $("[data-file-type]"),
  removeFile: $("[data-remove-file]"),
  fileError: $("[data-file-error]"),
  formError: $("[data-form-error]"),
  domain: $("#domain"),
  customWrap: $("[data-custom-domain]"),
  customInput: $("#custom-domain"),
  level: $("#level"),
  levelNote: $("[data-level-note]"),
  submit: $("#analyze-button"),
  submitLabel: $("[data-submit-label]"),
  terminalFile: $("[data-terminal-file]"),
  terminalStatus: $("[data-terminal-status]"),
  progress: $("[data-progress]"),
  steps: $("[data-steps]"),
  progressBar: $("[data-progress-bar]"),
  progressStatus: $("[data-progress-status]"),
  elapsed: $("[data-elapsed]"),
  errorPanel: $("[data-error]"),
  errorTitle: $("[data-error-title]"),
  errorMessage: $("[data-error-message]"),
  errorDetails: $("[data-error-details]"),
  errorDetail: $("[data-error-detail]"),
  retryAi: $("[data-retry-ai]"),
  signin: $("[data-signin]"),
  staticReport: $("[data-static-report]"),
  startOver: $("[data-start-over]"),
};

const state = {
  file: null,
  extraction: null,
  rules: null,
  ai: null,
  target: null,
  running: false,
  startedAt: 0,
  timer: null,
  authError: null,
  aiError: null,
};

function extensionOf(name) {
  return String(name || "").split(".").pop().toLowerCase();
}

function validateFile(file) {
  if (!file) return "Choose a PDF, DOCX or TXT file.";
  if (!ALLOWED_EXTENSIONS.has(extensionOf(file.name))) {
    return "Unsupported file type. Upload a PDF, DOCX or TXT file.";
  }
  if (file.size === 0) return "That file is empty.";
  if (file.size > MAX_FILE_BYTES) {
    return `Files must be 5 MB or smaller. This one is ${formatBytes(file.size)}.`;
  }
  return null;
}

function setFileError(message) {
  els.fileError.textContent = message || "";
  els.fileError.hidden = !message;
  els.fileInput.setAttribute("aria-invalid", message ? "true" : "false");
}

function setFormError(message) {
  els.formError.textContent = message || "";
  els.formError.hidden = !message;
}

function updateSubmitState() {
  const hasFile = Boolean(state.file);
  const domainValue = els.domain.value;
  const hasDomain = Boolean(domainValue) && (domainValue !== "custom" || els.customInput.value.trim().length >= 2);
  const hasLevel = Boolean(els.level.value);
  els.submit.disabled = state.running || !(hasFile && hasDomain && hasLevel);
}

function showFile(file) {
  els.fileCard.hidden = false;
  els.fileName.textContent = file.name;
  els.fileType.textContent = extensionOf(file.name).toUpperCase();
  els.fileMeta.textContent = `${formatBytes(file.size)} · ${file.type || "unknown type"} · parsed in memory`;
  els.terminalFile.textContent = file.name;
}

function hideFile() {
  els.fileCard.hidden = true;
  els.fileName.textContent = "";
  els.fileMeta.textContent = "";
  els.fileType.textContent = "";
  els.terminalFile.textContent = "resume.pdf";
}

function setFile(file) {
  const error = validateFile(file);
  if (error) {
    state.file = null;
    state.extraction = null;
    state.rules = null;
    state.ai = null;
    hideFile();
    setFileError(error);
    els.fileInput.value = "";
    updateSubmitState();
    return;
  }
  state.file = file;
  state.extraction = null;
  state.rules = null;
  state.ai = null;
  state.aiError = null;
  setFileError("");
  setFormError("");
  showFile(file);
  els.terminalStatus.textContent = "ready";
  updateSubmitState();
}

function clearFile() {
  state.file = null;
  state.extraction = null;
  state.rules = null;
  state.ai = null;
  state.aiError = null;
  els.fileInput.value = "";
  hideFile();
  setFileError("");
  els.terminalStatus.textContent = "waiting for input";
  updateSubmitState();
}

function updateLevelNote() {
  const level = levelById.get(els.level.value);
  els.levelNote.textContent = level
    ? `Judged on ${level.focus.join(", ")}.`
    : "Level changes the rubric, not just the label.";
}

function getTarget() {
  const option = els.domain.selectedOptions[0];
  const isCustom = els.domain.value === "custom";
  const customDomain = els.customInput.value.trim();
  const level = levelById.get(els.level.value);
  return {
    domain: isCustom ? "custom" : els.domain.value,
    domainLabel: isCustom ? customDomain : option?.textContent.trim() || "",
    group: isCustom ? "Custom" : option?.dataset.group || "",
    customDomain: isCustom ? customDomain : null,
    level,
  };
}

function validateForm() {
  if (!state.file) return "Choose a resume file first.";
  if (!els.domain.value) return "Choose a target domain.";
  if (els.domain.value === "custom" && els.customInput.value.trim().length < 2) {
    return "Type the target role or domain.";
  }
  if (!els.level.value) return "Choose an experience level.";
  return "";
}

function resetSteps() {
  STEP_ORDER.forEach((name) => {
    const node = els.steps.querySelector(`[data-step="${name}"]`);
    if (!node) return;
    node.classList.remove("is-active", "is-done");
    const mark = node.querySelector(".step-mark");
    if (mark) mark.textContent = "[ ]";
  });
}

function setStep(name, status) {
  const index = STEP_ORDER.indexOf(name);
  STEP_ORDER.forEach((step, position) => {
    const node = els.steps.querySelector(`[data-step="${step}"]`);
    if (!node) return;
    const done = position < index || (position === index && status === "done");
    const active = position === index && status === "active";
    node.classList.toggle("is-done", done);
    node.classList.toggle("is-active", active);
    const mark = node.querySelector(".step-mark");
    if (mark) mark.textContent = done ? "[x]" : active ? "[>]" : "[ ]";
  });
}

function setProgress(value, indeterminate = false) {
  els.progressBar.classList.toggle("is-indeterminate", indeterminate);
  if (indeterminate) {
    els.progressBar.style.width = "";
  } else {
    els.progressBar.style.width = `${Math.max(0, Math.min(100, value))}%`;
  }
}

function setStatus(message) {
  els.progressStatus.textContent = message;
}

function setTerminalStatus(message) {
  els.terminalStatus.textContent = message;
}

function startTimer() {
  state.startedAt = Date.now();
  els.elapsed.textContent = "0:00";
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    els.elapsed.textContent = formatClock((Date.now() - state.startedAt) / 1000);
  }, 1000);
}

function stopTimer() {
  clearInterval(state.timer);
  state.timer = null;
}

function showProgress() {
  els.progress.hidden = false;
  els.progress.classList.remove("is-failed", "is-done");
  els.progress.classList.add("is-running");
}

function hideProgress() {
  els.progress.hidden = true;
  els.progress.classList.remove("is-running", "is-failed", "is-done");
}

function resetProgress() {
  resetSteps();
  setProgress(0);
  setStatus("Starting.");
  els.elapsed.textContent = "0:00";
}

function setBusy(busy) {
  state.running = busy;
  [els.fileInput, els.domain, els.customInput, els.level].forEach((control) => {
    if (control) control.disabled = busy;
  });
  els.submitLabel.textContent = busy ? "Running checks" : "Analyze resume";
  updateSubmitState();
}

function hideError() {
  els.errorPanel.hidden = true;
  els.errorDetails.hidden = true;
  els.errorDetail.textContent = "";
}

function showError({
  title,
  message,
  details = "",
  showRetry = false,
  showSignin = false,
  showStatic = false,
}) {
  els.errorTitle.textContent = title;
  els.errorMessage.textContent = message;
  els.retryAi.hidden = !showRetry;
  els.signin.hidden = !showSignin;
  els.staticReport.hidden = !showStatic;
  els.startOver.hidden = false;
  els.errorDetails.hidden = !details;
  els.errorDetail.textContent = details || "";
  els.errorPanel.hidden = false;
  els.progress.classList.remove("is-running", "is-done");
  els.progress.classList.add("is-failed");
  setStatus("Stopped.");
  setTerminalStatus("failed");
  els.errorPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function describeError(error) {
  if (error instanceof ApiError) {
    return {
      title: error.status === 413 ? "File too large" : "The checks could not run",
      message: error.message,
      details: `${error.code}${error.status ? ` · HTTP ${error.status}` : ""}`,
    };
  }
  if (error instanceof AIError) {
    const auth = ["auth_failed", "puter_unavailable"].includes(error.code);
    return {
      title: error.code === "invalid_schema" ? "The AI report failed validation" : "The AI review did not finish",
      message: error.message,
      details: [
        error.code,
        error.details,
        ...(error.validationErrors || []).slice(0, 12),
      ].filter(Boolean).join("\n"),
      showRetry: Boolean(state.extraction && state.rules),
      showSignin: auth,
      showStatic: Boolean(state.extraction && state.rules),
    };
  }
  return {
    title: "Something broke",
    message: "An unexpected error interrupted the analysis. Try again or start over.",
    details: String(error?.message || error || ""),
  };
}

function handleFlowError(error) {
  state.aiError = error instanceof AIError ? error : null;
  const description = describeError(error);
  showError(description);
  stopTimer();
}

function buildAiPayload(extraction, rules, target) {
  return {
    resumeText: extraction.text,
    domainId: target.customDomain ? "custom" : target.domain,
    domainLabel: target.domainLabel,
    level: target.level.id,
    levelLabel: target.level.label,
    levelRubric: target.level.rubric,
    levelFocus: target.level.focus,
    findings: rules.findings,
    keywordCoverage: rules.keyword_coverage,
    stats: rules.stats,
    staticScore: rules.static_score,
  };
}

function buildReport({ extraction, rules, ai, target, aiError = null }) {
  return {
    schema_version: "1.0",
    id: uid(),
    created_at: new Date().toISOString(),
    app_version: getAppVersion(),
    target: {
      domain: target.customDomain ? "custom" : target.domain,
      domain_label: target.domainLabel,
      group: target.group,
      level: target.level.id,
      level_label: target.level.label,
      custom_domain: target.customDomain || null,
    },
    source: {
      filename: state.file.name,
      size: state.file.size,
      mime: state.file.type || "",
      page_count: extraction.page_count,
      word_count: extraction.word_count,
    },
    extraction: {
      detected_sections: extraction.detected_sections,
      contact_info_found: extraction.contact_info_found,
      links_found: extraction.links_found,
      warnings: extraction.warnings,
      layout: extraction.layout,
    },
    rules: {
      findings: rules.findings,
      keyword_coverage: rules.keyword_coverage,
      stats: rules.stats,
      static_score: rules.static_score,
      sections: rules.sections,
      domain: rules.domain,
      level: rules.level,
    },
    ai: ai?.data || null,
    meta: {
      model: ai?.model || null,
      attempts: ai?.attempts || 0,
      duration_ms: Math.max(0, Date.now() - state.startedAt),
      static_only: !ai,
      ai_error: aiError ? aiError.message : null,
      ai_error_code: aiError?.code || null,
    },
  };
}

async function persistAndGo(report) {
  let stored = true;
  try {
    saveReport(report);
  } catch (error) {
    stored = false;
    showToast(error.message, { error: true });
  }
  const pending = setPending(report);
  if (!stored && !pending) {
    showError({
      title: "Could not save the report",
      message: "Browser storage is full or blocked. Delete an older report, or allow storage for this site, then try again.",
      details: "localStorage and sessionStorage both refused the report.",
    });
    return;
  }
  setStep("compile", "done");
  setProgress(100);
  setStatus("Report ready. Opening...");
  setTerminalStatus("done");
  els.progress.classList.remove("is-running");
  els.progress.classList.add("is-done");
  window.location.assign(`/report?id=${encodeURIComponent(report.id)}`);
}

async function runFullFlow() {
  const target = getTarget();
  state.target = target;
  state.aiError = null;
  state.running = true;
  state.authError = null;
  setBusy(true);
  hideError();
  showProgress();
  resetProgress();
  startTimer();

  let authError = null;
  const authPromise = ensurePuterAuth().catch((error) => {
    authError = error;
  });

  try {
    setStep("extract", "active");
    setProgress(10);
    setStatus("Extracting text...");
    setTerminalStatus("extracting");
    const extraction = await extractResume(state.file);
    state.extraction = extraction;

    setStep("extract", "done");
    setStep("sections", "active");
    setProgress(28);
    const found = Object.values(extraction.detected_sections || {}).filter((section) => section.found).length;
    setStatus(`Sections detected: ${found} of 6.`);
    setStep("sections", "done");

    setStep("rules", "active");
    setProgress(42);
    setStatus("Running ATS, language and keyword checks...");
    setTerminalStatus("checking");
    const rules = await runRules({
      text: extraction.text,
      domain: target.customDomain || target.domain,
      level: target.level.id,
      page_count: extraction.page_count,
      layout: extraction.layout,
    });
    state.rules = rules;
    setStep("rules", "done");
    setProgress(58);

    setStep("ai", "active");
    setProgress(0, true);
    setStatus("Waiting for Puter sign-in...");
    setTerminalStatus("ai review");
    await authPromise;
    if (authError) throw authError;

    setStatus(`Reviewing against ${target.domainLabel} / ${target.level.label}...`);
    const ai = await runAIReview(buildAiPayload(extraction, rules, target), {
      onStatus: (message) => setStatus(message),
    });
    state.ai = ai;

    setStep("ai", "done");
    setStep("compile", "active");
    setProgress(92);
    setStatus("Compiling report...");
    setTerminalStatus("compiling");
    const report = buildReport({ extraction, rules, ai, target });
    await persistAndGo(report);
  } catch (error) {
    handleFlowError(error);
  } finally {
    state.running = false;
    setBusy(false);
    stopTimer();
  }
}

async function retryAI() {
  if (!state.extraction || !state.rules || !state.target || state.running) return;
  state.running = true;
  setBusy(true);
  hideError();
  showProgress();
  setStep("extract", "done");
  setStep("sections", "done");
  setStep("rules", "done");
  setStep("ai", "active");
  setProgress(0, true);
  setStatus("Retrying the AI review...");
  setTerminalStatus("ai review");
  startTimer();

  try {
    await ensurePuterAuth();
    const ai = await runAIReview(
      buildAiPayload(state.extraction, state.rules, state.target),
      { onStatus: (message) => setStatus(message) },
    );
    state.ai = ai;
    setStep("ai", "done");
    setStep("compile", "active");
    setProgress(92);
    setStatus("Compiling report...");
    const report = buildReport({
      extraction: state.extraction,
      rules: state.rules,
      ai,
      target: state.target,
    });
    await persistAndGo(report);
  } catch (error) {
    handleFlowError(error);
  } finally {
    state.running = false;
    setBusy(false);
    stopTimer();
  }
}

async function handleSignIn() {
  hideError();
  try {
    await ensurePuterAuth();
    showToast("Puter sign-in complete.");
    await retryAI();
  } catch (error) {
    handleFlowError(error);
  }
}

function createStaticReport() {
  if (!state.extraction || !state.rules || !state.target) return;
  state.running = true;
  setBusy(true);
  const report = buildReport({
    extraction: state.extraction,
    rules: state.rules,
    ai: null,
    target: state.target,
    aiError: state.aiError || new AIError("The AI review was skipped.", { code: "ai_skipped" }),
  });
  persistAndGo(report).finally(() => {
    state.running = false;
    setBusy(false);
  });
}

function startOver() {
  clearFile();
  state.target = null;
  state.aiError = null;
  state.authError = null;
  hideError();
  hideProgress();
  resetProgress();
  setTerminalStatus("waiting for input");
  els.form.reset();
  els.customWrap.hidden = true;
  els.customInput.required = false;
  updateLevelNote();
  updateSubmitState();
  els.fileInput.focus();
}

function init() {
  updateLevelNote();
  updateSubmitState();

  ["dragenter", "dragover"].forEach((eventName) => {
    els.dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      event.stopPropagation();
      els.dropzone.classList.add("is-dragging");
    });
  });
  ["dragleave", "dragend", "drop"].forEach((eventName) => {
    els.dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      event.stopPropagation();
      els.dropzone.classList.remove("is-dragging");
    });
  });
  els.dropzone.addEventListener("drop", (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (file) setFile(file);
  });

  els.fileInput.addEventListener("change", () => {
    const file = els.fileInput.files?.[0];
    if (file) setFile(file);
  });
  els.removeFile.addEventListener("click", clearFile);

  els.domain.addEventListener("change", () => {
    const custom = els.domain.value === "custom";
    els.customWrap.hidden = !custom;
    els.customInput.required = custom;
    if (custom) els.customInput.focus();
    updateSubmitState();
  });
  els.customInput.addEventListener("input", updateSubmitState);
  els.level.addEventListener("change", () => {
    updateLevelNote();
    updateSubmitState();
  });

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (state.running) return;
    const error = validateForm();
    if (error) {
      setFormError(error);
      showToast(error, { error: true });
      return;
    }
    setFormError("");
    runFullFlow();
  });

  els.retryAi.addEventListener("click", retryAI);
  els.signin.addEventListener("click", handleSignIn);
  els.staticReport.addEventListener("click", createStaticReport);
  els.startOver.addEventListener("click", startOver);
}

init();
