import os
import re
import sqlite3
from datetime import datetime

from werkzeug.security import generate_password_hash

from config import DB_FILE, BASE_DIR

SCHEMA_PATH = os.path.join(BASE_DIR, "schema.sql")

# ---------------------------------------------------------------------------
# Default admin login. Change these from inside the running app at
# Settings -> Login Credentials (recommended, works on an existing
# database), or change the values below BEFORE the app has been run for the
# first time - they only seed the database once, on first launch. Editing
# them later has no effect on an already-created instance/firm.db.
# ---------------------------------------------------------------------------
DEFAULT_ADMIN_USERNAME = "admin"
DEFAULT_ADMIN_PASSWORD = "ArchSpace@2026"

DEFAULT_CONFIG = {
    "company_name": "SCEAD Architects",
    "company_address": "SCEAD Architects, Gali no 3, Near Rajesh Piolet Chowk, Haryana 123401",
    "company_phone": "+91-9306226231",
    "company_email": "arbharatyadav@gmail.com",
    "company_gstin": "27AANCR5055K1Z8",
    "gst_rate": "8.00",
    "bank_details": "SBI BANK | A/C: 20295092417 | IFSC: SBIN0000705",
    "bank_branch": "Circular Road, Rewari",
    "terms_conditions": (
        "1. Payments are due within 15 days of invoice date.\n"
        "2. Post-approval design changes may incur extra charges."
    ),
    "bill_terms_conditions": (
        "1. Please make payment within the due date to avoid late fees.\n"
        "2. This is a computer generated bill and does not require a physical signature."
    ),
    "architect_name": "Arch. Bharat Yadav",
    "architect_reg_id": "CA/2018/92741",
    "logo_ext": "",
    "signature_ext": "",
    "validity_days": "7",
    "bill_due_days": "15",
    "admin_username": DEFAULT_ADMIN_USERNAME,
    "admin_password_hash": generate_password_hash(DEFAULT_ADMIN_PASSWORD),
    "hide_financials_default": "0",
    "theme_default": "system",
    "smtp_host": "",
    "smtp_port": "587",
    "smtp_username": "",
    "smtp_password": "",
    "smtp_use_tls": "1",
    "smtp_from_email": "",
    "whatsapp_phone_number_id": "",
    "whatsapp_access_token": "",
}

DEFAULT_SPECS = [
    ("Project Type", "Residential Villa"),
    ("Built-up Area", "999.97 sqft"),
    ("Number of Floors", "1"),
]

DEFAULT_PRICING = [
    ("Base Architectural Fee", "4500.00"),
]

# Columns that may not exist yet on an older instance.db - added here so
# upgrades don't need a manual migration step. (table, column, ddl_type_and_default)
MIGRATIONS = [
    ("quotations", "discount_type", "TEXT DEFAULT 'none'"),
    ("quotations", "discount_value", "REAL NOT NULL DEFAULT 0"),
    ("quotations", "discount_amount", "REAL NOT NULL DEFAULT 0"),
    ("quotations", "gst_inclusive", "INTEGER NOT NULL DEFAULT 0"),
    ("bills", "is_final", "INTEGER NOT NULL DEFAULT 0"),
    ("bills", "show_quote_breakdown", "INTEGER NOT NULL DEFAULT 0"),
    ("payments", "screenshot_path", "TEXT"),
    ("payments", "receipt_path", "TEXT"),
    ("quotations", "approval_status", "TEXT NOT NULL DEFAULT 'none'"),
    ("quotations", "sent_requested_by", "TEXT"),
    ("quotations", "sent_reviewed_by", "TEXT"),
    ("quotations", "sent_reviewed_at", "TEXT"),
    ("quotations", "sent_review_note", "TEXT"),
]

# Roles available for staff/login accounts (see the `accounts` table).
# 'admin'  -> full access, incl. managing accounts & approving quotations
# 'editor' -> normal user: read/write on most modules, restricted per RBAC map
# 'viewer' -> read-only user
ACCOUNT_ROLES = ("admin", "editor", "viewer")


