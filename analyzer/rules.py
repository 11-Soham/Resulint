"""Rule-based resume checks.

Every finding is deterministic, evidence-backed where possible, and written so
a human can act on it without reading the source. The AI layer receives this
output as context, but the report always shows these findings separately.
"""

from __future__ import annotations

import math
import re
from datetime import date, timedelta
from typing import Any

from analyzer.config import ACTION_VERBS, get_domain, get_keyword_bank, get_level
from analyzer.extract import (
    detect_layout,
    detect_sections,
    find_contact_info,
    find_links,
    normalize_text,
    word_count,
)
from analyzer.scoring import compute_static_score

SECTION_LABELS = {
    "summary": "Summary",
    "skills": "Skills",
    "experience": "Experience",
    "projects": "Projects",
    "education": "Education",
    "certifications": "Certifications",
}

TECH_GROUPS = {"Data & AI", "Software", "Infra & Security"}

BULLET_RE = re.compile(r"^\s*(?:[•▪◦‣●○*+\-–—]|\d{1,2}[.)])\s+(.+)$")
PASSIVE_RE = re.compile(
    r"\b(?:was|were|been|being|is|are|be)\s+(?:\w+ed|done|made|built|given|taken|written|led|run|set|shown|known|seen)\b",
    re.IGNORECASE,
)
FIRST_PERSON_RE = re.compile(r"\b(?:I|me|my|mine|we|our|us)\b")
DATE_NOISE_RE = re.compile(
    r"\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s*(?:19|20)\d{2}\b"
    r"|\b(?:19|20)\d{2}\b"
    r"|\b\d{1,2}/(?:19|20)\d{2}\b",
    re.IGNORECASE,
)
METRIC_RE = re.compile(
    r"(?:\d+(?:[.,]\d+)?\s*%|\$\s*\d|₹\s*\d|€\s*\d|£\s*\d"
    r"|\b\d+(?:\.\d+)?\s*(?:k|m|bn|million|billion|thousand|x|users|customers|clients|records|rows|requests|transactions|hours|days|weeks|months|years|projects|tickets|accounts|stores|markets|countries)\b"
    r"|\b\d{2,}\b)",
    re.IGNORECASE,
)

MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}
MONTH_PATTERN = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|"
    r"jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?"
)
DATE_TOKEN = rf"(?:(?:{MONTH_PATTERN}\s*)?(?:19|20)\d{{2}}|\d{{1,2}}/(?:19|20)\d{{2}})"
DATE_RANGE_RE = re.compile(
    rf"({DATE_TOKEN})\s*(?:-|–|—|to|until)\s*({DATE_TOKEN}|present|current|now)",
    re.IGNORECASE,
)


