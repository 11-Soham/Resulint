/**
 * Report renderer.
 *
 * Builds the full report from the object stored by the analyze flow. Every
 * resume-derived or AI-derived string is escaped before it reaches the DOM.
 * Interactions (filters, copy, download, print, nav, score animation) are wired
 * by ``enhanceReport`` after the markup is mounted.
 */

import {
  animateCount,
  clamp,
  copyText,
  downloadFile,
  escapeAttr,
  escapeHtml,
  formatDate,
  formatDuration,
  showToast,
  slugify,
} from "./utils.js";

const esc = escapeHtml;

const AI_BREAKDOWN = [
  ["ats_compatibility", "ATS compatibility"],
  ["domain_fit", "Domain fit"],
  ["impact_metrics", "Impact & metrics"],
  ["skills_relevance", "Skills relevance"],
  ["structure_formatting", "Structure & formatting"],
  ["language_tone", "Language & tone"],
  ["level_appropriateness", "Level appropriateness"],
];

const STATIC_BREAKDOWN = [
  ["ats", "ATS compatibility"],
  ["structure", "Structure"],
  ["impact", "Impact"],
  ["language", "Language"],
  ["keywords", "Keywords"],
  ["dates", "Dates"],
];

const CONTACT_ROWS = [
  ["email", "Email"],
  ["phone", "Phone"],
  ["linkedin", "LinkedIn"],
  ["github", "GitHub"],
  ["portfolio", "Portfolio"],
];

const SECTION_ROWS = [
  ["summary", "Summary"],
  ["skills", "Skills"],
  ["experience", "Experience"],
  ["projects", "Projects"],
  ["education", "Education"],
  ["certifications", "Certifications"],
];

const SEVERITY_ORDER = { ERROR: 0, WARN: 1, INFO: 2 };

function arr(value) {
  return Array.isArray(value) ? value : [];
}

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function normalizeSeverity(value) {
  const severity = String(value || "").toUpperCase();
  return severity === "ERROR" || severity === "WARN" || severity === "INFO" ? severity : "INFO";
}

function badgeClass(severity) {
  if (severity === "ERROR") return "badge-error";
  if (severity === "WARN") return "badge-warn";
  return "badge-info";
}

function dateTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown date";
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function dedupe(values) {
  const seen = new Set();
  const result = [];
  for (const value of arr(values)) {
    const text = String(value || "").trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result;
}

function chips(values, className = "") {
  const list = dedupe(values);
  if (!list.length) return '<p class="muted keyword-empty">None listed.</p>';
  return `<div class="chip-list">${list
    .map((value) => `<span class="chip ${className}">${esc(value)}</span>`)
    .join("")}</div>`;
}

function collectIssues(report) {
  const ai = arr(report.ai?.issues).map((issue, index) => ({
    id: issue.id || `ISS-${index + 1}`,
    severity: normalizeSeverity(issue.severity),
    category: issue.category || "General",
    title: issue.title || issue.category || "Issue",
    section: issue.section || "General",
    quote: issue.quote || "",
    why: issue.why || "",
    fix: issue.fix || "",
    source: "ai",
  }));

  const lint = arr(report.rules?.findings).map((finding, index) => ({
    id: finding.id || `LINT-${index + 1}`,
    severity: normalizeSeverity(finding.severity),
    category: finding.category || "General",
    title: finding.title || "Finding",
    section: finding.location?.section || "General",
    quote: finding.evidence || "",
    why: finding.message || "",
    fix: finding.fix || "",
    source: "lint",
  }));

  return [...ai, ...lint].sort((left, right) => {
    const severity = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
    if (severity !== 0) return severity;
    if (left.source !== right.source) return left.source.localeCompare(right.source);
    return left.title.localeCompare(right.title);
  });
}

function countBySeverity(issues) {
  return issues.reduce(
    (counts, issue) => {
      counts[issue.severity] += 1;
      return counts;
    },
    { ERROR: 0, WARN: 0, INFO: 0 },
  );
}

function headlineScore(report) {
  if (report.ai && Number.isFinite(Number(report.ai.overall_score))) {
    return clamp(num(report.ai.overall_score));
  }
  return clamp(num(report.rules?.static_score?.overall));
}

function staticVerdict(score) {
  if (score >= 85) return "The static layer finds a strong, well-structured resume with only minor gaps.";
  if (score >= 70) return "The static layer finds a competent resume with a few clear, fixable gaps.";
  if (score >= 55) return "The static layer finds a usable resume that is losing points on structure, impact or keywords.";
  if (score >= 40) return "The static layer finds weak evidence and several structural gaps that need work.";
  return "The static layer finds major gaps. Fix the errors before sending this resume anywhere.";
}

function scoreLabel(report) {
  return report.ai ? "overall score" : "linter score";
}

function ring(score, label) {
  return `
    <div class="score-ring" data-score-ring data-score="${score}" role="img" aria-label="${esc(label)} ${score} out of 100" style="--score: 0">
      <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <circle class="ring-track" cx="60" cy="60" r="52"></circle>
        <circle class="ring-value" cx="60" cy="60" r="52"></circle>
      </svg>
      <div class="score-value"><strong data-score-number>0</strong><span>/100</span></div>
    </div>`;
}

function renderBanner(report) {
  if (report.ai) return "";
  const reason = report.meta?.ai_error || "The AI review did not run for this report.";
  return `
    <div class="report-banner no-print" role="status">
      <p><strong>Static-only report.</strong> ${esc(reason)} Deterministic checks and keyword coverage are complete; the AI sections are omitted.</p>
      <a class="btn btn-ghost btn-small" href="/analyze">Run the AI review</a>
    </div>`;
}

function renderHero(report) {
  const target = report.target || {};
  const source = report.source || {};
  const staticScore = num(report.rules?.static_score?.overall);
  const issues = collectIssues(report);
  const counts = countBySeverity(issues);
  const coverage = num(report.rules?.keyword_coverage?.coverage_pct);
  const score = headlineScore(report);
  const verdict = report.ai?.verdict || staticVerdict(score);

  const facts = report.ai
    ? [
        ["linter", staticScore, ""],
        ["errors", counts.ERROR, "is-error"],
        ["warnings", counts.WARN, "is-warn"],
        ["infos", counts.INFO, "is-info"],
      ]
    : [
        ["linter", staticScore, ""],
        ["coverage", `${coverage}%`, ""],
        ["errors", counts.ERROR, "is-error"],
        ["warnings", counts.WARN, "is-warn"],
      ];

  const meta = [
    ["file", source.filename || "unknown"],
    ["date", formatDate(report.created_at)],
    ["pages", source.page_count ?? "—"],
    ["words", source.word_count ?? "—"],
    ["model", report.ai ? report.meta?.model || "puter" : "static only"],
    ["run", formatDuration(report.meta?.duration_ms)],
  ];

  return `
    <header class="report-hero">
      <div class="report-hero-main">
        <p class="eyebrow"><span class="eyebrow-mark">$</span> resulint --report</p>
        <h1>${esc(target.domain_label || "Resume")}<span class="report-hero-level"> / ${esc(target.level_label || "unscoped")}</span></h1>
        <p class="report-verdict">${esc(verdict)}</p>
        <div class="report-meta">
          ${meta
            .map(
              ([key, value]) =>
                `<span><span class="meta-key">${esc(key)}</span><span class="meta-value">${esc(value)}</span></span>`,
            )
            .join("")}
        </div>
      </div>
      <div class="score-panel">
        ${ring(score, scoreLabel(report))}
        <div class="score-panel-copy">
          <p class="panel-label">${scoreLabel(report)}</p>
          <p class="score-caption">${report.ai ? `AI rubric · ${esc(report.meta?.model || "puter")}` : "deterministic · no AI review"}</p>
          <div class="score-facts">
            ${facts
              .map(
                ([label, value, className]) =>
                  `<div class="${className}"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`,
              )
              .join("")}
          </div>
        </div>
      </div>
    </header>`;
}

function renderToolbar(report) {
  const score = headlineScore(report);
  return `
    <div class="report-toolbar no-print">
      <span class="toolbar-label">report.md · ${score}/100</span>
      <div class="toolbar-actions">
        <button class="btn btn-ghost btn-small" type="button" data-action="copy">Copy Markdown</button>
        <button class="btn btn-ghost btn-small" type="button" data-action="download">Download JSON</button>
        <button class="btn btn-ghost btn-small" type="button" data-action="print">Print / PDF</button>
        <button class="btn btn-quiet btn-small" type="button" data-action="expand">Expand all</button>
        <button class="btn btn-quiet btn-small" type="button" data-action="collapse">Collapse all</button>
      </div>
    </div>`;
}

function breakdownRows(rows, source) {
  return rows
    .map(([key, label]) => {
      const raw = source?.[key];
      const item = typeof raw === "number" ? { score: raw } : raw || {};
      const score = clamp(num(item.score));
      const note = item.note ? `<p class="breakdown-note">${esc(item.note)}</p>` : "";
      return `
        <div class="breakdown-item">
          <div class="breakdown-row">
            <span class="breakdown-label">${esc(label)}</span>
            <div class="breakdown-track"><div class="breakdown-fill" data-fill="${score}" style="--value: 0"></div></div>
            <span class="breakdown-score">${score}</span>
          </div>
          ${note}
        </div>`;
    })
    .join("");
}

function renderBreakdown(report) {
  const aiBlock = report.ai
    ? `
      <div class="breakdown-block">
        <h3>AI rubric</h3>
        <p>Judgment against the ${esc(report.target?.level_label || "chosen")} rubric. This is the headline score.</p>
        <div class="breakdown">${breakdownRows(AI_BREAKDOWN, report.ai.breakdown)}</div>
      </div>`
    : "";

  const staticBlock = `
    <div class="breakdown-block">
      <h3>Linter score</h3>
      <p>Deterministic signals. The same resume and target should produce the same number.</p>
      <div class="breakdown">${breakdownRows(STATIC_BREAKDOWN, report.rules?.static_score?.breakdown)}</div>
    </div>`;

  return `<div class="breakdown-grid${report.ai ? "" : " is-single"}">${aiBlock}${staticBlock}</div>`;
}

function renderChecks(report) {
  const stats = report.rules?.stats || {};
  const coverage = report.rules?.keyword_coverage || {};
  const contact = stats.contact || report.extraction?.contact_info_found || {};
  const sections = report.rules?.sections || report.extraction?.detected_sections || {};
  const layout = stats.layout || report.extraction?.layout || {};
  const links = arr(report.extraction?.links_found);
  const warnings = arr(report.extraction?.warnings);

  const statItems = [
    ["pages", stats.page_count ?? report.source?.page_count ?? "—"],
    ["words", stats.word_count ?? "—"],
    ["bullets", stats.bullet_count ?? "—"],
    ["quantified", `${num(stats.quantification_pct)}%`],
    ["weak verbs", stats.weak_verbs ?? 0],
    ["passive voice", stats.passive_voice ?? 0],
    ["buzzword lines", stats.buzzwords ?? 0],
    ["coverage", `${num(coverage.coverage_pct)}%`],
  ];

  const contactRows = CONTACT_ROWS.map(([key, label]) => {
    const found = Boolean(contact[key]);
    return `<li class="check-row"><span>${esc(label)}</span>${
      found
        ? '<span class="chip chip-found">found</span>'
        : '<span class="chip chip-missing">missing</span>'
    }</li>`;
  }).join("");

  const sectionRows = SECTION_ROWS.map(([key, label]) => {
    const section = sections[key] || {};
    const found = Boolean(section.found);
    return `<li class="check-row"><span>${esc(label)}</span>${
      found
        ? `<span class="chip chip-found">[x] ${section.line ? `line ${esc(section.line)}` : "found"}</span>`
        : '<span class="chip chip-missing">[ ] missing</span>'
    }</li>`;
  }).join("");

  const layoutFlags = [
    ["tables", layout.tables ?? 0],
    ["columns suspected", layout.columns_suspected ? "yes" : "no"],
    ["odd characters", layout.odd_char_count ?? 0],
    ["long lines", layout.long_lines ?? 0],
  ]
    .map(([label, value]) => `<span class="chip">${esc(label)}: <strong>${esc(value)}</strong></span>`)
    .join("");

  const linksBlock = links.length
    ? `<div class="chip-list">${links
        .map((link) => `<span class="chip chip-found">${esc(link)}</span>`)
        .join("")}</div>`
    : '<p class="muted check-note">No links were extracted.</p>';

  const warningsBlock = warnings.length
    ? `<ul class="check-list">${warnings.map((warning) => `<li>${esc(warning)}</li>`).join("")}</ul>`
    : '<p class="muted check-note">No extraction warnings.</p>';

  return `
    <div class="static-stats">
      ${statItems
        .map(
          ([label, value]) =>
            `<div class="static-stat"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`,
        )
        .join("")}
    </div>
    <div class="check-grid">
      <div class="check-block">
        <h3>Contact paths</h3>
        <ul class="check-rows">${contactRows}</ul>
      </div>
      <div class="check-block">
        <h3>Section checklist</h3>
        <ul class="check-rows">${sectionRows}</ul>
      </div>
    </div>
    <div class="check-grid">
      <div class="check-block">
        <h3>ATS layout signals</h3>
        <div class="chip-list">${layoutFlags}</div>
        <p class="muted check-note">Tables, suspected columns and unusual characters can change how an ATS reads the page.</p>
      </div>
      <div class="check-block">
        <h3>Links and extraction notes</h3>
        ${linksBlock}
        ${warningsBlock}
      </div>
    </div>`;
}

function renderIssues(report) {
  const issues = collectIssues(report);
  if (!issues.length) {
    return '<div class="issue-empty">No issues were found. That is rare; check that the resume text extracted cleanly.</div>';
  }

  const counts = countBySeverity(issues);
  const buttons = [
    ["ALL", "all", issues.length],
    ["ERROR", "errors", counts.ERROR],
    ["WARN", "warnings", counts.WARN],
    ["INFO", "infos", counts.INFO],
  ]
    .map(
      ([value, label, count], index) =>
        `<button class="filter-btn" type="button" data-filter-sev="${value}" aria-pressed="${index === 0}">${label} <span class="filter-count">${count}</span></button>`,
    )
    .join("");

  const rows = issues
    .map(
      (issue) => `
      <tr data-issue-row data-severity="${issue.severity}" data-source="${issue.source}">
        <td><span class="badge ${badgeClass(issue.severity)}">${issue.severity}</span></td>
        <td><span class="issue-source">${issue.source === "ai" ? "ai" : "lint"}</span></td>
        <td><span class="issue-section">${esc(issue.category)}</span></td>
        <td>
          <span class="issue-title">${esc(issue.title)}</span>
          ${issue.quote ? `<span class="issue-quote">"${esc(issue.quote)}"</span>` : ""}
        </td>
        <td><span class="issue-why">${esc(issue.why)}</span></td>
        <td><span class="issue-fix">${esc(issue.fix)}</span></td>
      </tr>`,
    )
    .join("");

  return `
    <div class="issue-filters no-print" data-issue-filters>
      <div class="issue-filter-group" role="group" aria-label="Filter issues by severity">${buttons}</div>
      <label class="sr-only" for="issue-source">Filter issues by source</label>
      <select id="issue-source" data-filter-source>
        <option value="all">all sources</option>
        <option value="ai">AI review</option>
        <option value="lint">linter</option>
      </select>
      <span class="issue-visible" data-issue-visible>${issues.length} shown</span>
    </div>
    <div class="issue-table-wrap">
      <table class="issue-table">
        <caption class="sr-only">Resume issues from the linter and the AI review</caption>
        <thead>
          <tr><th scope="col">sev</th><th scope="col">source</th><th scope="col">category</th><th scope="col">issue</th><th scope="col">why</th><th scope="col">fix</th></tr>
        </thead>
        <tbody data-issue-body>${rows}</tbody>
      </table>
    </div>
    <p class="issue-empty" data-issue-empty hidden>No issues match these filters.</p>`;
}

function renderStrengths(report) {
  const strengths = arr(report.ai?.strengths);
  if (!strengths.length) return '<p class="muted">The AI review did not return strengths.</p>';
  return `<div class="strength-grid">${strengths
    .map(
      (strength) => `
      <article class="strength-card">
        <h3>${esc(strength.title)}</h3>
        <p>${esc(strength.why)}</p>
        ${strength.evidence ? `<span class="strength-evidence">"${esc(strength.evidence)}"</span>` : ""}
      </article>`,
    )
    .join("")}</div>`;
}

function renderRewrites(report) {
  const rewrites = arr(report.ai?.bullet_rewrites);
  if (!rewrites.length) return '<p class="muted">The AI review did not return bullet rewrites.</p>';
  return `<div class="rewrite-list">${rewrites
    .map(
      (rewrite) => `
      <article class="rewrite">
        <div class="rewrite-head"><strong>${esc(rewrite.section || "Experience")}</strong><span>rewrite</span></div>
        <div class="diff-block">
          <div class="diff-line diff-minus"><span class="diff-sign">-</span><span>${esc(rewrite.original)}</span></div>
          <div class="diff-line diff-plus"><span class="diff-sign">+</span><span>${esc(rewrite.improved)}</span></div>
        </div>
        <div class="rewrite-technique">technique: ${esc(rewrite.technique || "XYZ")} · facts preserved · metric placeholders marked [add metric]</div>
      </article>`,
    )
    .join("")}</div>`;
}

function renderSkills(report) {
  const gap = report.ai?.skills_gap || {};
  const coverage = report.rules?.keyword_coverage || {};
  const present = dedupe(
    arr(gap.present).length
      ? gap.present
      : [...arr(coverage.must_have_found), ...arr(coverage.nice_to_have_found)],
  );
  const missingMust = dedupe(
    arr(gap.missing_must_have).length ? gap.missing_must_have : coverage.must_have_missing,
  );
  const nice = dedupe(arr(gap.nice_to_have).length ? gap.nice_to_have : coverage.nice_to_have_missing);

  return `
    <div class="skill-columns">
      <div><h3>Present</h3>${chips(present, "chip-found")}</div>
      <div><h3>Missing must-have</h3>${chips(missingMust, "chip-missing")}</div>
      <div><h3>Nice to have</h3>${chips(nice)}</div>
    </div>`;
}

function renderKeywords(report) {
  const coverage = report.rules?.keyword_coverage || {};
  const pct = clamp(num(coverage.coverage_pct));
  const mustFound = arr(coverage.must_have_found).length;
  const mustTotal = num(coverage.must_have_total);
  const heatmap = report.ai?.keyword_heatmap;
  const heatmapGroups = heatmap
    ? [
        ["AI heatmap found", heatmap.found, "chip-found"],
        ["AI heatmap missing", heatmap.missing, "chip-missing"],
      ]
    : [];
  const groups = [
    ...heatmapGroups,
    ["Core found", coverage.found, "chip-found"],
    ["Core missing", coverage.missing, "chip-missing"],
    ["Must-have found", coverage.must_have_found, "chip-found"],
    ["Must-have missing", coverage.must_have_missing, "chip-missing"],
    ["Level found", coverage.level_found, "chip-found"],
    ["Level missing", coverage.level_missing, "chip-missing"],
    ["Nice-to-have found", coverage.nice_to_have_found, "chip-found"],
    ["Nice-to-have missing", coverage.nice_to_have_missing, "chip-missing"],
  ];

  return `
    <div class="coverage-head">
      <span class="breakdown-label">Keyword coverage</span>
      <strong>${pct}%</strong>
    </div>
    <div class="meter" style="--value: ${pct}"><span></span></div>
    <p class="muted check-note">${mustFound} of ${mustTotal || 0} must-have terms for ${esc(
      coverage.domain_label || report.target?.domain_label || "this target",
    )} were found. Only add a term when it is true.</p>
    <div class="keyword-groups">
      ${groups
        .map(
          ([label, values, className]) =>
            `<div class="keyword-group"><h3>${esc(label)}</h3>${chips(values, className)}</div>`,
        )
        .join("")}
    </div>`;
}

function renderFeedback(report) {
  const feedback = report.ai?.section_feedback || {};
  const rows = [
    ["summary", "Summary"],
    ["skills", "Skills"],
    ["experience", "Experience"],
    ["projects", "Projects"],
    ["education", "Education"],
  ];
  return `<div class="section-feedback">${rows
    .map(
      ([key, label]) =>
        `<div><h3>${esc(label)}</h3><p>${esc(feedback[key] || "Not provided.")}</p></div>`,
    )
    .join("")}</div>`;
}

function renderRedFlags(report) {
  const flags = arr(report.ai?.red_flags);
  if (!flags.length) return '<p class="muted">No red flags were returned.</p>';
  return `<ul class="red-flag-list">${flags
    .map(
      (flag) =>
        `<li><strong>${esc(flag.flag)}</strong>${flag.evidence ? `<span>"${esc(flag.evidence)}"</span>` : ""}</li>`,
    )
    .join("")}</ul>`;
}

function renderRoleFit(report) {
  const fit = report.ai?.role_fit || {};
  const target = clamp(num(fit.target_fit));
  const titles = arr(fit.suggested_titles);
  const rows = titles.length
    ? titles
        .map((title) => {
          const score = clamp(num(title.fit));
          return `
            <div class="role-title-row">
              <span>${esc(title.title)}</span>
              <div class="breakdown-track"><div class="breakdown-fill" data-fill="${score}" style="--value: 0"></div></div>
              <strong>${score}</strong>
            </div>`;
        })
        .join("")
    : '<p class="muted">No alternative titles were suggested.</p>';

  return `
    <div class="role-fit">
      <div class="role-fit-number"><strong>${target}</strong><span>target fit /100</span></div>
      <div class="role-titles">${rows}</div>
    </div>`;
}

function renderActionPlan(report) {
  const plan = report.ai?.action_plan || {};
  const columns = [
    ["Today", plan.today],
    ["This week", plan.this_week],
    ["Long term", plan.long_term],
  ];
  return `<div class="action-columns">${columns
    .map(
      ([label, items]) => `
      <div>
        <h3>${esc(label)}</h3>
        ${
          arr(items).length
            ? `<ul class="check-list check-list-roomy">${arr(items)
                .map((item) => `<li>${esc(item)}</li>`)
                .join("")}</ul>`
            : '<p class="muted">No tasks returned.</p>'
        }
      </div>`,
    )
    .join("")}</div>`;
}

function renderRecommendations(report) {
  const recommendations = report.ai?.recommendations || {};
  const columns = [
    ["Projects", recommendations.projects],
    ["Certifications", recommendations.certifications],
    ["Resources", recommendations.resources],
  ];
  return `<div class="action-columns">${columns
    .map(
      ([label, items]) => `
      <div>
        <h3>${esc(label)}</h3>
        ${
          arr(items).length
            ? `<ul class="check-list check-list-roomy">${arr(items)
                .map((item) => `<li>${esc(item)}</li>`)
                .join("")}</ul>`
            : '<p class="muted">No recommendations returned.</p>'
        }
      </div>`,
    )
    .join("")}</div>`;
}

function renderSummaries(report) {
  const variants = arr(report.ai?.summary_variants);
  if (!variants.length) return '<p class="muted">The AI review did not return summary variants.</p>';
  return `<div class="summary-variants">${variants
    .map(
      (text, index) => `
      <article class="summary-variant">
        <p>${esc(text)}</p>
        <div class="variant-actions">
          <button class="btn btn-quiet btn-small" type="button" data-copy="${escapeAttr(text)}">Copy variant ${index + 1}</button>
        </div>
      </article>`,
    )
    .join("")}</div>`;
}

function renderInterview(report) {
  const questions = arr(report.ai?.interview_questions);
  if (!questions.length) return '<p class="muted">The AI review did not return interview questions.</p>';
  return `<ol class="interview-list">${questions.map((question) => `<li>${esc(question)}</li>`).join("")}</ol>`;
}

function renderFooter(report) {
  return `<p class="report-footer-note">Generated ${esc(dateTime(report.created_at))} · ResuLint v${esc(
    report.app_version || "1.0.0",
  )} · report ${esc(report.id || "unknown")} · static checks ran on the server; the AI review ran in this browser. This report is stored in this browser only.</p>`;
}

function section(key, index, title, body, open = false) {
  return `
    <details class="report-section" id="sec-${key}" data-report-section${open ? " open" : ""}>
      <summary><span class="section-index">${pad(index)}</span><h2>${esc(title)}</h2></summary>
      <div class="section-body">${body}</div>
    </details>`;
}

function renderNav(report, entries) {
  const score = headlineScore(report);
  return `
    <div class="nav-score"><strong>${score}</strong><span>${scoreLabel(report)} /100</span></div>
    <p class="panel-label">sections</p>
    ${entries
      .map(
        ([key, title], index) =>
          `<a href="#sec-${key}" data-nav-link>${pad(index + 1)} ${esc(title)}</a>`,
      )
      .join("")}`;
}

export function renderReport(report, { root, nav }) {
  const entries = [];
  const sections = [];
  let index = 0;
  const issues = collectIssues(report);

  const add = (key, title, body, open = false) => {
    index += 1;
    entries.push([key, title]);
    sections.push(section(key, index, title, body, open));
  };

  add("score", "Score breakdown", renderBreakdown(report), true);
  add("checks", "Deterministic checks", renderChecks(report), true);
  add("issues", `Issues (${issues.length})`, renderIssues(report), true);

  if (report.ai) {
    add("strengths", "Strengths", renderStrengths(report));
  }

  if (report.ai) {
    add("rewrites", "Bullet rewrites", renderRewrites(report));
  }

  add("skills", "Skills gap", renderSkills(report));
  add("keywords", "Keyword coverage", renderKeywords(report));

  if (report.ai) {
    add("feedback", "Section feedback", renderFeedback(report));
    add("redflags", "Red flags", renderRedFlags(report));
    add("rolefit", "Role fit", renderRoleFit(report));
    add("action", "Action plan", renderActionPlan(report));
    add("recommendations", "Recommendations", renderRecommendations(report));
    add("summaries", "Summary variants", renderSummaries(report));
    add("interview", "Interview questions", renderInterview(report));
  }

  root.innerHTML = [
    renderBanner(report),
    renderHero(report),
    renderToolbar(report),
    ...sections,
    renderFooter(report),
  ].join("");

  nav.innerHTML = renderNav(report, entries);
  nav.classList.add("report-nav");
}

function setActiveNav(nav, id) {
  nav.querySelectorAll("[data-nav-link]").forEach((link) => {
    const active = link.getAttribute("href") === `#${id}`;
    link.classList.toggle("is-active", active);
    if (active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
}

function animateScores(root) {
  const scoreRing = root.querySelector("[data-score-ring]");
  if (scoreRing) {
    const target = clamp(num(scoreRing.dataset.score));
    const number = scoreRing.querySelector("[data-score-number]");
    requestAnimationFrame(() => {
      scoreRing.style.setProperty("--score", target);
      animateCount(number, target, 900);
    });
  }

  root.querySelectorAll("[data-fill]").forEach((fill) => {
    const value = clamp(num(fill.dataset.fill));
    requestAnimationFrame(() => fill.style.setProperty("--value", value));
  });
}

function applyIssueFilters(root) {
  const buttons = Array.from(root.querySelectorAll("[data-filter-sev]"));
  const source = root.querySelector("[data-filter-source]");
  const rows = Array.from(root.querySelectorAll("[data-issue-row]"));
  const empty = root.querySelector("[data-issue-empty]");
  const visible = root.querySelector("[data-issue-visible]");
  if (!rows.length) return;

  const apply = () => {
    const active = buttons.find((button) => button.getAttribute("aria-pressed") === "true");
    const severity = active?.dataset.filterSev || "ALL";
    const sourceValue = source?.value || "all";
    let shown = 0;

    rows.forEach((row) => {
      const matchSeverity = severity === "ALL" || row.dataset.severity === severity;
      const matchSource = sourceValue === "all" || row.dataset.source === sourceValue;
      const show = matchSeverity && matchSource;
      row.hidden = !show;
      if (show) shown += 1;
    });

    if (empty) empty.hidden = shown > 0;
    if (visible) visible.textContent = `${shown} shown`;
  };

  buttons.forEach((button) => {
    button.addEventListener("click", () => {
      buttons.forEach((other) => other.setAttribute("aria-pressed", String(other === button)));
      apply();
    });
  });
  source?.addEventListener("change", apply);
  apply();
}

function wireNav(nav) {
  nav.addEventListener("click", (event) => {
    const link = event.target.closest('a[href^="#"]');
    if (!link) return;
    const target = document.querySelector(link.getAttribute("href"));
    if (target instanceof HTMLDetailsElement) target.open = true;
  });

  if (!("IntersectionObserver" in globalThis)) return;
  const links = Array.from(nav.querySelectorAll("[data-nav-link]"));
  const sections = Array.from(document.querySelectorAll("[data-report-section]"));
  if (!sections.length) return;

  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top);
      if (visible.length) setActiveNav(nav, visible[0].target.id);
    },
    { rootMargin: "-18% 0px -66% 0px", threshold: 0 },
  );
  sections.forEach((item) => observer.observe(item));

  if (links.length) setActiveNav(nav, sections[0].id);
}

function wirePrint(root) {
  let openStates = [];

  const openAll = () => {
    const details = Array.from(root.querySelectorAll("details"));
    openStates = details.map((item) => item.open);
    details.forEach((item) => {
      item.open = true;
    });
  };

  const restore = () => {
    root.querySelectorAll("details").forEach((item, index) => {
      if (typeof openStates[index] === "boolean") item.open = openStates[index];
    });
  };

  globalThis.addEventListener("beforeprint", openAll);
  globalThis.addEventListener("afterprint", restore);
}

export function enhanceReport(report, { root, nav }) {
  animateScores(root);
  applyIssueFilters(root);
  wireNav(nav);
  wirePrint(root);

  root.addEventListener("click", async (event) => {
    const action = event.target.closest("[data-action]");
    if (action) {
      const name = action.dataset.action;
      if (name === "copy") {
        const copied = await copyText(buildMarkdown(report));
        showToast(copied ? "Report copied as Markdown." : "Could not copy the report.", { error: !copied });
      } else if (name === "download") {
        const target = report.target?.domain_label || "resume";
        const stamp = /^\d{4}-\d{2}-\d{2}/.test(String(report.created_at || ""))
          ? String(report.created_at).slice(0, 10)
          : "report";
        const filename = `resulint-${slugify(target)}-${stamp}.json`;
        downloadFile(filename, JSON.stringify(report, null, 2), "application/json");
        showToast("JSON report downloaded.");
      } else if (name === "print") {
        window.print();
      } else if (name === "expand" || name === "collapse") {
        root.querySelectorAll("details").forEach((details) => {
          details.open = name === "expand";
        });
      }
      return;
    }

    const copy = event.target.closest("[data-copy]");
    if (copy) {
      const copied = await copyText(copy.dataset.copy || "");
      showToast(copied ? "Copied to clipboard." : "Could not copy.", { error: !copied });
    }
  });
}

export function buildMarkdown(report) {
  const target = report.target || {};
  const source = report.source || {};
  const stats = report.rules?.stats || {};
  const coverage = report.rules?.keyword_coverage || {};
  const staticScore = report.rules?.static_score || {};
  const ai = report.ai;
  const issues = collectIssues(report);
  const counts = countBySeverity(issues);
  const score = headlineScore(report);
  const lines = [];

  lines.push(`# ResuLint report: ${target.domain_label || "Resume"}`);
  lines.push("");
  lines.push(`- Target: ${target.domain_label || "—"} / ${target.level_label || "—"}`);
  lines.push(`- Generated: ${dateTime(report.created_at)}`);
  lines.push(`- File: ${source.filename || "—"} (${source.page_count ?? "—"} page(s), ${source.word_count ?? "—"} words)`);
  lines.push(`- ${ai ? "Overall score" : "Linter score"}: ${score}/100`);
  if (ai) lines.push(`- Linter score: ${clamp(num(staticScore.overall))}/100`);
  lines.push(`- Issues: ${counts.ERROR} errors, ${counts.WARN} warnings, ${counts.INFO} infos`);
  lines.push("");

  if (ai?.verdict) {
    lines.push(`> ${ai.verdict}`);
    lines.push("");
  }

  lines.push("## Scores");
  lines.push("");
  if (ai) {
    lines.push("| Dimension | Score | Note |");
    lines.push("| --- | --- | --- |");
    AI_BREAKDOWN.forEach(([key, label]) => {
      const item = ai.breakdown?.[key] || {};
      lines.push(`| ${label} | ${clamp(num(item.score))} | ${String(item.note || "").replaceAll("|", "\\|")} |`);
    });
  }
  lines.push("");
  lines.push("| Linter area | Score |");
  lines.push("| --- | --- |");
  STATIC_BREAKDOWN.forEach(([key, label]) => {
    lines.push(`| ${label} | ${clamp(num(staticScore.breakdown?.[key]))} |`);
  });
  lines.push("");

  lines.push("## Deterministic checks");
  lines.push("");
  lines.push(`- Pages: ${stats.page_count ?? "—"}`);
  lines.push(`- Words: ${stats.word_count ?? "—"}`);
  lines.push(`- Bullets: ${stats.bullet_count ?? "—"}`);
  lines.push(`- Quantified bullets: ${num(stats.quantification_pct)}%`);
  lines.push(`- Weak verbs: ${stats.weak_verbs ?? 0}`);
  lines.push(`- Passive voice: ${stats.passive_voice ?? 0}`);
  lines.push(`- Buzzword lines: ${stats.buzzwords ?? 0}`);
  lines.push(`- Keyword coverage: ${num(coverage.coverage_pct)}%`);
  lines.push("");

  const contact = stats.contact || {};
  lines.push("### Contact paths");
  lines.push("");
  CONTACT_ROWS.forEach(([key, label]) => {
    lines.push(`- ${label}: ${contact[key] ? "found" : "missing"}`);
  });
  lines.push("");

  const sections = report.rules?.sections || {};
  lines.push("### Sections");
  lines.push("");
  SECTION_ROWS.forEach(([key, label]) => {
    const item = sections[key] || {};
    lines.push(`- ${label}: ${item.found ? `found${item.line ? ` (line ${item.line})` : ""}` : "missing"}`);
  });
  lines.push("");

  lines.push("## Issues");
  lines.push("");
  if (!issues.length) {
    lines.push("No issues found.");
  } else {
    issues.forEach((issue) => {
      lines.push(`- **${issue.severity}** [${issue.source}] ${issue.title} — ${issue.category} / ${issue.section}`);
      if (issue.quote) lines.push(`  - Quote: "${issue.quote}"`);
      if (issue.why) lines.push(`  - Why: ${issue.why}`);
      if (issue.fix) lines.push(`  - Fix: ${issue.fix}`);
    });
  }
  lines.push("");

  const gap = ai?.skills_gap || {};
  const present = arr(gap.present).length
    ? gap.present
    : [...arr(coverage.must_have_found), ...arr(coverage.nice_to_have_found)];
  const missingMust = arr(gap.missing_must_have).length
    ? gap.missing_must_have
    : arr(coverage.must_have_missing);
  const niceToHave = arr(gap.nice_to_have).length
    ? gap.nice_to_have
    : arr(coverage.nice_to_have_missing);

  lines.push("## Skills gap");
  lines.push("");
  lines.push(`- Present: ${dedupe(present).join(", ") || "—"}`);
  lines.push(`- Missing must-have: ${dedupe(missingMust).join(", ") || "—"}`);
  lines.push(`- Nice to have: ${dedupe(niceToHave).join(", ") || "—"}`);
  lines.push("");

  lines.push("## Keyword coverage");
  lines.push("");
  lines.push(`- Coverage: ${num(coverage.coverage_pct)}%`);
  lines.push(`- Must-have found: ${arr(coverage.must_have_found).join(", ") || "—"}`);
  lines.push(`- Must-have missing: ${arr(coverage.must_have_missing).join(", ") || "—"}`);
  lines.push(`- Nice-to-have missing: ${arr(coverage.nice_to_have_missing).join(", ") || "—"}`);
  lines.push("");

  if (ai) {
    lines.push("## Strengths");
    lines.push("");
    arr(ai.strengths).forEach((item) => {
      lines.push(`- **${item.title}** — ${item.why}${item.evidence ? ` ("${item.evidence}")` : ""}`);
    });
    lines.push("");

    lines.push("## Bullet rewrites");
    lines.push("");
    arr(ai.bullet_rewrites).forEach((item) => {
      lines.push(`### ${item.section || "Experience"} (${item.technique || "XYZ"})`);
      lines.push("");
      lines.push(`- Original: ${item.original}`);
      lines.push(`- Improved: ${item.improved}`);
      lines.push("");
    });

    lines.push("## Section feedback");
    lines.push("");
    ["summary", "skills", "experience", "projects", "education"].forEach((key) => {
      const label = key.charAt(0).toUpperCase() + key.slice(1);
      lines.push(`- **${label}**: ${ai.section_feedback?.[key] || "—"}`);
    });
    lines.push("");

    lines.push("## Red flags");
    lines.push("");
    arr(ai.red_flags).forEach((item) => {
      lines.push(`- ${item.flag}${item.evidence ? ` ("${item.evidence}")` : ""}`);
    });
    lines.push("");

    lines.push("## Role fit");
    lines.push("");
    lines.push(`- Target fit: ${clamp(num(ai.role_fit?.target_fit))}/100`);
    arr(ai.role_fit?.suggested_titles).forEach((item) => {
      lines.push(`- ${item.title}: ${clamp(num(item.fit))}/100`);
    });
    lines.push("");

    lines.push("## Action plan");
    lines.push("");
    ["today", "this_week", "long_term"].forEach((key) => {
      const label = key.replace("_", " ");
      lines.push(`### ${label}`);
      lines.push("");
      arr(ai.action_plan?.[key]).forEach((item) => lines.push(`- ${item}`));
      lines.push("");
    });

    lines.push("## Recommendations");
    lines.push("");
    ["projects", "certifications", "resources"].forEach((key) => {
      lines.push(`### ${key}`);
      lines.push("");
      arr(ai.recommendations?.[key]).forEach((item) => lines.push(`- ${item}`));
      lines.push("");
    });

    lines.push("## Summary variants");
    lines.push("");
    arr(ai.summary_variants).forEach((variant, index) => {
      lines.push(`${index + 1}. ${variant}`);
    });
    lines.push("");

    lines.push("## Interview questions");
    lines.push("");
    arr(ai.interview_questions).forEach((question, index) => {
      lines.push(`${index + 1}. ${question}`);
    });
    lines.push("");
  } else {
    lines.push("## AI review");
    lines.push("");
    lines.push(`Not available. ${report.meta?.ai_error || "The static checks completed without the AI layer."}`);
    lines.push("");
  }

  lines.push("---");
  lines.push(`Generated by ResuLint v${report.app_version || "1.0.0"}. Static checks ran on the server; the AI review ran in the browser.`);
  return lines.join("\n");
}
