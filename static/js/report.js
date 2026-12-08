/** Report page controller: load a stored report, render it, or explain why not. */

import { getPending, getReport } from "./storage.js";
import { enhanceReport, renderReport } from "./render.js";
import { $ } from "./utils.js";

const els = {
  loading: $("[data-report-loading]"),
  error: $("[data-report-error]"),
  errorMessage: $("[data-report-error-message]"),
  layout: $("[data-report]"),
  nav: $("[data-report-nav]"),
  root: $("[data-report-root]"),
};

function showMissing(message) {
  els.loading.hidden = true;
  els.layout.hidden = true;
  els.error.hidden = false;
  if (message) els.errorMessage.textContent = message;
}

function loadReport() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get("id");
  const stored = id ? getReport(id) : null;
  const pending = getPending();
  const report = stored || (pending && (!id || pending.id === id) ? pending : null);

  if (!report) {
    showMissing(
      id
        ? "This report is not in this browser's history. It may have been deleted, or it was created in a different browser profile."
        : "No report was handed off to this page. Open a saved report from History or analyze a resume first.",
    );
    return;
  }

  try {
    renderReport(report, { root: els.root, nav: els.nav });
  } catch (error) {
    showMissing("The report is stored, but its data could not be rendered. Re-run the analysis.");
    console.error("Report render failed", error);
    return;
  }

  els.loading.hidden = true;
  els.layout.hidden = false;

  const target = report.target || {};
  const score = report.ai?.overall_score ?? report.rules?.static_score?.overall ?? 0;
  document.title = `${target.domain_label || "Resume"} · ${score}/100 · ResuLint`;

  enhanceReport(report, { root: els.root, nav: els.nav });
}

loadReport();
