"""ResuLint Flask app.

Two layers live here:
- deterministic extraction and rule endpoints, implemented in ``analyzer/``
- page routes that serve plain HTML, CSS and ES modules

The AI review runs in the browser through Puter.js. No API keys exist in this
repository, and uploaded files are never written to disk.
"""

from __future__ import annotations

import os
from typing import Any

from flask import Flask, jsonify, redirect, render_template, request, url_for
from werkzeug.exceptions import RequestEntityTooLarge

from analyzer.config import (
    APP_VERSION,
    DOMAINS,
    LEVELS,
    MAX_FILE_BYTES,
    MAX_TEXT_CHARS,
    meta_payload,
)
from analyzer.extract import ExtractError, extract_resume
from analyzer.rules import analyze_rules

GITHUB_URL = os.environ.get("RESULINT_GITHUB_URL", "https://github.com/11-Soham/Resulint")

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = MAX_FILE_BYTES + 1024 * 1024
app.config["JSON_SORT_KEYS"] = False


@app.context_processor
def inject_site_data() -> dict[str, Any]:
    """Expose the small set of values every template needs."""
    return {
        "version": APP_VERSION,
        "domain_groups": DOMAINS["groups"],
        "levels": LEVELS,
        "github_url": GITHUB_URL,
        "year": 2026,
    }


@app.after_request
def add_security_headers(response):
    """Basic hardening without a CSP that would break Puter's popup flow."""
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/")
def index():
    return render_template(
        "index.html",
        active_page="home",
        page_title="Resume analysis that reads like a diff",
        page_description="ResuLint runs deterministic checks and an AI review against your target role, then shows exactly what to fix.",
        page_css="landing",
    )


@app.get("/analyze")
def analyze_page():
    return render_template(
        "analyze.html",
        active_page="analyze",
        page_title="Analyze a resume",
        page_description="Upload a PDF, DOCX or TXT resume, choose a target domain and level, and run the linter.",
        page_css="analyze",
    )


@app.get("/report")
def report_page():
    return render_template(
        "report.html",
        active_page="report",
        page_title="Report",
        page_description="A detailed, linter-style resume report with issues, rewrites and an action plan.",
        page_css="report",
    )


@app.get("/history")
def history_page():
    return render_template(
        "history.html",
        active_page="history",
        page_title="History",
        page_description="Past analyses stored in this browser only.",
        page_css="history",
    )


@app.get("/about")
def about_page():
    return render_template(
        "about.html",
        active_page="about",
        page_title="How it works",
        page_description="How ResuLint scores a resume, what stays private, and what it is built with.",
        page_css="about",
    )


@app.get("/favicon.ico")
def favicon():
    """Browsers still probe /favicon.ico even when the SVG icon is linked."""
    return redirect(url_for("static", filename="favicon.svg"), code=308)


@app.get("/api/meta")
def api_meta():
    return jsonify(meta_payload())


@app.post("/api/extract")
def api_extract():
    upload = request.files.get("file")
    if upload is None or not upload.filename:
        return _api_error("No file was uploaded. Send a PDF, DOCX or TXT in the 'file' field.", "missing_file", 400)
    try:
        data = upload.read()
        result = extract_resume(data, upload.filename)
        return jsonify(result)
    except ExtractError as exc:
        return _api_error(exc.message, exc.code, exc.status)
    except Exception:
        app.logger.exception("Unexpected extraction failure")
        return _api_error("The file could not be processed. Try a different export.", "extract_failed", 500)


@app.post("/api/rules")
def api_rules():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return _api_error("Send a JSON object with text, domain and level.", "invalid_json", 400)

    text = payload.get("text")
    if not isinstance(text, str) or not text.strip():
        return _api_error("Resume text is required.", "missing_text", 400)
    if len(text) > MAX_TEXT_CHARS:
        return _api_error("Resume text is too large to analyze.", "text_too_large", 413)

    domain = payload.get("domain", "custom")
    if not isinstance(domain, str) or not domain.strip():
        domain = "custom"
    domain = domain.strip()[:80]

    level = payload.get("level")
    if not isinstance(level, str) or level not in {item["id"] for item in LEVELS}:
        return _api_error("Choose a valid experience level.", "invalid_level", 400)

    page_count = payload.get("page_count")
    if page_count is not None and (not isinstance(page_count, int) or not 1 <= page_count <= 20):
        return _api_error("page_count must be an integer between 1 and 20.", "invalid_page_count", 400)

    layout = payload.get("layout")
    if layout is not None and not isinstance(layout, dict):
        return _api_error("layout must be an object when provided.", "invalid_layout", 400)

    try:
        result = analyze_rules(text, domain, level, page_count=page_count, layout=layout)
        return jsonify(result)
    except ValueError as exc:
        return _api_error(str(exc), "invalid_rules_input", 400)
    except Exception:
        app.logger.exception("Unexpected rules failure")
        return _api_error("The rule engine could not complete. Try again.", "rules_failed", 500)


@app.errorhandler(404)
def not_found(error):
    if request.path.startswith("/api/"):
        return _api_error("Endpoint not found.", "not_found", 404)
    return (
        render_template(
            "404.html",
            active_page="",
            page_title="404",
            page_description="Command not found.",
            page_css="error",
            requested_path=request.path,
        ),
        404,
    )


@app.errorhandler(RequestEntityTooLarge)
def request_too_large(error):
    if request.path.startswith("/api/"):
        return _api_error("The upload is larger than the 5 MB limit.", "file_too_large", 413)
    return ("File too large. The limit is 5 MB.", 413)


def _api_error(message: str, code: str, status: int):
    return jsonify({"error": {"code": code, "message": message}}), status


if __name__ == "__main__":
    debug = os.environ.get("FLASK_DEBUG", "0") == "1"
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "5000")), debug=debug)
