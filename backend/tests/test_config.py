"""Tests for Item 7: Verify pytest.ini configures pythonpath = . cleanly."""

from __future__ import annotations

import configparser
from pathlib import Path


def test_pytest_ini_sets_pythonpath():
    ini_path = Path(__file__).resolve().parents[1] / "pytest.ini"
    assert ini_path.exists()
    cfg = configparser.ConfigParser()
    cfg.read(ini_path, encoding="utf-8")
    assert cfg.has_section("pytest")
    assert cfg.get("pytest", "pythonpath") == "."
