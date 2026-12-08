"""Tests for the deterministic rule engine and scoring helpers."""

from __future__ import annotations

import pytest

from analyzer.rules import analyze_rules, keyword_present
from analyzer.scoring import clamp, ratio_score

RESUME = """ARJUN MEHTA
arjun@example.com | +91 98765 43210 | linkedin.com/in/arjunmehta

SUMMARY
Motivated data analyst with a passion for turning data into insights. Team player and hard worker.

SKILLS
Python, SQL, Excel, Pandas, Tableau, Power BI, Statistics

EXPERIENCE
Data Analyst Intern - Bluewave Retail | Jan 2023 - Jun 2023
- Responsible for weekly sales reports for the category team
- Helped build dashboards in Power BI
- Worked on cleaning messy transaction data using Python
- Was involved in meetings with stakeholders

PROJECTS
Customer Churn Analysis
- Built a churn model on a public telecom dataset
- Achieved 82% accuracy and presented findings

EDUCATION
B.Tech in Information Technology, VIT, 2020 - 2024
"""


def _run(level: str = "fresher", domain: str = "data-analytics", **kwargs):
    return analyze_rules(RESUME, domain, level, **kwargs)


def test_returns_findings_coverage_stats_and_score():
    result = _run()
    assert result["findings"]
    assert result["keyword_coverage"]["coverage_pct"] >= 0
    assert result["stats"]["bullet_count"] == 6
    assert 0 <= result["static_score"]["overall"] <= 100
    assert set(result["static_score"]["breakdown"]) == {
        "ats", "structure", "impact", "language", "keywords", "dates"
    }


def test_detects_weak_verbs_passive_and_quantification_gap():
    result = _run()
    titles = {finding["title"] for finding in result["findings"]}
    assert "Weak verbs weaken ownership" in titles
    assert "Passive voice hides the actor" in titles
    assert "Quantification is below target" in titles
    assert result["stats"]["weak_verbs"] >= 2
    assert result["stats"]["quantification_pct"] < 35


def test_detects_missing_github_for_technical_domain():
    result = _run(domain="backend")
    assert any(
        finding["title"] == "No GitHub or portfolio link found"
        and finding["severity"] == "WARN"
        for finding in result["findings"]
    )


def test_keyword_coverage_finds_and_misses_expected_terms():
    result = _run()
    coverage = result["keyword_coverage"]
    assert "SQL" in coverage["must_have_found"]
    assert "Tableau" in coverage["must_have_found"]
    assert "ETL" in coverage["must_have_missing"]
    assert coverage["coverage_pct"] > 0


def test_level_changes_quantification_expectations():
    fresher = _run(level="fresher")
    mid = _run(level="mid")
    fresher_finding = next(
        finding for finding in fresher["findings"] if finding["title"] == "Quantification is below target"
    )
    mid_finding = next(
        finding for finding in mid["findings"] if finding["title"] == "Quantification is below target"
    )
    assert "35%" in fresher_finding["message"]
    assert "60%" in mid_finding["message"]
    assert fresher["static_score"]["breakdown"]["impact"] != mid["static_score"]["breakdown"]["impact"]


def test_mid_level_checks_leadership_and_scale():
    result = _run(level="mid")
    titles = {finding["title"] for finding in result["findings"]}
    assert "No leadership signal" in titles
    assert "No scale signal" in titles


def test_custom_domain_uses_general_bank_and_info_finding():
    result = _run(domain="Space Operations")
    assert result["domain"]["is_custom"] is True
    assert any(finding["title"] == "Custom domain uses the general keyword bank" for finding in result["findings"])


def test_section_order_finding_when_summary_is_late():
    text = "SKILLS\nPython\n\nSUMMARY\nAnalyst\n\nEXPERIENCE\nAcme | 2022 - 2023\n- Built a report\n"
    result = analyze_rules(text, "data-analytics", "early")
    assert any(finding["title"] == "Summary is not the first section" for finding in result["findings"])


def test_date_gap_is_reported():
    text = """SUMMARY
Analyst
SKILLS
Python, SQL
EXPERIENCE
Analyst - Acme | Jan 2018 - Dec 2019
- Built reports.
Analyst - Beta | Jan 2021 - Dec 2022
- Built dashboards.
EDUCATION
B.Tech, 2018
"""
    result = analyze_rules(text, "data-analytics", "mid")
    assert result["stats"]["date_gaps"] >= 1
    assert any(finding["title"] == "Unexplained gap between roles" for finding in result["findings"])


def test_invalid_input_raises_value_error():
    with pytest.raises(ValueError):
        analyze_rules("", "data-analytics", "fresher")
    with pytest.raises(ValueError):
        analyze_rules("Some text", "data-analytics", "unknown")
    with pytest.raises(ValueError):
        analyze_rules("Some text", "data-analytics", "fresher", page_count=0)


def test_keyword_matching_handles_punctuation_and_boundaries():
    assert keyword_present("Built APIs with Node.js and C++.", "Node.js")
    assert keyword_present("Built APIs with Node.js and C++.", "C++")
    assert keyword_present("Ran A/B testing on the checkout flow.", "A/B testing")
    assert not keyword_present("Used MySQL for reporting.", "SQL")


def test_scoring_helpers_clamp_and_ratio():
    assert clamp(120) == 100
    assert clamp(-5) == 0
    assert ratio_score(50, 100) == 50
    assert ratio_score(200, 100) == 100
