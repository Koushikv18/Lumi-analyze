"""Security validation, read-only database safeguards, and PII masking."""

from __future__ import annotations

import re
import sqlite3
from pathlib import Path
from typing import Tuple

from fastapi import HTTPException, UploadFile

from .config import ALLOWED_EXTENSIONS, MAX_UPLOAD_BYTES

SQLITE_MAGIC = b"SQLite format 3\x00"
ZIP_MAGIC = b"PK\x03\x04"

EMAIL_RE = re.compile(r"^([^@\s]{1,2})([^@\s]*)(@[^@\s]+\.[^@\s]+)$")
USN_VALUE_RE = re.compile(r"^[0-9][A-Za-z]{2}\d{2}[A-Za-z]{2,3}\d{2,4}$")


def sanitize_filename(filename: str | None) -> str:
    """Return a safe basename without directory traversal components."""
    if not filename:
        return "upload"
    name = Path(filename).name.strip()
    name = re.sub(r"[^A-Za-z0-9._\- ]+", "_", name)
    return name or "upload"


def validate_extension(filename: str) -> str:
    """Ensure the uploaded file extension is supported."""
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        allowed = ", ".join(sorted(ALLOWED_EXTENSIONS))
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{ext or 'none'}'. Please upload one of: {allowed}.",
        )
    return ext


async def save_upload_limited(upload: UploadFile, dest_path: Path) -> int:
    """Stream upload to disk while enforcing MAX_UPLOAD_BYTES."""
    total = 0
    chunk_size = 1024 * 1024
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with dest_path.open("wb") as out:
            while True:
                chunk = await upload.read(chunk_size)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_UPLOAD_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds the {MAX_UPLOAD_BYTES // (1024 * 1024)} MB upload size limit.",
                    )
                out.write(chunk)
    except HTTPException:
        dest_path.unlink(missing_ok=True)
        raise
    if total == 0:
        dest_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Uploaded file is empty (0 bytes).")
    return total


def validate_magic_bytes(file_path: Path, ext: str) -> None:
    """Check file header bytes match the declared file extension."""
    with file_path.open("rb") as f:
        head = f.read(8192)

    if ext == ".xlsx":
        if not head.startswith(ZIP_MAGIC):
            raise HTTPException(
                status_code=400,
                detail="Invalid XLSX file: file signature does not match an Excel (.xlsx) workbook.",
            )
    elif ext in {".sqlite", ".db", ".sqlite3"}:
        if not head.startswith(SQLITE_MAGIC):
            raise HTTPException(
                status_code=400,
                detail="Invalid SQLite file: missing 'SQLite format 3' header.",
            )
    elif ext == ".csv":
        if b"\x00" in head:
            raise HTTPException(
                status_code=400,
                detail="Invalid CSV file: binary NUL bytes detected. Please upload a valid text CSV.",
            )


def open_sqlite_readonly(file_path: Path) -> sqlite3.Connection:
    """Open an untrusted SQLite file strictly read-only without executing uploaded SQL."""
    resolved = file_path.resolve()
    uri = f"file:{resolved.as_posix()}?mode=ro"
    try:
        conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
        # Verify integrity/readability with a simple read-only pragma
        conn.execute("PRAGMA query_only = ON;")
        return conn
    except sqlite3.Error as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Could not open SQLite database in read-only mode: {exc}",
        ) from exc


def quote_identifier(identifier: str) -> str:
    """Safely double-quote a SQL identifier."""
    escaped = identifier.replace('"', '""')
    return f'"{escaped}"'


def mask_email(value: str) -> str:
    """Mask an email address, preserving only 1-2 prefix characters and domain."""
    s = str(value).strip()
    m = EMAIL_RE.match(s)
    if not m:
        return "***"
    prefix, _, domain = m.groups()
    return f"{prefix}***{domain}"


def mask_phone(value: str) -> str:
    """Mask a phone number, keeping only the last 4 digits visible."""
    s = str(value).strip()
    digits = re.sub(r"\D", "", s)
    if len(digits) < 4:
        return "****"
    return f"{'*' * max(4, len(digits) - 4)}{digits[-4:]}"


def mask_name(value: str) -> str:
    """Mask a person's name while preserving short initial hints."""
    parts = [p for p in str(value).strip().split() if p]
    if not parts:
        return "***"
    masked = []
    for p in parts:
        if len(p) == 1:
            masked.append("*")
        elif len(p) == 2:
            masked.append(f"{p[0]}*")
        else:
            masked.append(f"{p[:2]}***")
    return " ".join(masked)


def mask_student_id(value: str) -> str:
    """Mask a student ID / USN, keeping only brief prefix/suffix characters."""
    s = re.sub(r"\s+", "", str(value).strip())
    if len(s) <= 4:
        return "***"
    return f"{s[:2]}***{s[-2:]}"


def mask_personal_value(value: object, column_hint: str = "") -> object:
    """Mask emails, phone numbers, names, and student IDs."""
    if value is None:
        return None
    s = str(value).strip()
    if not s:
        return value
    if "@" in s and EMAIL_RE.match(s):
        return mask_email(s)
    hint = column_hint.lower()
    if USN_VALUE_RE.match(s) or any(k in hint for k in ("usn", "student_id", "roll")):
        return mask_student_id(s)
    hint_tokens = {t for t in re.split(r"[^a-z0-9]+", hint) if t}
    is_non_phone_col = bool(
        hint_tokens
        & {
            "isbn",
            "ean",
            "upc",
            "gtin",
            "asin",
            "issn",
            "order",
            "invoice",
            "tracking",
            "barcode",
            "serial",
            "account",
            "sku",
            "amount",
            "price",
            "revenue",
            "total",
        }
    )
    has_phone_hint = bool(hint_tokens & {"phone", "mobile", "contact", "tel", "telephone", "whatsapp", "fax", "cell"})
    digits = re.sub(r"[\s\-\+\(\).]", "", s)
    if not is_non_phone_col and re.fullmatch(r"\d{7,15}", digits):
        has_phone_punct = s.startswith("+") or ("(" in s and ")" in s)
        if has_phone_hint or (has_phone_punct and not s.startswith(("978-", "979-"))):
            return mask_phone(s)
    if any(k in hint for k in ("participant", "lead", "attendee", "full_name", "first_name", "last_name")):
        return mask_name(s)
    return value


def detect_file_type_label(ext: str) -> Tuple[str, str]:
    """Return human-readable format label."""
    mapping = {
        ".csv": ("csv", "CSV"),
        ".xlsx": ("xlsx", "Excel (.xlsx)"),
        ".sqlite": ("sqlite", "SQLite"),
        ".db": ("sqlite", "SQLite"),
        ".sqlite3": ("sqlite", "SQLite"),
    }
    return mapping.get(ext, ("unknown", ext))
