"""
Full backup / restore / migration for ArchSpace.

A backup is a single .zip containing:
  - database/firm.db   -- a consistent snapshot of the whole SQLite database
                           (accounts, activity log, clients, quotations,
                           projects, bills, payments, milestones, settings —
                           everything)
  - assets/             -- firm logo & signature
  - client_data/         -- every client's quotation/bill PDFs, drawings,
                           site photos, payment receipts, etc.
  - manifest.json       -- metadata about the backup (when it was made, row
                           counts, format version) used to sanity-check a
                           file before restoring it.

This is used both by the in-app Settings → Backup & Restore page (admin
only) and by the standalone backup.py / restore.py CLI scripts, so the
same backup file works for either — including migrating to a brand new
server (just copy the .zip over and run restore.py, or upload it in
Settings).
"""
import json
import os
import shutil
import sqlite3
import tempfile
import zipfile
from datetime import datetime

from config import DB_FILE, ASSETS_FOLDER, DATA_ROOT, UNASSIGNED_FOLDER

BACKUP_FORMAT_VERSION = 1

TABLE_COUNT_NAMES = [
    "accounts", "activity_log", "users", "quotations", "quotation_items",
    "quotation_specs", "default_specs", "default_pricing",
    "projects", "project_milestones", "project_files",
    "bills", "bill_items", "payments", "payment_reminders", "system_config",
]


def _snapshot_db(dest_path):
    """Copy the live SQLite DB to dest_path using the backup API, so we get a
    consistent point-in-time snapshot even while the app is being used."""
    src = sqlite3.connect(DB_FILE)
    dst = sqlite3.connect(dest_path)
    with dst:
        src.backup(dst)
    src.close()
    dst.close()


def _table_counts(db_path):
    counts = {}
    try:
        conn = sqlite3.connect(db_path)
        for tbl in TABLE_COUNT_NAMES:
            try:
                counts[tbl] = conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
            except Exception:
                counts[tbl] = None
        conn.close()
    except Exception:
        pass
    return counts


def create_backup(output_path=None):
    """Builds a full backup zip and returns its path. If output_path isn't
    given, a timestamped file is created in the system temp directory."""
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    if output_path is None:
        output_path = os.path.join(tempfile.gettempdir(), f"archspace_backup_{ts}.zip")

    tmp_db = os.path.join(tempfile.gettempdir(), f"archspace_snapshot_{ts}.db")
    try:
        _snapshot_db(tmp_db)
        manifest = {
            "app": "ArchSpace",
            "backup_format_version": BACKUP_FORMAT_VERSION,
            "created_at": datetime.now().isoformat(timespec="seconds"),
            "table_counts": _table_counts(tmp_db),
        }

        with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.write(tmp_db, "database/firm.db")
            zf.writestr("manifest.json", json.dumps(manifest, indent=2))

            for label, folder in (("assets", ASSETS_FOLDER), ("client_data", DATA_ROOT)):
                if os.path.isdir(folder):
                    for root, _dirs, files in os.walk(folder):
                        for fname in files:
                            full = os.path.join(root, fname)
                            rel = os.path.join(label, os.path.relpath(full, folder))
                            zf.write(full, rel)
    finally:
        if os.path.exists(tmp_db):
            os.remove(tmp_db)

    return output_path, manifest


def read_manifest(zip_path):
    with zipfile.ZipFile(zip_path, "r") as zf:
        if "manifest.json" not in zf.namelist():
            return None
        with zf.open("manifest.json") as f:
            return json.load(f)


class RestoreError(RuntimeError):
    pass


def restore_backup(zip_path, make_safety_backup=True):
    """Restores DB + assets + client_data from a backup zip, REPLACING all
    current data. Returns (manifest, safety_backup_path_or_None). Raises
    RestoreError on any problem, before anything is touched."""
    if not os.path.exists(zip_path) or not zipfile.is_zipfile(zip_path):
        raise RestoreError("That doesn't look like a valid backup file (not a zip).")

    with zipfile.ZipFile(zip_path, "r") as zf:
        names = set(zf.namelist())
        if "manifest.json" not in names or "database/firm.db" not in names:
            raise RestoreError("This zip doesn't look like an ArchSpace backup (missing manifest.json or database/firm.db).")

        manifest = json.loads(zf.read("manifest.json"))
        if manifest.get("backup_format_version", 0) > BACKUP_FORMAT_VERSION:
            raise RestoreError("This backup was made by a newer version of ArchSpace and can't be restored here.")

        safety_backup_path = None
        if make_safety_backup and os.path.exists(DB_FILE):
            safety_backup_path, _ = create_backup()

        tmp_dir = tempfile.mkdtemp(prefix="archspace_restore_")
        try:
            zf.extractall(tmp_dir)

            new_db = os.path.join(tmp_dir, "database", "firm.db")
            if not os.path.exists(new_db):
                raise RestoreError("Backup is missing its database file.")
            os.makedirs(os.path.dirname(DB_FILE), exist_ok=True)
            shutil.copy2(new_db, DB_FILE)

            new_assets = os.path.join(tmp_dir, "assets")
            if os.path.isdir(new_assets):
                if os.path.isdir(ASSETS_FOLDER):
                    shutil.rmtree(ASSETS_FOLDER)
                shutil.copytree(new_assets, ASSETS_FOLDER)

            new_data = os.path.join(tmp_dir, "client_data")
            if os.path.isdir(new_data):
                if os.path.isdir(DATA_ROOT):
                    shutil.rmtree(DATA_ROOT)
                shutil.copytree(new_data, DATA_ROOT)
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    # Re-create the always-expected folders in case the backup predates them.
    os.makedirs(os.path.join(UNASSIGNED_FOLDER, "Quotations"), exist_ok=True)
    os.makedirs(os.path.join(UNASSIGNED_FOLDER, "Bills"), exist_ok=True)

    return manifest, safety_backup_path
