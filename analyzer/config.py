"""Configuration and static data loaders for the deterministic analyzer.

The JSON files in ``data/`` are the single source of truth for domains,
experience levels, keyword banks and language rules. They are loaded once at
import time because the app never edits them at runtime.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_TEXT_CHARS = 120_000
APP_VERSION = "1.0.0"


@lru_cache(maxsize=None)
def load_data(filename: str) -> dict[str, Any]:
    """Load and cache a JSON data file from ``data/``."""
    path = DATA_DIR / filename
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


DOMAINS: dict[str, Any] = load_data("domains.json")
LEVELS: list[dict[str, Any]] = load_data("levels.json")
KEYWORDS: dict[str, Any] = load_data("keywords.json")
ACTION_VERBS: dict[str, Any] = load_data("action_verbs.json")

LEVEL_BY_ID: dict[str, dict[str, Any]] = {level["id"]: level for level in LEVELS}

DOMAIN_INDEX: dict[str, dict[str, Any]] = {}
for _group in DOMAINS["groups"]:
    for _domain in _group["domains"]:
        DOMAIN_INDEX[_domain["id"]] = {**_domain, "group": _group["label"]}


def get_level(level_id: str) -> dict[str, Any] | None:
    """Return a level config by id, or ``None`` when unknown."""
    return LEVEL_BY_ID.get(level_id)


def get_domain(domain_id: str) -> dict[str, Any] | None:
    """Return a known domain config by id, or ``None`` for a custom domain."""
    return DOMAIN_INDEX.get(domain_id)


def get_keyword_bank(domain_id: str) -> dict[str, Any]:
    """Return the keyword bank for a domain, falling back to the general bank."""
    return KEYWORDS["domains"].get(domain_id, KEYWORDS["default"])


def meta_payload() -> dict[str, Any]:
    """Small payload used by the frontend to stay in sync with server data."""
    return {
        "version": APP_VERSION,
        "domains": DOMAINS,
        "levels": LEVELS,
        "limits": {
            "max_file_mb": MAX_FILE_BYTES // (1024 * 1024),
            "max_text_chars": MAX_TEXT_CHARS,
        },
    }
