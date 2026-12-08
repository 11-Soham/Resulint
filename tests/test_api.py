"""API and page-route tests for the Flask app."""

from __future__ import annotations

import io

import pytest

from app import app


@pytest.fixture()
def client():
    app.config.update(TESTING=True)
    with app.test_client() as test_client:
        yield test_client


def test_pages_render(client):
    for path in ("/", "/analyze", "/report", "/history", "/about"):
        response = client.get(path)
        assert response.status_code == 200
        assert b"resulint" in response.data.lower()


def test_favicon_redirects_to_svg(client):
    response = client.get("/favicon.ico")
    assert response.status_code == 308
    assert response.headers["Location"].endswith("/static/favicon.svg")


def test_meta_endpoint_exposes_domains_and_levels(client):
    response = client.get("/api/meta")
    assert response.status_code == 200
    payload = response.get_json()
    assert payload["version"]
    assert payload["domains"]["groups"]
    assert {level["id"] for level in payload["levels"]} == {"fresher", "early", "mid"}


def test_extract_endpoint_accepts_txt(client):
    text = b"SUMMARY\nAnalyst\nSKILLS\nPython, SQL\nEXPERIENCE\nAcme | 2022 - 2023\n- Built reports.\n"
    response = client.post(
        "/api/extract",
        data={"file": (io.BytesIO(text), "resume.txt")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 200
    payload = response.get_json()
    assert payload["word_count"] > 0
    assert payload["detected_sections"]["summary"]["found"] is True
    assert payload["contact_info_found"]["email"] is False


def test_extract_endpoint_rejects_missing_file(client):
    response = client.post("/api/extract", data={}, content_type="multipart/form-data")
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "missing_file"


def test_extract_endpoint_rejects_unsupported_type(client):
    response = client.post(
        "/api/extract",
        data={"file": (io.BytesIO(b"hello"), "resume.exe")},
        content_type="multipart/form-data",
    )
    assert response.status_code == 415
    assert response.get_json()["error"]["code"] == "unsupported_file"


def test_rules_endpoint_returns_findings(client):
    text = "SUMMARY\nAnalyst\nSKILLS\nPython, SQL\nEXPERIENCE\nAcme | 2022 - 2023\n- Built reports.\nEDUCATION\nB.Tech, 2022\n"
    response = client.post(
        "/api/rules",
        json={"text": text, "domain": "data-analytics", "level": "fresher", "page_count": 1},
    )
    assert response.status_code == 200
    payload = response.get_json()
    assert payload["findings"]
    assert payload["keyword_coverage"]["domain"] == "data-analytics"
    assert payload["static_score"]["overall"] >= 0


def test_rules_endpoint_validates_input(client):
    response = client.post("/api/rules", json={"text": "", "domain": "data-analytics", "level": "fresher"})
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "missing_text"

    response = client.post("/api/rules", json={"text": "hello", "domain": "data-analytics", "level": "nope"})
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "invalid_level"


def test_api_404_is_json_and_page_404_is_html(client):
    api_response = client.get("/api/nope")
    assert api_response.status_code == 404
    assert api_response.is_json

    page_response = client.get("/definitely-not-a-page")
    assert page_response.status_code == 404
    assert b"404" in page_response.data
