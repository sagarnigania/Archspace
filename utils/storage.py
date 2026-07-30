import os
import re
import time

from config import BASE_DIR, DATA_ROOT, UNASSIGNED_FOLDER
from werkzeug.utils import secure_filename

# Predefined drawing categories for a project. Firms can also add a custom
# one at upload time - it gets slugified into a new folder the same way.
DRAWING_CATEGORIES = [
    "Interior", "Exterior", "Electrical", "Plumbing", "Structural",
    "Govt Approval", "Raw DWG",
]


def slugify(text, max_len=28):
    text = (text or "").strip()
    text = re.sub(r"[^A-Za-z0-9]+", "_", text)
    text = re.sub(r"_+", "_", text).strip("_")
    if not text:
        text = "client"
    return text[:max_len]


def category_slug(category):
    return slugify(category, max_len=24) or "General"


def client_folder_name(first_name, last_name, user_id):
    """Short, filesystem-safe, human-identifiable client folder name."""
    name_part = slugify(f"{first_name}_{last_name}", max_len=22)
    return f"{name_part}_{user_id}"


def client_dir(first_name, last_name, user_id):
    folder = os.path.join(DATA_ROOT, client_folder_name(first_name, last_name, user_id))
    return folder


def ensure_client_tree(first_name, last_name, user_id):
    base = client_dir(first_name, last_name, user_id)
    for sub in ["Profile", "Quotations", "Bills", "Projects"]:
        os.makedirs(os.path.join(base, sub), exist_ok=True)
    return base


def rename_client_tree(old_first, old_last, first_name, last_name, user_id):
    """If a client's name changes, keep their folder name in sync."""
    old_path = client_dir(old_first, old_last, user_id)
    new_path = client_dir(first_name, last_name, user_id)
    if old_path != new_path and os.path.isdir(old_path) and not os.path.exists(new_path):
        os.rename(old_path, new_path)
    ensure_client_tree(first_name, last_name, user_id)
    return new_path


def quotations_dir(first_name, last_name, user_id):
    if not user_id:
        d = os.path.join(UNASSIGNED_FOLDER, "Quotations")
    else:
        d = os.path.join(client_dir(first_name, last_name, user_id), "Quotations")
    os.makedirs(d, exist_ok=True)
    return d


def bills_dir(first_name, last_name, user_id):
    if not user_id:
        d = os.path.join(UNASSIGNED_FOLDER, "Bills")
    else:
        d = os.path.join(client_dir(first_name, last_name, user_id), "Bills")
    os.makedirs(d, exist_ok=True)
    return d


def profile_dir(first_name, last_name, user_id):
    d = os.path.join(client_dir(first_name, last_name, user_id), "Profile")
    os.makedirs(d, exist_ok=True)
    return d


def project_dir(first_name, last_name, user_id, project_id):
    d = os.path.join(client_dir(first_name, last_name, user_id), "Projects", project_id)
    os.makedirs(d, exist_ok=True)
    return d


def project_drawing_dir(first_name, last_name, user_id, project_id, category):
    d = os.path.join(
        project_dir(first_name, last_name, user_id, project_id),
        "Drawings",
        category_slug(category),
    )
    os.makedirs(d, exist_ok=True)
    return d


def to_relpath(abs_path):
    """Store paths in the DB relative to BASE_DIR so the project stays portable."""
    return os.path.relpath(abs_path, BASE_DIR)


def from_relpath(rel_path):
    return os.path.join(BASE_DIR, rel_path)


def unique_safe_filename(directory, original_filename, max_len=70):
    """
    Sanitize + shorten a filename (keeps Windows/zip path-length limits happy)
    and guarantee no collision within `directory` by appending a short
    timestamp-based suffix if needed.
    """
    safe = secure_filename(original_filename) or "file"
    name, ext = os.path.splitext(safe)
    name = name[: max_len - len(ext) - 6] or "file"
    candidate = f"{name}{ext}"
    if not os.path.exists(os.path.join(directory, candidate)):
        return candidate
    suffix = str(int(time.time()))[-6:]
    return f"{name}_{suffix}{ext}"
