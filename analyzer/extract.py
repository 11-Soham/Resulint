"""In-memory resume extraction for PDF, DOCX and TXT files.

Nothing in this module writes to disk. Uploaded bytes are parsed from a
``BytesIO`` buffer, and the caller only ever receives text plus light metadata.
"""

from __future__ import annotations

import io
import math
import re
import zipfile
from pathlib import Path
from typing import Any

import docx
import pdfplumber

from analyzer.config import MAX_FILE_BYTES, MAX_TEXT_CHARS

ALLOWED_EXTENSIONS = {".pdf", ".docx", ".txt"}
MAX_DOCX_UNCOMPRESSED = 25 * 1024 * 1024

SECTION_ALIASES: dict[str, tuple[str, ...]] = {
    "summary": (
        "summary", "professional summary", "profile", "professional profile",
        "objective", "career objective", "about", "about me", "personal statement",
    ),
    "skills": (
        "skills", "technical skills", "core skills", "core competencies",
        "technologies", "tech stack", "tools", "skills & tools", "skills and tools",
        "areas of expertise",
    ),
    "experience": (
        "experience", "work experience", "professional experience", "employment",
        "employment history", "career history", "work history", "relevant experience",
    ),
    "projects": (
        "projects", "personal projects", "academic projects", "selected projects",
        "key projects", "portfolio", "project experience", "side projects",
    ),
    "education": (
        "education", "academic background", "academics", "qualifications",
        "educational background",
    ),
    "certifications": (
        "certifications", "certificates", "licenses", "licenses & certifications",
        "licenses and certifications", "courses", "training", "certifications & courses",
    ),
}

EMAIL_RE = re.compile(r"[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}", re.IGNORECASE)
PHONE_RE = re.compile(r"(?:\+?\d[\d\s().\-]{7,}\d)")
LINKEDIN_RE = re.compile(r"\blinkedin\.com/in/[\w%.\-]+", re.IGNORECASE)
GITHUB_RE = re.compile(r"\bgithub\.com/[\w.\-]+", re.IGNORECASE)
URL_RE = re.compile(r"(?:https?://|www\.)[^\s<>\"')]+", re.IGNORECASE)
BARE_PROFILE_RE = re.compile(
    r"\b(?:linkedin\.com/in/[\w%.\-]+|github\.com/[\w.\-]+)", re.IGNORECASE
)

ODD_CHARS = set("–—’‘“”•…₹€£©®™→←≥≤×÷▪◦‣●○")


class ExtractError(Exception):
    """A user-facing extraction failure with an HTTP status and machine code."""

    def __init__(self, message: str, code: str = "extract_error", status: int = 422):
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status


def normalize_text(text: str) -> str:
    """Normalize line endings and horizontal whitespace without losing lines."""
    text = text.replace("\x00", " ")
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = text.replace("\u00a0", " ")
    lines = [line.rstrip() for line in text.split("\n")]
    return "\n".join(lines).strip()


def word_count(text: str) -> int:
    """Count whitespace-delimited words, which is enough for resume sizing."""
    return len(text.split())


def _heading_key(line: str) -> str:
    value = line.strip()
    value = re.sub(r"^[#*\-\s]+", "", value)
    value = re.sub(r"^\d+[.)]\s*", "", value)
    value = re.sub(r"[:\s]+$", "", value)
    value = re.sub(r"\s+", " ", value)
    return value.lower()


def detect_sections(text: str) -> dict[str, dict[str, Any]]:
    """Detect canonical resume sections by their heading lines.

    Every canonical section is returned, even when missing, so the frontend can
    render a complete checklist without guessing.
    """
    sections: dict[str, dict[str, Any]] = {
        name: {"found": False, "line": None, "title": None} for name in SECTION_ALIASES
    }
    for index, line in enumerate(text.split("\n"), start=1):
        if len(line.strip()) > 64:
            continue
        key = _heading_key(line)
        if not key:
            continue
        for canonical, aliases in SECTION_ALIASES.items():
            if sections[canonical]["found"]:
                continue
            if key in aliases:
                sections[canonical] = {"found": True, "line": index, "title": line.strip()}
                break
    return sections


