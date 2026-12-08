"""Tests for in-memory extraction and lightweight metadata."""

from __future__ import annotations

import io

import docx
import pytest
from reportlab.pdfgen import canvas

from analyzer.extract import ExtractError, detect_sections, extract_resume

RESUME_TEXT = """ARJUN MEHTA
arjun@example.com | +91 98765 43210 | linkedin.com/in/arjunmehta | github.com/arjunmehta

SUMMARY
Data analyst focused on clean reporting and useful dashboards.

SKILLS
Python, SQL, Excel, Tableau, Power BI

EXPERIENCE
Data Analyst Intern - Bluewave | Jan 2024 - Jun 2024
- Built a weekly sales report that saved the team four hours per week.

PROJECTS
Churn Analysis
- Modeled churn on 10,000 records with scikit-learn.

EDUCATION
B.Tech in Information Technology, VIT, 2024

CERTIFICATIONS
Google Data Analytics Certificate
"""


def _pdf_bytes(text: str = RESUME_TEXT, blank: bool = False) -> bytes:
    buffer = io.BytesIO()
    pdf = canvas.Canvas(buffer)
    if not blank:
        y = 800
        for line in text.splitlines():
            pdf.drawString(48, y, line)
            y -= 14
            if y < 40:
                pdf.showPage()
                y = 800
    pdf.showPage()
    pdf.save()
    return buffer.getvalue()


def _docx_bytes() -> bytes:
    document = docx.Document()
    document.add_heading("SUMMARY", level=1)
    document.add_paragraph("Data analyst focused on reporting.")
    document.add_heading("SKILLS", level=1)
    document.add_paragraph("Python, SQL, Excel")
    document.add_heading("EXPERIENCE", level=1)
    document.add_paragraph("Data Analyst Intern - Bluewave", style="List Bullet")
    document.add_paragraph("Built a weekly sales report.", style="List Bullet")
    document.add_heading("EDUCATION", level=1)
    document.add_paragraph("B.Tech, VIT, 2024")
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def test_extract_txt_returns_metadata_and_sections():
    result = extract_resume(RESUME_TEXT.encode("utf-8"), "resume.txt")
    assert result["page_count"] == 1
    assert result["word_count"] > 50
    assert result["detected_sections"]["experience"]["found"] is True
    assert result["detected_sections"]["projects"]["found"] is True
    assert result["contact_info_found"] == {
        "email": True,
        "phone": True,
        "linkedin": True,
        "github": True,
        "portfolio": False,
    }
    assert "github.com/arjunmehta" in result["links_found"]
    assert "Page count is estimated" in " ".join(result["warnings"])


def test_extract_docx_reads_paragraphs_and_tables():
    result = extract_resume(_docx_bytes(), "resume.docx")
    assert "Data Analyst Intern" in result["text"]
    assert result["detected_sections"]["skills"]["found"] is True
    assert result["layout"]["tables"] == 0


def test_extract_pdf_reads_text():
    result = extract_resume(_pdf_bytes(), "resume.pdf")
    assert result["page_count"] >= 1
    assert "Churn Analysis" in result["text"]
    assert result["detected_sections"]["education"]["found"] is True


def test_scanned_pdf_is_rejected_with_helpful_error():
    with pytest.raises(ExtractError) as error:
        extract_resume(_pdf_bytes(blank=True), "scan.pdf")
    assert error.value.code == "scanned_pdf"
    assert "scanned" in error.value.message.lower()


def test_unsupported_extension_is_rejected():
    with pytest.raises(ExtractError) as error:
        extract_resume(b"hello", "resume.exe")
    assert error.value.code == "unsupported_file"
    assert error.value.status == 415


def test_oversized_file_is_rejected():
    with pytest.raises(ExtractError) as error:
        extract_resume(b"x" * (5 * 1024 * 1024 + 1), "resume.txt")
    assert error.value.code == "file_too_large"
    assert error.value.status == 413


def test_empty_file_is_rejected():
    with pytest.raises(ExtractError) as error:
        extract_resume(b"", "resume.txt")
    assert error.value.code == "empty_file"


def test_fake_pdf_is_rejected():
    with pytest.raises(ExtractError) as error:
        extract_resume(b"not really a pdf", "resume.pdf")
    assert error.value.code == "invalid_pdf"


def test_section_detection_accepts_common_aliases():
    sections = detect_sections(
        "PROFILE\nAnalyst\n\nTECHNICAL SKILLS\nSQL\n\nWORK EXPERIENCE\nAcme\n\nACADEMIC PROJECTS\nDashboard\n"
    )
    assert sections["summary"]["found"] is True
    assert sections["skills"]["found"] is True
    assert sections["experience"]["found"] is True
    assert sections["projects"]["found"] is True
    assert sections["education"]["found"] is False
