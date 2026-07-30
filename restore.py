#!/usr/bin/env python3
"""
Standalone restore script for ArchSpace.

REPLACES the current database, client files, and firm assets (logo/
signature) with the contents of a backup .zip made by backup.py (or
downloaded from Settings → Backup & Restore in the app). A safety backup
of whatever is currently here is taken automatically first, so a bad
restore can always be undone.

Also doubles as the migration path to a new server: copy the backup .zip
over, run this script there, and you're fully moved.

Usage:
    python restore.py /path/to/archspace_backup_20260722_101500.zip
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from utils.backup import restore_backup, read_manifest, RestoreError  # noqa: E402


def main():
    if len(sys.argv) != 2:
        print("Usage: python restore.py <backup_file.zip>")
        sys.exit(1)

    zip_path = sys.argv[1]
    if not os.path.exists(zip_path):
        print(f"❌ File not found: {zip_path}")
        sys.exit(1)

    try:
        manifest = read_manifest(zip_path)
    except Exception as e:
        print(f"❌ Couldn't read this backup file: {e}")
        sys.exit(1)

    if manifest:
        print("Backup details:")
        print(f"  Made at: {manifest.get('created_at')}")
        print("  Row counts:")
        for table, count in (manifest.get("table_counts") or {}).items():
            if count is not None:
                print(f"    - {table}: {count}")

    print("\n⚠️  This will REPLACE the current database, client files, and firm")
    print("    assets with the contents of this backup. A safety backup of the")
    print("    current state will be taken automatically first.")
    confirm = input("\nType RESTORE to continue: ").strip()
    if confirm != "RESTORE":
        print("Cancelled — nothing was changed.")
        sys.exit(0)

    try:
        manifest, safety_path = restore_backup(zip_path)
    except RestoreError as e:
        print(f"❌ Restore failed: {e}")
        sys.exit(1)

    print(f"\n✅ Restore complete (backup was made {manifest.get('created_at','')}).")
    if safety_path:
        print(f"   A safety copy of your previous data was saved to: {safety_path}")
    print("   Restart the ArchSpace app (if it's running) to pick up the restored data.")


if __name__ == "__main__":
    main()