def find_links(text: str) -> list[str]:
    """Return unique URLs, including bare LinkedIn and GitHub profile links."""
    found = [match.group(0).rstrip(".,;:)]}") for match in URL_RE.finditer(text)]
    found.extend(match.group(0).rstrip(".,;:)]}") for match in BARE_PROFILE_RE.finditer(text))
    unique: list[str] = []
    seen: set[str] = set()
    for link in found:
        normalized = link.lower()
        if normalized not in seen:
            seen.add(normalized)
            unique.append(link)
    return unique


def find_contact_info(text: str, links: list[str]) -> dict[str, bool]:
    """Check for the four contact paths recruiters actually look for."""
    linkedin = bool(LINKEDIN_RE.search(text)) or any("linkedin.com/in/" in link.lower() for link in links)
    github = bool(GITHUB_RE.search(text)) or any("github.com/" in link.lower() for link in links)
    portfolio = any(
        "linkedin.com" not in link.lower() and "github.com" not in link.lower()
        for link in links
    ) or bool(re.search(r"\bportfolio\b", text, re.IGNORECASE))

    phone_found = False
    for match in PHONE_RE.finditer(text):
        digits = re.sub(r"\D", "", match.group(0))
        if 10 <= len(digits) <= 15 and not re.fullmatch(r"(?:19|20)\d{2}(?:19|20)\d{2}", digits):
            phone_found = True
            break

    return {
        "email": bool(EMAIL_RE.search(text)),
        "phone": phone_found,
        "linkedin": linkedin,
        "github": github,
        "portfolio": portfolio,
    }


def detect_layout(text: str, tables: int = 0) -> dict[str, Any]:
    """Collect cheap ATS layout signals from extracted text and parser metadata."""
    lines = text.split("\n")
    non_empty = [line for line in lines if line.strip()]
    spaced_lines = sum(
        1 for line in non_empty if re.search(r"\S\s{3,}\S", line) or "\t" in line
    )
    odd_chars = sum(1 for char in text if ord(char) > 126 and char not in ODD_CHARS)
    return {
        "tables": tables,
        "columns_suspected": spaced_lines >= max(2, math.ceil(len(non_empty) * 0.05)),
        "odd_char_count": odd_chars,
        "long_lines": sum(1 for line in non_empty if len(line) > 160),
    }


def _extract_pdf(data: bytes) -> tuple[str, int, int, int]:
    try:
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            page_texts: list[str] = []
            table_count = 0
            empty_pages = 0
            for page in pdf.pages:
                page_text = page.extract_text(x_tolerance=1.5, y_tolerance=3) or ""
                if not page_text.strip():
                    empty_pages += 1
                page_texts.append(page_text)
                try:
                    table_count += len(page.extract_tables() or [])
                except Exception:
                    # Table extraction is best-effort; the text is still useful.
                    pass
            return "\n\n".join(page_texts), len(pdf.pages), table_count, empty_pages
    except ExtractError:
        raise
    except Exception as exc:  # pdfminer raises several different exception types
        message = str(exc).lower()
        if "password" in message or "encrypt" in message:
            raise ExtractError(
                "This PDF is password-protected. Remove the password and try again.",
                code="encrypted_pdf",
                status=422,
            ) from exc
        raise ExtractError(
            "Could not read this PDF. It may be corrupted or use an unsupported format.",
            code="invalid_pdf",
            status=422,
        ) from exc


def _has_numbering(paragraph: docx.text.paragraph.Paragraph) -> bool:
    properties = paragraph._p.pPr
    return bool(properties is not None and properties.numPr is not None)


def _extract_docx(data: bytes) -> tuple[str, int, int]:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            uncompressed = sum(item.file_size for item in archive.infolist())
            if uncompressed > MAX_DOCX_UNCOMPRESSED:
                raise ExtractError(
                    "This DOCX expands to an unreasonable size and was rejected.",
                    code="docx_too_large",
                    status=413,
                )
            names = archive.namelist()
            if "[Content_Types].xml" not in names or "word/document.xml" not in names:
                raise ExtractError(
                    "This file is not a valid DOCX document.",
                    code="invalid_docx",
                    status=422,
                )
            document_xml = archive.read("word/document.xml").decode("utf-8", errors="ignore")
        document = docx.Document(io.BytesIO(data))
    except ExtractError:
        raise
    except (zipfile.BadZipFile, KeyError, ValueError) as exc:
        raise ExtractError(
            "Could not read this DOCX. It may be corrupted or not a real Word file.",
            code="invalid_docx",
            status=422,
        ) from exc

    parts: list[str] = []
    for paragraph in document.paragraphs:
        content = paragraph.text.strip()
        if not content:
            parts.append("")
            continue
        style = (paragraph.style.name or "").lower()
        is_bullet = "list" in style or _has_numbering(paragraph)
        parts.append(("- " if is_bullet else "") + content)

    for table in document.tables:
        for row in table.rows:
            cells = [cell.text.strip().replace("\n", " ") for cell in row.cells]
            parts.append(" | ".join(cells))

    text = "\n".join(parts)
    words = word_count(text)
    explicit_breaks = len(re.findall(r'w:type="page"', document_xml))
    pages = max(1, explicit_breaks + 1, math.ceil(words / 500))
    return text, pages, len(document.tables)