def _dedupe(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        key = value.lower()
        if key not in seen:
            seen.add(key)
            result.append(value)
    return result


def _normalize_keyword_text(value: str) -> str:
    value = value.lower().replace("&", " and ")
    value = re.sub(r"[^a-z0-9+#.]+", " ", value)
    return re.sub(r"\s+", " ", value).strip()


def keyword_present(text: str, keyword: str) -> bool:
    """Match a keyword phrase while allowing punctuation and spacing variants."""
    haystack = _normalize_keyword_text(text)
    needle = _normalize_keyword_text(keyword)
    if not needle:
        return False
    pattern = re.escape(needle).replace(r"\ ", r"\s+")
    return re.search(rf"(?<![a-z0-9]){pattern}(?![a-z0-9])", haystack) is not None


def _section_for_line(sections: dict[str, Any], line: int | None) -> str:
    if not line:
        return "General"
    candidates = [
        (section["line"], name)
        for name, section in sections.items()
        if section.get("found") and section.get("line") and section["line"] <= line
    ]
    if not candidates:
        return "Header"
    return SECTION_LABELS.get(max(candidates)[1], "General")


def _parse_date_token(token: str, is_end: bool) -> date | None:
    value = token.lower().strip().rstrip(".")
    if value in {"present", "current", "now"}:
        return date.today()
    numeric = re.match(r"(\d{1,2})/(\d{4})", value)
    if numeric:
        month, year = int(numeric.group(1)), int(numeric.group(2))
        if 1 <= month <= 12:
            return date(year, month, 1)
    named = re.match(r"([a-z]+)\.?\s*(\d{4})", value)
    if named:
        month = MONTHS.get(named.group(1)[:3], 1)
        return date(int(named.group(2)), month, 1)
    year_match = re.search(r"(?:19|20)\d{2}", value)
    if year_match:
        year = int(year_match.group(0))
        return date(year, 12 if is_end else 1, 1)
    return None


def _extract_date_ranges(
    lines: list[str],
    sections: dict[str, Any],
) -> tuple[list[dict[str, Any]], bool, bool, list[dict[str, Any]]]:
    experience = sections.get("experience", {})
    start_line = experience["line"] if experience.get("found") else 1
    later_lines = [
        section["line"]
        for section in sections.values()
        if section.get("found") and section.get("line") and section["line"] > start_line
    ]
    end_line = min(later_lines) - 1 if later_lines else len(lines)
    end_line = max(start_line, min(end_line, len(lines)))

    ranges: list[dict[str, Any]] = []
    invalid: list[dict[str, Any]] = []
    has_month = False
    has_numeric = False

    for line_number in range(start_line, end_line + 1):
        line = lines[line_number - 1]
        for match in DATE_RANGE_RE.finditer(line):
            raw_start, raw_end = match.group(1), match.group(2)
            start = _parse_date_token(raw_start, is_end=False)
            end = _parse_date_token(raw_end, is_end=True)
            if not start or not end:
                continue
            if re.search(MONTH_PATTERN, raw_start, re.IGNORECASE) or re.search(
                MONTH_PATTERN, raw_end, re.IGNORECASE
            ):
                has_month = True
            if re.search(r"\d{1,2}/", raw_start) or re.search(r"\d{1,2}/", raw_end):
                has_numeric = True
            entry = {
                "start": start,
                "end": end,
                "line": line_number,
                "raw": match.group(0),
            }
            if end < start:
                invalid.append(entry)
            else:
                ranges.append(entry)

    ranges.sort(key=lambda item: item["start"])
    return ranges, has_month, has_numeric, invalid


def _has_metric(text: str) -> bool:
    without_dates = DATE_NOISE_RE.sub(" ", text)
    return METRIC_RE.search(without_dates) is not None


def _count_skills(lines: list[str], sections: dict[str, Any]) -> int:
    skills = sections.get("skills", {})
    if not skills.get("found"):
        return 0
    start = skills["line"]
    later_lines = [
        section["line"]
        for section in sections.values()
        if section.get("found") and section.get("line") and section["line"] > start
    ]
    end = min(later_lines) - 1 if later_lines else len(lines)
    count = 0
    for line in lines[start:end]:
        if not line.strip():
            continue
        for item in re.split(r"[,;|·•/]", line):
            item = item.strip(" -\t")
            if 1 < len(item) <= 40:
                count += 1
    return count


def analyze_rules(
    text: str,
    domain: str,
    level_id: str,
    page_count: int | None = None,
    layout: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run all deterministic checks and return findings, coverage and a score.

    Raises:
        ValueError: for empty text, an unknown level, or an invalid page count.
    """
    if not isinstance(text, str) or not text.strip():
        raise ValueError("Resume text is required.")
    level = get_level(level_id)
    if not level:
        raise ValueError(f"Unknown experience level: {level_id}")
    if page_count is not None:
        if not isinstance(page_count, int) or not 1 <= page_count <= 20:
            raise ValueError("page_count must be an integer between 1 and 20.")

    text = normalize_text(text)
    lines = text.split("\n")
    sections = detect_sections(text)
    links = find_links(text)
    contact = find_contact_info(text, links)
    layout = {
        "tables": int((layout or {}).get("tables", 0) or 0),
        "columns_suspected": bool((layout or {}).get("columns_suspected", False)),
        "odd_char_count": int((layout or {}).get("odd_char_count", 0) or 0),
        "long_lines": int((layout or {}).get("long_lines", 0) or 0),
    } if layout else detect_layout(text)
    page_count = page_count or max(1, math.ceil(word_count(text) / 500))
    domain_info = get_domain(domain)
    group = domain_info["group"] if domain_info else "Custom"
    is_tech = group in TECH_GROUPS

    findings: list[dict[str, Any]] = []

    def add(
        severity: str,
        category: str,
        title: str,
        message: str,
        fix: str,
        evidence: str = "",
        section: str = "General",
        line: int | None = None,
    ) -> None:
        findings.append(
            {
                "id": f"LINT-{len(findings) + 1:02d}",
                "severity": severity,
                "category": category,
                "title": title,
                "message": message,
                "evidence": evidence,
                "fix": fix,
                "location": {"section": section, "line": line},
            }
        )

    # Contact information -------------------------------------------------
    if not contact["email"]:
        add(
            "ERROR", "Contact", "No email address found",
            "Recruiters and ATS parsers need a reliable contact path. Without an email, the resume is easy to skip.",
            "Add a professional email to the header, for example name@domain.com.",
            section="Header",
        )
    if not contact["phone"]:
        add(
            "WARN", "Contact", "No phone number found",
            "A phone number is still expected by many recruiters, even when most first contact happens by email.",
            "Add a phone number in international format, or remove this check only if your market genuinely does not expect one.",
            section="Header",
        )
    if not contact["linkedin"]:
        add(
            "WARN", "Contact", "No LinkedIn profile found",
            "LinkedIn is the default verification path for most recruiters.",
            "Add a clean linkedin.com/in/... URL to the header.",
            section="Header",
        )
    if not (contact["github"] or contact["portfolio"]):
        add(
            "WARN" if is_tech else "INFO",
            "Contact",
            "No GitHub or portfolio link found",
            "A work sample link is stronger evidence than a list of skills, especially for early-career candidates.",
            "Add a GitHub, portfolio or case-study link that a recruiter can open without signing in.",
            section="Header",
        )

    # Sections and ordering -----------------------------------------------
    found_sections = [
        (section["line"], name)
        for name, section in sections.items()
        if section.get("found") and section.get("line")
    ]
    found_sections.sort()
    if not found_sections:
        add(
            "ERROR", "ATS", "No standard section headings detected",
            "ATS parsers and recruiters both rely on headings such as Experience, Skills and Education.",
            "Add clear headings: Summary, Skills, Experience, Projects, Education.",
            section="Document",
        )
    else:
        if not sections["summary"]["found"]:
            add(
                "WARN", "Structure", "No summary section",
                "A short summary gives the reader a frame before they scan the details.",
                "Add a 2-3 line summary naming your target role, strongest evidence and domain.",
                section="Summary",
            )
        if not sections["skills"]["found"]:
            add(
                "WARN", "Structure", "No skills section",
                "Recruiters and keyword parsers look for a scannable skills block.",
                "Add a Skills section with the tools and methods you can defend in an interview.",
                section="Skills",
            )
        if not sections["experience"]["found"]:
            severity = "INFO" if level_id == "fresher" else "WARN"
            add(
                severity, "Structure", "No experience section",
                "There is no work-experience section to anchor the resume." if level_id != "fresher"
                else "No experience section. At fresher level, projects and internships can carry the resume.",
                "Add internships, freelance work or a projects section with scope and outcomes." if level_id == "fresher"
                else "Add a reverse-chronological Experience section with role, company, dates and outcomes.",
                section="Experience",
            )
        if not sections["projects"]["found"]:
            add(
                "WARN" if level_id == "fresher" else "INFO",
                "Structure", "No projects section",
                "Projects are the main evidence of ability when full-time experience is thin.",
                "Add 2-3 projects with the problem, your contribution, the stack and a result.",
                section="Projects",
            )
        if not sections["education"]["found"]:
            add(
                "WARN", "Structure", "No education section",
                "Education is still a standard filter for many roles and regions.",
                "Add your degree, institution and graduation year, or a certification line if that is your highest credential.",
                section="Education",
            )
        if not sections["certifications"]["found"]:
            add(
                "INFO", "Structure", "No certifications section",
                "Certifications are optional, but a relevant one can help a career-changer or fresher.",
                "Add only certifications that are relevant and current; skip the rest.",
                section="Certifications",
            )

        first_line, first_name = found_sections[0]
        if sections["summary"]["found"] and sections["summary"]["line"] != first_line:
            add(
                "WARN", "Structure", "Summary is not the first section",
                "The summary works best before the body. A late summary reads like an afterthought.",
                "Move the summary directly under your contact header.",
                evidence=sections["summary"].get("title") or "",
                section="Summary",
                line=sections["summary"]["line"],
            )
        if (
            sections["skills"]["found"]
            and sections["experience"]["found"]
            and sections["skills"]["line"] > sections["experience"]["line"]
        ):
            add(
                "INFO", "Structure", "Skills appear after experience",
                "A skills block before experience is easier to scan and helps keyword matching.",
                "Move the skills block above experience unless your experience is the stronger opening.",
                section="Skills",
                line=sections["skills"]["line"],
            )

    # Length --------------------------------------------------------------
    page_limit = int(level.get("page_limit", 1))
    if page_count > page_limit:
        add(
            "WARN", "Length", f"{page_count} pages is over the {page_limit}-page target",
            f"This level is judged at up to {page_limit} page(s). Extra pages dilute the strongest evidence.",
            "Cut older or lower-signal material first. Keep the top third of page one for your strongest proof.",
            section="Document",
        )
    word_low, word_high = level.get("word_target", [350, 900])
    if word_count(text) < word_low:
        add(
            "WARN", "Length", "Resume is sparse",
            f"{word_count(text)} words is below the {word_low}-{word_high} target for this level. There may not be enough evidence to judge.",
            "Add scope, tools and outcomes to existing bullets before adding new sections.",
            section="Document",
        )
    elif word_count(text) > word_high:
        add(
            "WARN", "Length", "Resume is dense",
            f"{word_count(text)} words is above the {word_low}-{word_high} target for this level.",
            "Remove repeated tools and generic responsibilities. Prefer fewer, sharper bullets.",
            section="Document",
        )

    # Bullets and language ------------------------------------------------
    bullets: list[dict[str, Any]] = []
    for line_number, line in enumerate(lines, start=1):
        match = BULLET_RE.match(line)
        if match and len(match.group(1).strip()) >= 3:
            bullets.append({"text": match.group(1).strip(), "line": line_number})

    weak_terms = ACTION_VERBS["weak"]
    weak_re = re.compile(r"^(?:" + "|".join(re.escape(term) for term in weak_terms) + r")\b", re.IGNORECASE)
    buzz_terms = _dedupe(ACTION_VERBS["buzzwords"] + ACTION_VERBS.get("clichés", []))
    buzz_re = re.compile(
        r"(?<![a-z0-9])(?:" + "|".join(re.escape(term) for term in buzz_terms) + r")(?![a-z0-9])",
        re.IGNORECASE,
    )

    weak_bullets = [bullet for bullet in bullets if weak_re.match(bullet["text"])]
    passive_bullets = [bullet for bullet in bullets if PASSIVE_RE.search(bullet["text"])]
    buzz_lines = [
        {"text": line.strip(), "line": line_number}
        for line_number, line in enumerate(lines, start=1)
        if line.strip() and buzz_re.search(line)
    ]
    first_person_lines = [
        {"text": line.strip(), "line": line_number}
        for line_number, line in enumerate(lines, start=1)
        if line.strip() and FIRST_PERSON_RE.search(line)
    ]
    quantified_bullets = [bullet for bullet in bullets if _has_metric(bullet["text"])]
    bullet_words = [len(bullet["text"].split()) for bullet in bullets]
    avg_bullet_words = round(sum(bullet_words) / len(bullet_words), 1) if bullet_words else 0
    quant_pct = round(len(quantified_bullets) / len(bullets) * 100) if bullets else 0

    if not bullets:
        add(
            "WARN", "Impact", "No bullet points found",
            "Dense paragraphs are hard to scan. Bullets make evidence and outcomes easier to compare.",
            "Convert experience and project details into short bullets that start with an action verb.",
            section="Experience",
        )
    else:
        if avg_bullet_words > 30:
            add(
                "WARN", "Language", "Bullets are too long",
                f"Bullets average {avg_bullet_words} words. Long bullets hide the result and invite skimming.",
                "Target 12-24 words per bullet. Put the action first and the outcome last.",
                section="Experience",
            )
        elif avg_bullet_words < 6:
            add(
                "INFO", "Language", "Bullets are very short",
                f"Bullets average {avg_bullet_words} words, which may leave out scope or results.",
                "Add the object, scale and outcome so each bullet proves something.",
                section="Experience",
            )
        if weak_bullets:
            examples = "; ".join(bullet["text"] for bullet in weak_bullets[:3])
            add(
                "WARN", "Language", "Weak verbs weaken ownership",
                f"{len(weak_bullets)} bullet(s) start with a passive or low-ownership phrase: {examples}",
                "Start with a specific verb: built, automated, reduced, analyzed, led, shipped.",
                evidence=weak_bullets[0]["text"],
                section=_section_for_line(sections, weak_bullets[0]["line"]),
                line=weak_bullets[0]["line"],
            )
        if passive_bullets:
            severity = "WARN" if len(passive_bullets) >= 2 else "INFO"
            add(
                severity, "Language", "Passive voice hides the actor",
                f"{len(passive_bullets)} bullet(s) use passive constructions such as 'was asked' or 'was involved'.",
                "Name the action and the actor. 'Automated the weekly report' beats 'was asked to automate the weekly report'.",
                evidence=passive_bullets[0]["text"],
                section=_section_for_line(sections, passive_bullets[0]["line"]),
                line=passive_bullets[0]["line"],
            )
        if buzz_lines:
            add(
                "WARN", "Language", "Buzzwords and clichés found",
                f"{len(buzz_lines)} line(s) rely on generic language that does not differentiate you.",
                "Replace claims with evidence: what you built, for whom, at what scale, with what result.",
                evidence=buzz_lines[0]["text"],
                section=_section_for_line(sections, buzz_lines[0]["line"]),
                line=buzz_lines[0]["line"],
            )
        if first_person_lines:
            add(
                "INFO", "Language", "First-person pronouns found",
                f"{len(first_person_lines)} line(s) use I, my, we or our. Resume bullets usually omit the pronoun.",
                "Start with the verb and drop the pronoun: 'Built...' instead of 'I built...'.",
                evidence=first_person_lines[0]["text"],
                section=_section_for_line(sections, first_person_lines[0]["line"]),
                line=first_person_lines[0]["line"],
            )

    target_quant = int(float(level.get("quant_target", 0.4)) * 100)
    if bullets and quant_pct == 0:
        add(
            "ERROR", "Impact", "No quantified achievements found",
            "None of the bullets contain a number, percentage, currency amount or scale signal. The resume describes activity, not outcomes.",
            "Add at least one measurable result per role or project: time saved, users reached, error rate reduced, revenue influenced.",
            section="Experience",
        )
    elif bullets and quant_pct < target_quant:
        add(
            "WARN", "Impact", "Quantification is below target",
            f"{quant_pct}% of bullets contain a metric; this level is judged at roughly {target_quant}% or more.",
            "Add scale and outcome numbers to the strongest bullets. Do not invent metrics; estimate only when you can defend the estimate.",
            section="Experience",
        )

    # ATS and layout ------------------------------------------------------
    if layout["tables"]:
        add(
            "WARN", "ATS", "Tables detected",
            f"{layout['tables']} table(s) were found. Some ATS parsers read tables out of order or drop them.",
            "Replace tables with plain lines and headings. Use a simple two-column layout only if the target ATS is known to handle it.",
            section="Document",
        )
    if layout["columns_suspected"]:
        add(
            "WARN", "ATS", "Multi-column layout suspected",
            "Wide gaps or tabs suggest a column layout. Columns can scramble reading order in older ATS parsers.",
            "Use a single-column layout. Put dates on the same line as the role, not in a separate right-hand column.",
            section="Document",
        )
    if layout["odd_char_count"] > 5:
        add(
            "INFO", "ATS", "Unusual characters detected",
            "Decorative characters and symbols can survive extraction but confuse keyword matching.",
            "Replace decorative bullets and icons with plain hyphens or standard bullets.",
            section="Document",
        )
    if layout["long_lines"] > 3:
        add(
            "INFO", "ATS", "Dense paragraphs detected",
            "Long lines are harder to scan and may wrap awkwardly in an ATS preview.",
            "Break long lines into bullets of one idea each.",
            section="Document",
        )
    if re.search(r"references available upon request", text, re.IGNORECASE):
        add(
            "INFO", "ATS", "Remove the references line",
            "'References available upon request' is assumed and takes up space.",
            "Delete the line and use the space for evidence.",
            section="Document",
        )

    # Dates ---------------------------------------------------------------
    date_ranges, has_month_dates, has_numeric_dates, invalid_ranges = _extract_date_ranges(lines, sections)
    date_gaps = 0
    date_overlaps = 0
    date_future = 0
    for index, entry in enumerate(date_ranges):
        if entry["start"] > date.today() + timedelta(days=30):
            date_future += 1
        if index == 0:
            continue
        previous = date_ranges[index - 1]
        gap_days = (entry["start"] - previous["end"]).days
        if gap_days > 365:
            date_gaps += 1
            add(
                "INFO", "Dates", "Unexplained gap between roles",
                f"There is a gap of roughly {round(gap_days / 30.44)} months between '{previous['raw']}' and '{entry['raw']}'.",
                "If the gap was intentional, add a short line for study, caregiving, freelance work or a sabbatical. If not, tighten the dates.",
                evidence=entry["raw"],
                section=_section_for_line(sections, entry["line"]),
                line=entry["line"],
            )
        elif entry["start"] < previous["end"] - timedelta(days=90):
            date_overlaps += 1
            add(
                "WARN", "Dates", "Overlapping date ranges",
                f"'{previous['raw']}' and '{entry['raw']}' overlap. Recruiters notice timeline inconsistencies.",
                "Clarify part-time, contract or concurrent roles, or correct the dates.",
                evidence=entry["raw"],
                section=_section_for_line(sections, entry["line"]),
                line=entry["line"],
            )
    if date_future:
        add(
            "WARN", "Dates", "Future start date found",
            "A role appears to start in the future. This reads as a typo unless it is an accepted offer.",
            "Correct the date, or label the role as an incoming position.",
            section="Experience",
        )
    if invalid_ranges:
        add(
            "WARN", "Dates", "Date range ends before it starts",
            f"One or more ranges are inverted: {invalid_ranges[0]['raw']}.",
            "Check the month and year order. ATS parsers will flag this as an inconsistency.",
            evidence=invalid_ranges[0]["raw"],
            section=_section_for_line(sections, invalid_ranges[0]["line"]),
            line=invalid_ranges[0]["line"],
        )
    if sections["experience"]["found"] and not date_ranges:
        add(
            "WARN", "Dates", "No dates detected in experience",
            "Experience without dates is difficult to place on a timeline.",
            "Add month and year ranges for each role, using one consistent format.",
            section="Experience",
        )
    if has_month_dates and has_numeric_dates:
        add(
            "INFO", "Dates", "Mixed date formats",
            "The resume uses both month-name and numeric date formats.",
            "Pick one format and use it everywhere.",
            section="Experience",
        )
    date_missing = bool(sections["experience"]["found"] and not date_ranges)

    # Keywords ------------------------------------------------------------
    bank = get_keyword_bank(domain)
    must_have = _dedupe(bank.get("must_have", []))
    nice_to_have = _dedupe(bank.get("nice_to_have", []))
    level_terms = _dedupe(bank.get("levels", {}).get(level_id, []))
    core_terms = _dedupe(must_have + level_terms)

    must_found = [term for term in must_have if keyword_present(text, term)]
    must_missing = [term for term in must_have if term not in must_found]
    nice_found = [term for term in nice_to_have if keyword_present(text, term)]
    nice_missing = [term for term in nice_to_have if term not in nice_found]
    level_found = [term for term in level_terms if keyword_present(text, term)]
    level_missing = [term for term in level_terms if term not in level_found]
    core_found = [term for term in core_terms if keyword_present(text, term)]
    core_missing = [term for term in core_terms if term not in core_found]
    coverage_pct = round(len(core_found) / len(core_terms) * 100) if core_terms else 0
    must_pct = round(len(must_found) / len(must_have) * 100) if must_have else 0

    if domain_info is None:
        add(
            "INFO", "Keywords", "Custom domain uses the general keyword bank",
            "The rule engine has a domain-specific bank for the listed roles. A custom domain falls back to general keywords.",
            "Use the AI review for the domain-specific skill gap; the static coverage here is a baseline.",
            section="Skills",
        )
    if len(must_missing) >= 3:
        add(
            "WARN", "Keywords", "Missing must-have domain keywords",
            f"{len(must_missing)} of {len(must_have)} core keywords for {bank.get('label', domain)} are missing: {', '.join(must_missing[:8])}.",
            "Add the skills you can honestly defend, in the Skills section and in at least one bullet that shows how you used them.",
            section="Skills",
        )
    if core_terms and coverage_pct < 40:
        add(
            "WARN", "Keywords", "Low keyword coverage for the target",
            f"Only {coverage_pct}% of the target keyword set appears in the resume.",
            "Review the missing keywords and add the relevant ones where they are true. Do not keyword-stuff.",
            section="Skills",
        )

    # Level-specific judgment --------------------------------------------
    if level_id == "fresher":
        if not sections["projects"]["found"]:
            add(
                "WARN", "Level", "Fresher resume lacks projects",
                "At fresher level, projects are the main proof of ability. A resume without them has little to evaluate.",
                "Add 2-3 projects with a problem, your contribution, the stack and a measurable result.",
                section="Projects",
            )
        if "intern" not in text.lower():
            add(
                "INFO", "Level", "No internship mentioned",
                "That is not automatically a problem, but an internship or freelance work would strengthen the evidence.",
                "If you have any applied experience, add it. If not, make the projects section do that work.",
                section="Experience",
            )
        skill_count = _count_skills(lines, sections)
        if sections["skills"]["found"] and skill_count < 5:
            add(
                "INFO", "Level", "Skills list is thin",
                f"Only about {skill_count} skill items were detected. A fresher needs enough surface area to show fit.",
                "List 6-12 relevant tools and methods, grouped by type, and remove anything you cannot discuss.",
                section="Skills",
            )
    elif level_id == "early":
        if bullets and quant_pct < 40:
            add(
                "WARN", "Level", "1-2 years should show measurable impact",
                "At this level, the reader expects evidence that your work changed something, not only that you participated.",
                "Add outcomes to at least half of your bullets: time saved, quality improved, volume handled, customer impact.",
                section="Experience",
            )
        if not re.search(r"\b(promoted|improved|increased|reduced|launched|shipped|automated|optimized|scaled)\b", text, re.IGNORECASE):
            add(
                "INFO", "Level", "Little evidence of growth",
                "There are few signals of progression or increasing scope.",
                "Show one example of taking on more responsibility, learning a new stack or improving a process.",
                section="Experience",
            )
    elif level_id == "mid":
        leadership_re = re.compile(r"\b(?:" + "|".join(re.escape(term) for term in ACTION_VERBS["leadership"]) + r")\b", re.IGNORECASE)
        ownership_re = re.compile(r"\b(?:" + "|".join(re.escape(term) for term in ACTION_VERBS["ownership"]) + r")\b", re.IGNORECASE)
        scale_re = re.compile(r"\b(?:" + "|".join(re.escape(term) for term in ACTION_VERBS["scale_words"]) + r")\b", re.IGNORECASE)
        architecture_re = re.compile(r"\b(architect\w*|system design|trade-?offs?|scalab\w*|migration|platform)\b", re.IGNORECASE)
        if not leadership_re.search(text):
            add(
                "WARN", "Level", "No leadership signal",
                "At 4-5 years, a resume is expected to show influence beyond individual tasks.",
                "Add mentoring, leading a workstream, coordinating across teams or owning a decision.",
                section="Experience",
            )
        if not ownership_re.search(text):
            add(
                "WARN", "Level", "No ownership signal",
                "The resume does not show what you owned end to end.",
                "Name the system, product or process you owned and the outcome.",
                section="Experience",
            )
        if not scale_re.search(text):
            add(
                "WARN", "Level", "No scale signal",
                "There is no indication of the size of the systems, teams or budgets involved.",
                "Add scale: users, requests, revenue, team size, data volume or geographic reach.",
                section="Experience",
            )
        if not architecture_re.search(text):
            add(
                "INFO", "Level", "No architecture or trade-off signal",
                "At this level, evidence of technical or process decisions helps differentiate you from a strong junior.",
                "Describe one decision, the alternatives and why your choice was right.",
                section="Experience",
            )
        if page_count == 1 and word_count(text) > 500:
            add(
                "INFO", "Length", "One page is tight for 4-5 years",
                "Two pages are acceptable at this level when the second page earns its place.",
                "Use a second page for scope and outcomes rather than compressing everything into one dense page.",
                section="Document",
            )

    # Build stats and score ----------------------------------------------
    stats = {
        "word_count": word_count(text),
        "line_count": len(lines),
        "page_count": page_count,
        "bullet_count": len(bullets),
        "avg_bullet_words": avg_bullet_words,
        "quantified_bullets": len(quantified_bullets),
        "quantification_pct": quant_pct,
        "weak_verbs": len(weak_bullets),
        "passive_voice": len(passive_bullets),
        "buzzwords": len(buzz_lines),
        "first_person": len(first_person_lines),
        "sections_found": [name for _, name in found_sections],
        "sections_missing": [name for name in SECTION_LABELS if not sections[name]["found"]],
        "date_ranges": len(date_ranges),
        "date_gaps": date_gaps,
        "date_overlaps": date_overlaps,
        "date_missing": date_missing,
        "date_future": date_future,
        "date_mixed_formats": has_month_dates and has_numeric_dates,
        "contact": contact,
        "layout": layout,
        "keyword_coverage_pct": coverage_pct,
        "must_have_found": len(must_found),
        "must_have_total": len(must_have),
    }

    coverage = {
        "domain": domain,
        "domain_label": bank.get("label", domain),
        "level": level_id,
        "found": core_found,
        "missing": core_missing,
        "coverage_pct": coverage_pct,
        "must_have_found": must_found,
        "must_have_missing": must_missing,
        "must_have_total": len(must_have),
        "must_have_pct": must_pct,
        "nice_to_have_found": nice_found,
        "nice_to_have_missing": nice_missing,
        "level_found": level_found,
        "level_missing": level_missing,
        "by_level": {
            "level": level_id,
            "found": level_found,
            "missing": level_missing,
            "total": len(level_terms),
        },
    }

    static_score = compute_static_score(stats, sections, coverage, level, layout)

    return {
        "findings": findings,
        "keyword_coverage": coverage,
        "stats": stats,
        "static_score": static_score,
        "sections": sections,
        "domain": {
            "id": domain,
            "label": bank.get("label", domain),
            "group": group,
            "is_custom": domain_info is None,
        },
        "level": level,
    }
