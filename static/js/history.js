/** History page controller: list, selection, delete and two-report comparison. */

import {
  clearHistory,
  deleteReport,
  getHistory,
  getReport,
  historyBytes,
} from "./storage.js";
import {
  $,
  escapeAttr,
  escapeHtml,
  formatBytes,
  formatDate,
  pluralize,
  showToast,
} from "./utils.js";

const MAX_SELECTED = 2;

const els = {
  toolbar: $("[data-history-toolbar]"),
  count: $("[data-history-count]"),
  list: $("[data-history-list]"),
  empty: $("[data-history-empty]"),
  compare: $("[data-compare]"),
  clearSelection: $("[data-clear-selection]"),
  clearHistory: $("[data-clear-history]"),
  panel: $("[data-compare-panel]"),
  body: $("[data-compare-body]"),
  close: $("[data-close-compare]"),
};

const selected = new Set();

function scoreOf(report) {
  const ai = Number(report.ai?.overall_score);
  if (Number.isFinite(ai)) return Math.round(ai);
  return Math.round(Number(report.rules?.static_score?.overall) || 0);
}

function staticScoreOf(report) {
  return Math.round(Number(report.rules?.static_score?.overall) || 0);
}

function issuesOf(report) {
  const findings = Array.isArray(report.rules?.findings) ? report.rules.findings : [];
  const ai = Array.isArray(report.ai?.issues) ? report.ai.issues : [];
  return [...findings, ...ai];
}

function countsOf(report) {
  return issuesOf(report).reduce(
    (counts, issue) => {
      const severity = String(issue.severity || "INFO").toUpperCase();
      if (severity === "ERROR") counts.ERROR += 1;
      else if (severity === "WARN") counts.WARN += 1;
      else counts.INFO += 1;
      return counts;
    },
    { ERROR: 0, WARN: 0, INFO: 0 },
  );
}

function selectedReports() {
  return Array.from(selected)
    .map((id) => getReport(id))
    .filter(Boolean);
}

function updateToolbar(reports) {
  const hasReports = reports.length > 0;
  els.toolbar.hidden = !hasReports;
  if (!hasReports) return;

  const selectedCount = selected.size;
  els.count.textContent = `${pluralize(reports.length, "report")} · ${formatBytes(historyBytes())} · ${selectedCount} selected`;
  els.compare.disabled = selectedCount !== MAX_SELECTED;
  els.clearSelection.disabled = selectedCount === 0;
  if (els.clearHistory) els.clearHistory.disabled = false;
}

function renderList() {
  const reports = getHistory();
  const ids = new Set(reports.map((report) => report.id));
  Array.from(selected).forEach((id) => {
    if (!ids.has(id)) selected.delete(id);
  });

  els.list.innerHTML = reports
    .map((report, index) => {
      const target = report.target || {};
      const source = report.source || {};
      const counts = countsOf(report);
      const score = scoreOf(report);
      const isSelected = selected.has(report.id);
      const model = report.ai ? report.meta?.model || "puter" : "static only";
      const checkboxId = `history-pick-${index}`;
      return `
        <article class="history-item${isSelected ? " is-selected" : ""}" data-report-id="${escapeAttr(report.id)}">
          <div class="history-check">
            <input id="${checkboxId}" type="checkbox" data-select value="${escapeAttr(report.id)}"${isSelected ? " checked" : ""} aria-label="Select ${escapeAttr(target.domain_label || "report")} from ${escapeAttr(formatDate(report.created_at))}">
          </div>
          <div class="history-main">
            <div class="history-title">
              <a href="/report?id=${encodeURIComponent(report.id)}">${escapeHtml(target.domain_label || "Resume")} · ${escapeHtml(target.level_label || "unscoped")}</a>
              ${report.ai ? "" : '<span class="badge badge-muted">static</span>'}
            </div>
            <div class="history-meta">
              <span>${escapeHtml(formatDate(report.created_at))}</span>
              <span>${escapeHtml(source.filename || "unknown file")}</span>
              <span>${escapeHtml(model)}</span>
              <span>${counts.ERROR} err · ${counts.WARN} warn · ${counts.INFO} info</span>
            </div>
          </div>
          <div class="history-score">
            <strong>${score}</strong>
            <span>${report.ai ? "overall" : "linter"}</span>
          </div>
          <div class="history-item-actions">
            <a class="btn btn-ghost btn-small" href="/report?id=${encodeURIComponent(report.id)}">Open</a>
            <button class="btn btn-danger btn-small" type="button" data-delete="${escapeAttr(report.id)}">Delete</button>
          </div>
        </article>`;
    })
    .join("");

  els.empty.hidden = reports.length > 0;
  updateToolbar(reports);

  if (selected.size !== MAX_SELECTED) {
    els.panel.hidden = true;
  }
}

function metric(report, getter) {
  const value = getter(report);
  if (value === null || value === undefined || value === "") return null;
  return Number.isFinite(Number(value)) ? Math.round(Number(value)) : null;
}

function deltaCell(delta, lowerIsBetter = false) {
  if (delta === null || delta === undefined) return '<td class="delta-flat">—</td>';
  if (delta === 0) return '<td class="delta-flat">0</td>';
  const good = lowerIsBetter ? delta < 0 : delta > 0;
  const className = good ? "delta-up" : "delta-down";
  return `<td class="${className}">${delta > 0 ? "+" : ""}${delta}</td>`;
}

