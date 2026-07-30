import os
from datetime import datetime

from config import ALLOWED_IMAGE_EXTENSIONS


def allowed_file(filename):
    return (
        "." in filename
        and filename.rsplit(".", 1)[1].lower() in ALLOWED_IMAGE_EXTENSIONS
    )


def validate_image(file_storage):
    """
    Verify the uploaded file is a genuine, decodable image before we save it.
    This prevents corrupt/malicious uploads from crashing PDF generation later,
    since reportlab decodes images lazily at PDF-build time rather than on load.
    Returns True if valid; resets the stream position either way.
    """
    try:
        from PIL import Image
        file_storage.stream.seek(0)
        img = Image.open(file_storage.stream)
        img.verify()
        file_storage.stream.seek(0)
        # verify() invalidates the image object; re-open to confirm it truly decodes
        img2 = Image.open(file_storage.stream)
        img2.load()
        file_storage.stream.seek(0)
        return True
    except Exception:
        try:
            file_storage.stream.seek(0)
        except Exception:
            pass
        return False


def to_float(value, default=0.0):
    """Safely coerce user-submitted form strings into floats."""
    try:
        if value is None or str(value).strip() == "":
            return default
        return round(float(str(value).replace(",", "").strip()), 2)
    except (ValueError, TypeError):
        return default


def fmt_money(value):
    try:
        value = float(value)
    except (ValueError, TypeError):
        value = 0.0
    return f"{value:,.2f}"


def fmt_date(value, fmt_in="%Y-%m-%d", fmt_out="%d %b %Y"):
    if not value:
        return ""
    try:
        return datetime.strptime(value[:10], fmt_in).strftime(fmt_out)
    except ValueError:
        return value


def today_str():
    return datetime.now().strftime("%Y-%m-%d")


def add_days(date_str, days):
    try:
        d = datetime.strptime(date_str, "%Y-%m-%d")
    except (ValueError, TypeError):
        d = datetime.now()
    return (d + __import__("datetime").timedelta(days=days)).strftime("%Y-%m-%d")


def fmt_filesize(num_bytes):
    try:
        num_bytes = float(num_bytes)
    except (ValueError, TypeError):
        return "-"
    for unit in ["B", "KB", "MB", "GB"]:
        if num_bytes < 1024:
            return f"{num_bytes:.0f} {unit}" if unit == "B" else f"{num_bytes:.1f} {unit}"
        num_bytes /= 1024
    return f"{num_bytes:.1f} TB"


def current_fy_label():
    today = datetime.now()
    start_year = today.year if today.month >= 4 else today.year - 1
    return f"{start_year}-{start_year + 1}"


def fy_options(span=6):
    """Recent financial year labels, most recent first, e.g. ['2026-2027', '2025-2026', ...]."""
    today = datetime.now()
    start_year = today.year if today.month >= 4 else today.year - 1
    return [f"{y}-{y + 1}" for y in range(start_year, start_year - span, -1)]


def fy_bounds(fy_label):
    """('2025-2026') -> ('2025-04-01', '2026-03-31') covering the Indian financial year."""
    try:
        start_year = int(fy_label.split("-")[0])
    except (ValueError, AttributeError, IndexError):
        start_year = datetime.now().year
    start = f"{start_year}-04-01"
    end = f"{start_year + 1}-03-31"
    return start, end


def month_bounds(month_str):
    """('2026-07') -> ('2026-07-01', '2026-07-31')."""
    try:
        d = datetime.strptime(month_str, "%Y-%m")
    except (ValueError, TypeError):
        d = datetime.now().replace(day=1)
    if d.month == 12:
        next_month = d.replace(year=d.year + 1, month=1)
    else:
        next_month = d.replace(month=d.month + 1)
    last_day = (next_month - __import__("datetime").timedelta(days=1)).day
    start = d.strftime("%Y-%m-01")
    end = d.strftime(f"%Y-%m-{last_day:02d}")
    return start, end


QUOTE_STATUS_LABELS = {
    "draft": ("Draft", "slate"),
    "sent": ("Sent", "blue"),
    "accepted": ("Accepted", "emerald"),
    "rejected": ("Rejected", "red"),
    "expired": ("Expired", "amber"),
}

PROJECT_STATUS_LABELS = {
    "planning": ("Planning", "slate"),
    "design": ("Design", "blue"),
    "approval": ("Approval Pending", "amber"),
    "execution": ("Execution", "indigo"),
    "on_hold": ("On Hold", "red"),
    "completed": ("Completed", "emerald"),
    "cancelled": ("Cancelled", "slate"),
}

BILL_STATUS_LABELS = {
    "unpaid": ("Unpaid", "red"),
    "partial": ("Partially Paid", "amber"),
    "paid": ("Paid", "emerald"),
    "overdue": ("Overdue", "red"),
    "cancelled": ("Cancelled", "slate"),
}

BADGE_COLOR_CLASSES = {
    "slate": "bg-slate-100 text-slate-700 border-slate-300",
    "blue": "bg-blue-100 text-blue-700 border-blue-300",
    "emerald": "bg-emerald-100 text-emerald-700 border-emerald-300",
    "red": "bg-red-100 text-red-700 border-red-300",
    "amber": "bg-amber-100 text-amber-700 border-amber-300",
    "indigo": "bg-indigo-100 text-indigo-700 border-indigo-300",
}


def status_badge(kind, status):
    mapping = {
        "quote": QUOTE_STATUS_LABELS,
        "project": PROJECT_STATUS_LABELS,
        "bill": BILL_STATUS_LABELS,
    }[kind]
    label, color = mapping.get(status, (status.title(), "slate"))
    return {"label": label, "classes": BADGE_COLOR_CLASSES.get(color, BADGE_COLOR_CLASSES["slate"])}


def recompute_bill_status(total_amount, amount_paid, due_date=None):
    total_amount = float(total_amount or 0)
    amount_paid = float(amount_paid or 0)
    if amount_paid <= 0:
        status = "unpaid"
    elif amount_paid < total_amount - 0.009:
        status = "partial"
    else:
        return "paid"

    if due_date and status != "paid":
        try:
            if datetime.strptime(due_date, "%Y-%m-%d") < datetime.now().replace(
                hour=0, minute=0, second=0, microsecond=0
            ):
                return "overdue"
        except ValueError:
            pass
    return status