def _extract_txt(data: bytes) -> str:
    if data.count(b"\x00") > max(4, len(data) // 100):
        raise ExtractError(
            "This TXT file looks binary. Upload a plain text resume instead.",
            code="binary_txt",
            status=422,
        )
    for encoding in ("utf-8-sig", "utf-16", "cp1252", "latin-1"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ExtractError(
        "Could not decode this text file. Save it as UTF-8 and try again.",
        code="invalid_txt",
        status=422,
    )


def extract_resume(data: bytes, filename: str) -> dict[str, Any]:
    """Validate and extract a resume from raw bytes.

    Raises:
        ExtractError: for oversized, unsupported, encrypted, scanned or empty files.
    """
    safe_name = Path(filename or "resume").name
    extension = Path(safe_name).suffix.lower()

    if not data:
        raise ExtractError("The uploaded file is empty.", code="empty_file", status=400)
    if len(data) > MAX_FILE_BYTES:
        raise ExtractError(
            f"Files must be 5 MB or smaller. This one is {len(data) / (1024 * 1024):.1f} MB.",
            code="file_too_large",
            status=413,
        )
    if extension not in ALLOWED_EXTENSIONS:
        raise ExtractError(
            "Unsupported file type. Upload a PDF, DOCX or TXT file.",
            code="unsupported_file",
            status=415,
        )

    warnings: list[str] = []
    tables = 0

    if extension == ".pdf":
        if b"%PDF-" not in data[:1024]:
            raise ExtractError(
                "This file has a .pdf extension but is not a valid PDF.",
                code="invalid_pdf",
                status=422,
            )
        text, pages, tables, empty_pages = _extract_pdf(data)
        if len(re.sub(r"\s", "", text)) < 30:
            raise ExtractError(
                "This PDF appears to be scanned or image-only, so there is no text to analyze. "
                "Export a text-based PDF, or upload a DOCX or TXT version.",
                code="scanned_pdf",
                status=422,
            )
        if empty_pages:
            warnings.append(
                f"{empty_pages} of {pages} pages had no extractable text. "
                "Those pages may be images or unusual layouts."
            )
    elif extension == ".docx":
        if not data.startswith(b"PK"):
            raise ExtractError(
                "This file has a .docx extension but is not a valid DOCX archive.",
                code="invalid_docx",
                status=422,
            )
        text, pages, tables = _extract_docx(data)
        warnings.append("Page count is estimated for DOCX files.")
    else:
        if data[:5] == b"%PDF-" or data.startswith(b"PK"):
            raise ExtractError(
                "This file is not plain text. Upload it with the correct extension.",
                code="mismatched_type",
                status=422,
            )
        text = _extract_txt(data)
        words = word_count(text)
        pages = max(1, math.ceil(words / 500))
        warnings.append("Page count is estimated for TXT files.")

    text = normalize_text(text)
    if not text.strip():
        raise ExtractError(
            "No text could be extracted from this file.",
            code="empty_text",
            status=422,
        )
    if len(text) > MAX_TEXT_CHARS:
        raise ExtractError(
            "The extracted text is too large to analyze. Resumes should be a few pages at most.",
            code="text_too_large",
            status=413,
        )

    words = word_count(text)
    links = find_links(text)
    return {
        "text": text,
        "page_count": pages,
        "word_count": words,
        "detected_sections": detect_sections(text),
        "contact_info_found": find_contact_info(text, links),
        "links_found": links,
        "layout": detect_layout(text, tables),
        "warnings": warnings,
        "filename": safe_name,
        "char_count": len(text),
    }