def get_db_connection():
    conn = sqlite3.connect(DB_FILE, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def _run_migrations(conn):
    for table, column, ddl in MIGRATIONS:
        cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if column not in cols:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def init_db():
    with open(SCHEMA_PATH, "r") as f:
        schema = f.read()
    with get_db_connection() as conn:
        conn.executescript(schema)
        _run_migrations(conn)
        cur = conn.cursor()

        cur.execute("SELECT COUNT(*) FROM system_config")
        if cur.fetchone()[0] == 0:
            for k, v in DEFAULT_CONFIG.items():
                cur.execute(
                    "INSERT INTO system_config (key, value) VALUES (?, ?)", (k, v)
                )
            cur.executemany(
                "INSERT INTO default_specs (label, value, sort_order) VALUES (?, ?, ?)",
                [(l, v, i) for i, (l, v) in enumerate(DEFAULT_SPECS)],
            )
            cur.executemany(
                "INSERT INTO default_pricing (description, amount, sort_order) VALUES (?, ?, ?)",
                [(d, a, i) for i, (d, a) in enumerate(DEFAULT_PRICING)],
            )
        else:
            cur.execute("SELECT key FROM system_config")
            existing = {row[0] for row in cur.fetchall()}
            for k, v in DEFAULT_CONFIG.items():
                if k not in existing:
                    cur.execute(
                        "INSERT INTO system_config (key, value) VALUES (?, ?)", (k, v)
                    )
        conn.commit()

        # --- Seed the first admin account (once) ---
        # Older instances authenticated with a single admin_username /
        # admin_password_hash pair in system_config. On first run with the
        # new multi-user accounts table, we carry that same login forward
        # as the initial admin account so nobody gets locked out.
        cur.execute("SELECT COUNT(*) FROM accounts")
        if cur.fetchone()[0] == 0:
            cfg_rows = cur.execute(
                "SELECT key, value FROM system_config WHERE key IN ('admin_username','admin_password_hash')"
            ).fetchall()
            cfg = {r[0]: r[1] for r in cfg_rows}
            seed_username = cfg.get("admin_username") or DEFAULT_ADMIN_USERNAME
            seed_hash = cfg.get("admin_password_hash") or generate_password_hash(DEFAULT_ADMIN_PASSWORD)
            now = now_iso()
            cur.execute(
                """INSERT INTO accounts (account_id, full_name, username, email, password_hash,
                   role, status, created_by, last_login_at, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                ("ACC00001", "Administrator", seed_username, "", seed_hash,
                 "admin", "active", None, None, now, now),
            )
            conn.commit()


def next_sequence_id(conn, table, id_column, prefix):
    """Generate a human friendly, year-scoped, sequential ID like PRJ-2026-0007.
    (Kept for any legacy callers; new code uses the timestamp-based
    generators below, per the current ID format spec.)"""
    year = datetime.now().strftime("%Y")
    like_pattern = f"{prefix}-{year}-%"
    row = conn.execute(
        f"SELECT {id_column} FROM {table} WHERE {id_column} LIKE ? ORDER BY {id_column} DESC LIMIT 1",
        (like_pattern,),
    ).fetchone()
    if row:
        last_num = int(row[0].split("-")[-1])
        next_num = last_num + 1
    else:
        next_num = 1
    return f"{prefix}-{year}-{next_num:04d}"


def _unique_candidate(conn, table, id_column, base):
    """Append an incrementing counter to `base` until it's not already used."""
    candidate = base
    n = 1
    while conn.execute(
        f"SELECT 1 FROM {table} WHERE {id_column}=?", (candidate,)
    ).fetchone():
        n += 1
        candidate = f"{base}{n}"
    return candidate


def next_quote_id(conn):
    """Timestamp-based quotation ID: QTDDMMYYHHMMSS (no separators)."""
    now = datetime.now()
    base = f"QT{now.strftime('%d%m%y%H%M%S')}"
    return _unique_candidate(conn, "quotations", "quote_id", base)


def next_project_id(conn):
    """Timestamp-based project ID: PRJDDMMYYHHMMSS (no separators)."""
    now = datetime.now()
    base = f"PRJ{now.strftime('%d%m%y%H%M%S')}"
    return _unique_candidate(conn, "projects", "project_id", base)


def next_invoice_id(conn):
    """Invoice ID: INV-YYMMDD-Count, e.g. INV-260718-001 (a running count that
    resets each day, so it's short, unique and reads out meaningfully)."""
    now = datetime.now()
    prefix = f"INV-{now.strftime('%y%m%d')}-"
    row = conn.execute(
        "SELECT bill_id FROM bills WHERE bill_id LIKE ? ORDER BY bill_id DESC LIMIT 1",
        (f"{prefix}%",),
    ).fetchone()
    if row:
        try:
            last_count = int(row[0].split("-")[-1])
        except ValueError:
            last_count = 0
        next_count = last_count + 1
    else:
        next_count = 1
    candidate = f"{prefix}{next_count:03d}"
    # Extremely defensive fallback in case of a stray collision.
    n = next_count
    while conn.execute("SELECT 1 FROM bills WHERE bill_id=?", (candidate,)).fetchone():
        n += 1
        candidate = f"{prefix}{n:03d}"
    return candidate


def next_client_id(conn, mobile):
    """Client ID: CL + the client's mobile number digits (e.g. CL9876543210).
    Falls back to a timestamp if no mobile digits are available, and appends
    a counter suffix if that mobile number is already in use."""
    digits = re.sub(r"\D", "", mobile or "")
    if not digits:
        digits = datetime.now().strftime("%d%m%y%H%M%S")
    base = f"CL{digits}"
    return _unique_candidate(conn, "users", "user_id", base)


def insert_with_unique_id(conn, generate_id_fn, insert_fn, max_attempts=5):
    """Generates an ID and inserts a row with it, retrying with a freshly
    generated ID if that one turns out to already be taken.

    This guards against a real race condition: if two requests try to
    create a record (a client, quotation, bill, project, or account) at
    almost the same instant - e.g. someone double-clicking a "Save" button,
    or a slow network causing a retried form submission - both requests can
    compute the same ID (mobile-based client IDs, or timestamp-based IDs
    down to the second) before either one commits. Without this retry, the
    second request crashes with a raw sqlite3.IntegrityError. With it, the
    second request just quietly gets the next available ID instead.

    generate_id_fn(conn) -> a candidate ID string.
    insert_fn(candidate_id) -> runs the INSERT for that ID (does not commit).
    Returns the ID that was actually inserted. Re-raises the underlying
    IntegrityError if every attempt collides (astronomically unlikely).
    """
    last_err = None
    for _ in range(max_attempts):
        candidate = generate_id_fn(conn)
        try:
            insert_fn(candidate)
            conn.commit()
            return candidate
        except sqlite3.IntegrityError as e:
            conn.rollback()
            last_err = e
    raise last_err


def now_iso():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def next_account_id(conn):
    """Staff/login account ID: ACC + 5-digit running counter, e.g. ACC00002."""
    row = conn.execute(
        "SELECT account_id FROM accounts WHERE account_id LIKE 'ACC%' ORDER BY account_id DESC LIMIT 1"
    ).fetchone()
    if row:
        try:
            last_num = int(row[0].replace("ACC", ""))
        except ValueError:
            last_num = 0
        next_num = last_num + 1
    else:
        next_num = 1
    return _unique_candidate(conn, "accounts", "account_id", f"ACC{next_num:05d}")


def log_activity(conn, action, entity_type=None, entity_id=None, description="",
                  account_id=None, username=None, role=None, ip_address=None):
    """Write one row to the platform activity log. Safe to call inside an
    already-open connection/transaction; caller is responsible for commit()."""
    conn.execute(
        """INSERT INTO activity_log
           (account_id, username, role, action, entity_type, entity_id, description, ip_address, created_at)
           VALUES (?,?,?,?,?,?,?,?,?)""",
        (account_id, username, role, action, entity_type, entity_id, description, ip_address, now_iso()),
    )
