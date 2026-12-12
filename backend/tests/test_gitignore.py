"""Tests for Item 1: Ensure .gitignore excludes data formats and no data files are tracked."""

from __future__ import annotations

import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_gitignore_contains_data_patterns():
    gitignore = (REPO_ROOT / ".gitignore").read_text(encoding="utf-8")
    for pattern in ("data/", "uploads/", "*.xlsx", "*.xls", "*.csv", "*.sqlite", "*.db"):
        assert pattern in gitignore


def test_no_data_files_tracked_in_git():
    res = subprocess.run(
        ["git", "ls-files"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    tracked = [line.strip().lower() for line in res.stdout.splitlines() if line.strip()]
    forbidden_exts = (".xlsx", ".xls", ".csv", ".sqlite", ".db")
    for path in tracked:
        assert not path.endswith(forbidden_exts), f"Tracked data file found: {path}"
        assert not path.startswith("data/"), f"Tracked file in data/ found: {path}"