function compareRows(reportA, reportB) {
  const rows = [];
  const push = (label, getter, { lowerIsBetter = false, digits = "" } = {}) => {
    const a = metric(reportA, getter);
    const b = metric(reportB, getter);
    const delta = a !== null && b !== null ? b - a : null;
    const format = (value) => (value === null ? "—" : `${value}${digits}`);
    rows.push(
      `<tr><th scope="row">${escapeHtml(label)}</th><td>${format(a)}</td><td>${format(b)}</td>${deltaCell(delta, lowerIsBetter)}</tr>`,
    );
  };

  push("Overall score", scoreOf);
  push("Linter score", staticScoreOf);

  const hasAi = Boolean(reportA.ai || reportB.ai);
  if (hasAi) {
    const keys = [
      ["ats_compatibility", "ATS compatibility"],
      ["domain_fit", "Domain fit"],
      ["impact_metrics", "Impact & metrics"],
      ["skills_relevance", "Skills relevance"],
      ["structure_formatting", "Structure & formatting"],
      ["language_tone", "Language & tone"],
      ["level_appropriateness", "Level appropriateness"],
    ];
    keys.forEach(([key, label]) => {
      push(label, (report) => report.ai?.breakdown?.[key]?.score ?? null);
    });
  }

  push("Keyword coverage", (report) => report.rules?.keyword_coverage?.coverage_pct, { digits: "%" });
  push("Errors", (report) => countsOf(report).ERROR, { lowerIsBetter: true });
  push("Warnings", (report) => countsOf(report).WARN, { lowerIsBetter: true });
  push("Infos", (report) => countsOf(report).INFO, { lowerIsBetter: true });
  push("Words", (report) => report.rules?.stats?.word_count ?? report.source?.word_count);
  push("Pages", (report) => report.rules?.stats?.page_count ?? report.source?.page_count);

  return rows.join("");
}

function compareCard(report, label) {
  const target = report.target || {};
  return `
    <div class="compare-card">
      <p class="panel-label">${label}</p>
      <h3>${escapeHtml(target.domain_label || "Resume")}</h3>
      <p>${escapeHtml(target.level_label || "unscoped")} · ${escapeHtml(formatDate(report.created_at))} · ${report.ai ? "AI + linter" : "linter only"}</p>
      <div class="compare-score"><strong>${scoreOf(report)}</strong><span>${report.ai ? "overall" : "linter"} /100</span></div>
    </div>`;
}

function renderCompare() {
  const reports = selectedReports();
  if (reports.length !== MAX_SELECTED) {
    showToast("Select exactly two reports to compare.", { error: true });
    return;
  }

  const [reportA, reportB] = reports;
  const delta = scoreOf(reportB) - scoreOf(reportA);
  const deltaClass = delta > 0 ? "delta-up" : delta < 0 ? "delta-down" : "delta-flat";
  const deltaText = `${delta > 0 ? "+" : ""}${delta}`;
  const trend =
    delta > 0
      ? "The second report scores higher."
      : delta < 0
        ? "The second report scores lower."
        : "Both reports score the same.";

  els.body.innerHTML = `
    <div class="compare-grid">
      ${compareCard(reportA, "report a")}
      ${compareCard(reportB, "report b")}
    </div>
    <div class="compare-delta">
      <div>
        <p class="panel-label">overall change</p>
        <strong class="${deltaClass}">${deltaText}</strong>
      </div>
      <p class="compare-note">${trend} A is the first report you selected, B the second. AI scores can move between runs; the linter score should not.</p>
    </div>
    <div class="table-wrap">
      <table class="compare-table">
        <caption class="sr-only">Score and signal comparison between report A and report B</caption>
        <thead><tr><th scope="col">metric</th><th scope="col">A</th><th scope="col">B</th><th scope="col">Δ</th></tr></thead>
        <tbody>${compareRows(reportA, reportB)}</tbody>
      </table>
    </div>`;

  els.panel.hidden = false;
  els.panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function handleSelection(event) {
  const checkbox = event.target.closest("[data-select]");
  if (!checkbox) return;
  const id = checkbox.value;

  if (checkbox.checked) {
    if (selected.size >= MAX_SELECTED) {
      checkbox.checked = false;
      showToast("Select two reports at a time. Clear a selection first.", { error: true });
      return;
    }
    selected.add(id);
  } else {
    selected.delete(id);
  }

  checkbox.closest(".history-item")?.classList.toggle("is-selected", checkbox.checked);
  updateToolbar(getHistory());
}

function handleDelete(event) {
  const button = event.target.closest("[data-delete]");
  if (!button) return;
  const id = button.dataset.delete;
  const report = getReport(id);
  const target = report?.target || {};
  const label = `${target.domain_label || "this report"} (${formatDate(report?.created_at)})`;

  if (!window.confirm(`Delete ${label}? This cannot be undone.`)) return;

  try {
    deleteReport(id);
    selected.delete(id);
    showToast("Report deleted.");
    renderList();
  } catch (error) {
    showToast(error.message || "Could not delete the report.", { error: true });
  }
}

function handleClearSelection() {
  selected.clear();
  renderList();
}

function handleClearHistory() {
  if (!window.confirm("Delete every saved report in this browser? This cannot be undone.")) return;
  try {
    clearHistory();
    selected.clear();
    els.panel.hidden = true;
    showToast("History cleared.");
    renderList();
  } catch (error) {
    showToast(error.message || "Could not clear history.", { error: true });
  }
}

function init() {
  els.list.addEventListener("change", handleSelection);
  els.list.addEventListener("click", handleDelete);
  els.compare.addEventListener("click", renderCompare);
  els.clearSelection.addEventListener("click", handleClearSelection);
  els.clearHistory?.addEventListener("click", handleClearHistory);
  els.close?.addEventListener("click", () => {
    els.panel.hidden = true;
  });
  renderList();
}

init();
