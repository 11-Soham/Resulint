"""Deterministic score helpers for the linter layer.

The AI reviewer produces the headline rubric score. This module produces a
separate, reproducible score from measurable signals so the report can show
what the static checks actually found.
"""

from __future__ import annotations

from typing import Any


def clamp(value: float, low: float = 0, high: float = 100) -> int:
    """Round and clamp a score to the 0-100 range."""
    return int(round(max(low, min(high, value))))


def ratio_score(actual: float, target: float) -> int:
    """Score a ratio against a target, capped at 100."""
    if target <= 0:
        return 100
    return clamp((actual / target) * 100)


def _ats_score(stats: dict[str, Any], sections: dict[str, Any], layout: dict[str, Any]) -> int:
    score = 100.0
    contact = stats.get("contact", {})
    if not contact.get("email"):
        score -= 20
    if not contact.get("phone"):
        score -= 8
    if not contact.get("linkedin"):
        score -= 6
    if not (contact.get("github") or contact.get("portfolio")):
        score -= 4

    if not any(section.get("found") for section in sections.values()):
        score -= 35
    for key in ("summary", "skills", "experience", "education"):
        if not sections.get(key, {}).get("found"):
            score -= 6

    if layout.get("tables", 0) > 0:
        score -= 12
    if layout.get("columns_suspected"):
        score -= 10
    if layout.get("odd_char_count", 0) > 5:
        score -= 4
    if layout.get("long_lines", 0) > 3:
        score -= 4
    return clamp(score)


def _structure_score(sections: dict[str, Any], level: dict[str, Any]) -> int:
    weights_by_level = {
        "fresher": {"summary": 15, "skills": 20, "experience": 15, "projects": 25, "education": 15, "certifications": 10},
        "early": {"summary": 15, "skills": 20, "experience": 30, "projects": 15, "education": 15, "certifications": 5},
        "mid": {"summary": 15, "skills": 15, "experience": 35, "projects": 5, "education": 15, "certifications": 15},
    }
    weights = weights_by_level.get(level["id"], weights_by_level["fresher"])
    total_weight = sum(weights.values())
    earned = sum(weight for key, weight in weights.items() if sections.get(key, {}).get("found"))
    score = (earned / total_weight) * 100 if total_weight else 0

    found_lines = [
        section["line"] for section in sections.values()
        if section.get("found") and section.get("line")
    ]
    if found_lines != sorted(found_lines):
        score -= 10
    if not any(section.get("found") for section in sections.values()):
        score = 0
    return clamp(score)


def _impact_score(stats: dict[str, Any], level: dict[str, Any]) -> int:
    target = float(level.get("quant_target", 0.4)) * 100
    quantification = ratio_score(stats.get("quantification_pct", 0), target)
    bullet_count = min(1.0, stats.get("bullet_count", 0) / 8) * 100
    weak_penalty = min(1.0, stats.get("weak_verbs", 0) / max(1, stats.get("bullet_count", 1))) * 100
    language_quality = 100 - weak_penalty
    score = quantification * 0.7 + bullet_count * 0.15 + language_quality * 0.15
    return clamp(score)


def _language_score(stats: dict[str, Any]) -> int:
    score = 100.0
    score -= stats.get("weak_verbs", 0) * 6
    score -= stats.get("passive_voice", 0) * 5
    score -= stats.get("buzzwords", 0) * 4
    score -= stats.get("first_person", 0) * 3
    average = stats.get("avg_bullet_words", 0)
    if average > 30:
        score -= 10
    elif average and average < 6:
        score -= 5
    return clamp(score)


def _keyword_score(coverage: dict[str, Any]) -> int:
    overall = coverage.get("coverage_pct", 0)
    must_total = coverage.get("must_have_total", 0)
    must_found = coverage.get("must_have_found", [])
    if isinstance(must_found, list):
        must_found = len(must_found)
    must_pct = (must_found / must_total * 100) if must_total else 0
    return clamp(overall * 0.7 + must_pct * 0.3)


def _dates_score(stats: dict[str, Any]) -> int:
    score = 100.0
    score -= min(30, stats.get("date_gaps", 0) * 10)
    score -= min(20, stats.get("date_overlaps", 0) * 10)
    if stats.get("date_missing"):
        score -= 20
    score -= min(15, stats.get("date_future", 0) * 15)
    if stats.get("date_mixed_formats"):
        score -= 5
    return clamp(score)


def compute_static_score(
    stats: dict[str, Any],
    sections: dict[str, Any],
    coverage: dict[str, Any],
    level: dict[str, Any],
    layout: dict[str, Any],
) -> dict[str, Any]:
    """Build the deterministic score and its six visible components."""
    breakdown = {
        "ats": _ats_score(stats, sections, layout),
        "structure": _structure_score(sections, level),
        "impact": _impact_score(stats, level),
        "language": _language_score(stats),
        "keywords": _keyword_score(coverage),
        "dates": _dates_score(stats),
    }
    weights = {
        "ats": 0.20,
        "structure": 0.15,
        "impact": 0.20,
        "language": 0.15,
        "keywords": 0.20,
        "dates": 0.10,
    }
    overall = sum(breakdown[key] * weight for key, weight in weights.items())
    return {"overall": clamp(overall), "breakdown": breakdown}
