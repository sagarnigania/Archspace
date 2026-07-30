import os

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

DB_FILE = os.path.join(BASE_DIR, "instance", "firm.db")

# Firm-level branding assets (logo / signature) - not tied to any one client.
ASSETS_FOLDER = os.path.join(BASE_DIR, "assets")

# All client-specific files (quotations, bills, project drawings, site photos)
# live under here in a per-client folder tree. See utils/storage.py.
DATA_ROOT = os.path.join(BASE_DIR, "client_data")
UNASSIGNED_FOLDER = os.path.join(DATA_ROOT, "_unassigned")

ALLOWED_IMAGE_EXTENSIONS = {"png", "jpg", "jpeg", "gif", "webp", "bmp"}
ALLOWED_DRAWING_EXTENSIONS = {
    "dwg", "dxf", "pdf", "png", "jpg", "jpeg", "webp", "tif", "tiff", "zip", "rvt", "skp"
}
MAX_CONTENT_LENGTH = 25 * 1024 * 1024  # 25 MB upload cap (drawing files can be large)

for folder in [
    os.path.dirname(DB_FILE),
    ASSETS_FOLDER,
    DATA_ROOT,
    os.path.join(UNASSIGNED_FOLDER, "Quotations"),
    os.path.join(UNASSIGNED_FOLDER, "Bills"),
]:
    os.makedirs(folder, exist_ok=True)


class Config:
    SECRET_KEY = os.environ.get("SECRET_KEY", "dev-secret-key-change-me")
    MAX_CONTENT_LENGTH = MAX_CONTENT_LENGTH
    JSON_SORT_KEYS = False
