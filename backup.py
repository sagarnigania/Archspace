#!/usr/bin/env python3
"""
Standalone backup script for ArchSpace.

Creates a single .zip containing the full database (accounts, clients,
quotations, projects, bills, payments, activity log, settings — everything)
plus every client file (quotation/bill PDFs, drawings, site photos, payment
receipts) and the firm logo/signature.

Usage:
    python backup.py                      # writes to ./backups/archspace_backup_<timestamp>.zip
    python backup.py /path/to/output.zip  # writes to a specific path

The same file can be restored with restore.py, or uploaded in the app under
Settings → Backup & Restore — including on a different server, for
migrating ArchSpace to new hardware.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from utils.backup import create_backup  # noqa: E402


def main():
    if len(sys.argv) > 1:
        output_path = sys.argv[1]
    else:
        backups_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "backups")
        os.makedirs(backups_dir, exist_ok=True)
        output_path = None  # create_backup() will timestamp it; we move it into backups/ below

    path, manifest = create_backup(output_path)

    if output_path is None:
        backups_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "backups")
        final_path = os.path.join(backups_dir, os.path.basename(path))
        os.replace(path, final_path)
        path = final_path

    size_mb = os.path.getsize(path) / (1024 * 1024)
    print(f"✅ Backup created: {path} ({size_mb:.1f} MB)")
    print(f"   Made at: {manifest['created_at']}")
    print("   Row counts:")
    for table, count in manifest["table_counts"].items():
        if count is not None:
            print(f"     - {table}: {count}")


if __name__ == "__main__":
    main()
