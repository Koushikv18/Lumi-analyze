"""Configuration constants for Lumi-Analyze."""

from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
UPLOAD_ROOT = BASE_DIR / "uploads"

# 50 MB max upload size for untrusted files
MAX_UPLOAD_BYTES = 50 * 1024 * 1024

ALLOWED_EXTENSIONS = {".csv", ".xlsx", ".sqlite", ".db", ".sqlite3"}

# Auto-expire idle sessions after 2 hours
SESSION_TTL_SECONDS = 2 * 60 * 60
