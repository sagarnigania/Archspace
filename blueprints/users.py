import io
import os
import sqlite3

from flask import Blueprint, render_template, request, redirect, url_for, flash, jsonify, send_file

from db import get_db_connection, next_client_id, now_iso
from utils.helpers import allowed_file, status_badge, validate_image, fmt_filesize
from utils.storage import (
    ensure_client_tree, profile_dir, unique_safe_filename, to_relpath, from_relpath,
    DRAWING_CATEGORIES,
)
from utils.rbac import block_viewer, admin_only, log_activity

users_bp = Blueprint("users", __name__)


@users_bp.route("/")
def list_users():
    with get_db_connection() as conn:
        rows = conn.execute(
            """
            SELECT u.*,
                   (SELECT COUNT(*) FROM quotations q WHERE q.user_id = u.user_id) AS quote_count,
                   (SELECT COUNT(*) FROM projects p WHERE p.user_id = u.user_id) AS project_count,
                   (SELECT COALESCE(SUM(b.total_amount - b.amount_paid), 0) FROM bills b WHERE b.user_id = u.user_id AND b.status != 'cancelled') AS outstanding
            FROM users u
            ORDER BY u.created_at DESC
            """
        ).fetchall()
    q = request.args.get("q", "").strip().lower()
    users_list = [dict(r) for r in rows]
    if q:
        users_list = [
            u for u in users_list
            if q in f"{u['first_name']} {u['last_name']} {u['user_id']} {u['mobile'] or ''} {u['email'] or ''}".lower()
        ]
    return render_template("users/list.html", active_tab="users", users_list=users_list, search_q=request.args.get("q", ""))


@users_bp.route("/api/search")
def api_search_users():
    """Powers the searchable client picker used on quotation/bill forms."""
    q = request.args.get("q", "").strip().lower()
    limit = min(int(request.args.get("limit", 20) or 20), 50)
    with get_db_connection() as conn:
        if q:
            rows = conn.execute(
                """SELECT user_id, first_name, last_name, mobile, project_type FROM users
                   WHERE lower(first_name || ' ' || last_name || ' ' || user_id || ' ' || COALESCE(mobile,'') || ' ' || COALESCE(email,'')) LIKE ?
                   ORDER BY created_at DESC LIMIT ?""",
                (f"%{q}%", limit),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT user_id, first_name, last_name, mobile, project_type FROM users ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
    results = [
        {
            "user_id": r["user_id"],
            "label": f"{r['first_name']} {r['last_name']}",
            "sublabel": f"{r['user_id']} · {r['mobile'] or ''}" + (f" · {r['project_type']}" if r["project_type"] else ""),
        }
        for r in rows
    ]
    return jsonify(results)


# --- Export: all clients directory, Excel or PDF ---

@users_bp.route("/export.xlsx")
@admin_only
def export_users_xlsx():
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment

    with get_db_connection() as conn:
        rows = conn.execute(
            """
            SELECT u.*,
                   (SELECT COUNT(*) FROM quotations q WHERE q.user_id = u.user_id) AS quote_count,
                   (SELECT COUNT(*) FROM projects p WHERE p.user_id = u.user_id) AS project_count,
                   (SELECT COALESCE(SUM(b.total_amount), 0) FROM bills b WHERE b.user_id = u.user_id AND b.status != 'cancelled') AS total_billed,
                   (SELECT COALESCE(SUM(b.amount_paid), 0) FROM bills b WHERE b.user_id = u.user_id AND b.status != 'cancelled') AS total_paid
            FROM users u ORDER BY u.created_at DESC
            """
        ).fetchall()

    wb = Workbook()
    ws = wb.active
    ws.title = "Clients"

    headers = [
        "Client ID", "First Name", "Last Name", "Mobile", "Alt Mobile", "Email", "Address",
        "Project Type", "Site Location", "Site Area", "Site Direction", "Notes",
        "Quotations", "Projects", "Total Billed", "Total Received", "Outstanding",
        "Client Since (Created At)",
    ]
    ws.append(headers)
    header_fill = PatternFill(start_color="1A365D", end_color="1A365D", fill_type="solid")
    for col_idx, _ in enumerate(headers, start=1):
        cell = ws.cell(row=1, column=col_idx)
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="center")

    for r in rows:
        outstanding = float(r["total_billed"] or 0) - float(r["total_paid"] or 0)
        ws.append([
            r["user_id"], r["first_name"], r["last_name"], r["mobile"], r["alt_mobile"] or "",
            r["email"] or "", r["address"] or "", r["project_type"] or "", r["site_location"] or "",
            r["site_area"] or "", r["site_direction"] or "", r["notes"] or "",
            r["quote_count"], r["project_count"],
            round(float(r["total_billed"] or 0), 2), round(float(r["total_paid"] or 0), 2),
            round(outstanding, 2), r["created_at"],
        ])

    widths = [16, 14, 14, 14, 14, 24, 28, 18, 20, 12, 14, 24, 10, 10, 14, 14, 14, 18]
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[chr(64 + i) if i <= 26 else "A"].width = w

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return send_file(
        buf, as_attachment=True, download_name="archspace_clients.xlsx",
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@users_bp.route("/export.pdf")
@admin_only
def export_users_pdf():
    from reportlab.lib.pagesizes import landscape, letter
    from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer
    from reportlab.lib import colors
    from utils.pdf_common import SECTION_HEADING, BODY_STYLE

    with get_db_connection() as conn:
        rows = conn.execute(
            """
            SELECT u.*,
                   (SELECT COUNT(*) FROM quotations q WHERE q.user_id = u.user_id) AS quote_count,
                   (SELECT COUNT(*) FROM projects p WHERE p.user_id = u.user_id) AS project_count,
                   (SELECT COALESCE(SUM(b.total_amount - b.amount_paid), 0) FROM bills b WHERE b.user_id = u.user_id AND b.status != 'cancelled') AS outstanding
            FROM users u ORDER BY u.created_at DESC
            """
        ).fetchall()

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(letter), leftMargin=30, rightMargin=30, topMargin=30, bottomMargin=30)
    story = [Paragraph("ArchSpace — Client Directory Export", SECTION_HEADING), Spacer(1, 6)]

    data = [["Client ID", "Name", "Mobile", "Email", "Project Type", "Quotes", "Projects", "Outstanding (INR)", "Client Since"]]
    for r in rows:
        data.append([
            r["user_id"], f"{r['first_name']} {r['last_name']}", r["mobile"] or "-", r["email"] or "-",
            r["project_type"] or "-", str(r["quote_count"]), str(r["project_count"]),
            f"{r['outstanding']:,.2f}", (r["created_at"] or "")[:10],
        ])

    table = Table(data, repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1A365D")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E0")),
        ("PADDING", (0, 0), (-1, -1), 5),
        ("ALIGN", (5, 0), (7, -1), "RIGHT"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F7FAFC")]),
    ]))
    story.append(table)
    doc.build(story)
    buf.seek(0)
    return send_file(buf, as_attachment=True, download_name="archspace_clients.pdf", mimetype="application/pdf")


@users_bp.route("/<uid>")
def detail_user(uid):
    with get_db_connection() as conn:
        user = conn.execute("SELECT * FROM users WHERE user_id=?", (uid,)).fetchone()
        if not user:
            flash("Client not found.", "error")
            return redirect(url_for("users.list_users"))
        quotes = conn.execute(
            "SELECT * FROM quotations WHERE user_id=? ORDER BY created_at DESC", (uid,)
        ).fetchall()
        projects = conn.execute(
            "SELECT * FROM projects WHERE user_id=? ORDER BY created_at DESC", (uid,)
        ).fetchall()
        bills = conn.execute(
            "SELECT * FROM bills WHERE user_id=? ORDER BY created_at DESC", (uid,)
        ).fetchall()

        # Drawings & project files, grouped project-wise, for every project this client has.
        drawings_by_project = []
        for p in projects:
            files = conn.execute(
                "SELECT * FROM project_files WHERE project_id=? ORDER BY category, uploaded_at DESC",
                (p["project_id"],),
            ).fetchall()
            if not files:
                continue
            by_cat = {}
            for f in files:
                by_cat.setdefault(f["category"], []).append(dict(f, size_label=fmt_filesize(f["file_size"])))
            drawings_by_project.append({
                "project_id": p["project_id"], "title": p["title"], "status": p["status"],
                "by_category": by_cat,
            })

    quotes = [dict(r, badge=status_badge("quote", r["status"])) for r in quotes]
    projects = [dict(r, badge=status_badge("project", r["status"])) for r in projects]
    bills = [dict(r, badge=status_badge("bill", r["status"]), balance=(r["total_amount"] - r["amount_paid"])) for r in bills]

    total_billed = sum(b["total_amount"] for b in bills if b["status"] != "cancelled")
    total_paid = sum(b["amount_paid"] for b in bills if b["status"] != "cancelled")

    return render_template(
        "users/detail.html", active_tab="users", user=dict(user),
        quotes=quotes, projects=projects, bills=bills,
        total_billed=total_billed, total_paid=total_paid,
        outstanding=total_billed - total_paid,
        drawings_by_project=drawings_by_project,
    )


@users_bp.route("/save", methods=["POST"])
@block_viewer
def save_user():
    action_type = request.form.get("action_type", "create")
    now = now_iso()

    fields = {
        "first_name": request.form.get("first_name", "").strip(),
        "last_name": request.form.get("last_name", "").strip(),
        "email": request.form.get("email", "").strip(),
        "mobile": request.form.get("mobile", "").strip(),
        "alt_mobile": request.form.get("alt_mobile", "").strip(),
        "address": request.form.get("address", "").strip(),
        "project_type": request.form.get("project_type", "").strip(),
        "site_location": request.form.get("site_location", "").strip(),
        "site_area": request.form.get("site_area", "").strip(),
        "site_direction": request.form.get("site_direction", "").strip(),
        "notes": request.form.get("notes", "").strip(),
    }

    if not fields["first_name"] or not fields["last_name"] or not fields["mobile"]:
        flash("First name, last name and mobile are required.", "error")
        return redirect(request.referrer or url_for("users.list_users"))

    with get_db_connection() as conn:
        if action_type == "update":
            uid = request.form.get("user_id")
            existing = conn.execute("SELECT * FROM users WHERE user_id=?", (uid,)).fetchone()
            if not existing:
                flash("Client not found.", "error")
                return redirect(url_for("users.list_users"))

            photo_rel = existing["site_photo_path"]
            if "dimensions_photo" in request.files:
                file = request.files["dimensions_photo"]
                if file and file.filename != "":
                    if allowed_file(file.filename) and validate_image(file):
                        pdir = profile_dir(existing["first_name"], existing["last_name"], uid)
                        fname = unique_safe_filename(pdir, file.filename)
                        file.save(os.path.join(pdir, fname))
                        photo_rel = to_relpath(os.path.join(pdir, fname))
                    else:
                        flash("Site photo was not a valid image and was not saved.", "warning")

            conn.execute(
                """UPDATE users SET first_name=?, last_name=?, email=?, mobile=?, alt_mobile=?,
                   address=?, project_type=?, site_location=?, site_area=?, site_direction=?,
                   notes=?, site_photo_path=?, updated_at=? WHERE user_id=?""",
                (*fields.values(), photo_rel, now, uid),
            )
            conn.commit()
            log_activity("update", entity_type="client", entity_id=uid,
                         description=f"Updated client {fields['first_name']} {fields['last_name']}.")
            flash("Client details updated.", "success")
            return redirect(url_for("users.detail_user", uid=uid))
        else:
            # Reserve the client ID by inserting first (before touching the
            # filesystem). If two requests race to create a client with the
            # same mobile number at the same instant (e.g. a double-clicked
            # submit button), both would otherwise compute the identical
            # "CL<mobile digits>" ID and the second INSERT would crash with
            # a raw IntegrityError. Instead, retry with a freshly
            # regenerated ID a few times until it succeeds.
            uid = None
            for _attempt in range(5):
                candidate = next_client_id(conn, fields["mobile"])
                try:
                    conn.execute(
                        """INSERT INTO users (user_id, first_name, last_name, email, mobile, alt_mobile,
                           address, project_type, site_location, site_area, site_direction, notes,
                           site_photo_path, created_at, updated_at)
                           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        (candidate, *fields.values(), None, now, now),
                    )
                    conn.commit()
                    uid = candidate
                    break
                except sqlite3.IntegrityError:
                    conn.rollback()
                    continue

            if uid is None:
                flash("Couldn't create this client due to a conflicting ID - please try again.", "error")
                return redirect(url_for("users.list_users"))

            # Now that the client row exists with a confirmed unique ID,
            # create their folder tree and handle any uploaded photo.
            ensure_client_tree(fields["first_name"], fields["last_name"], uid)

            photo_rel = None
            if "dimensions_photo" in request.files:
                file = request.files["dimensions_photo"]
                if file and file.filename != "":
                    if allowed_file(file.filename) and validate_image(file):
                        pdir = profile_dir(fields["first_name"], fields["last_name"], uid)
                        fname = unique_safe_filename(pdir, file.filename)
                        file.save(os.path.join(pdir, fname))
                        photo_rel = to_relpath(os.path.join(pdir, fname))
                        conn.execute("UPDATE users SET site_photo_path=? WHERE user_id=?", (photo_rel, uid))
                        conn.commit()
                    else:
                        flash("Site photo was not a valid image and was not saved.", "warning")

            log_activity("create", entity_type="client", entity_id=uid,
                         description=f"Added new client {fields['first_name']} {fields['last_name']}.")
            flash(f"New client {uid} added, and their folder structure was created.", "success")
            return redirect(url_for("users.detail_user", uid=uid))


@users_bp.route("/<uid>/delete", methods=["POST"])
@admin_only
def delete_user(uid):
    with get_db_connection() as conn:
        counts = conn.execute(
            """SELECT
                 (SELECT COUNT(*) FROM projects WHERE user_id=?) AS pc,
                 (SELECT COUNT(*) FROM bills WHERE user_id=?) AS bc""",
            (uid, uid),
        ).fetchone()
        if counts["pc"] > 0 or counts["bc"] > 0:
            flash("Cannot delete a client with existing projects or bills. Archive instead.", "error")
            return redirect(url_for("users.detail_user", uid=uid))
        conn.execute("DELETE FROM users WHERE user_id=?", (uid,))
        conn.commit()
    log_activity("delete", entity_type="client", entity_id=uid, description="Deleted client.")
    flash("Client deleted. Their files on disk were left in place in case you need them back.", "success")
    return redirect(url_for("users.list_users"))


@users_bp.route("/<uid>/photo")
def get_user_photo(uid):
    with get_db_connection() as conn:
        u = conn.execute("SELECT site_photo_path FROM users WHERE user_id=?", (uid,)).fetchone()
    if u and u["site_photo_path"]:
        path = from_relpath(u["site_photo_path"])
        if os.path.exists(path):
            return send_file(path)
    return "No photo uploaded", 404


@users_bp.route("/api/<uid>")
def api_get_user(uid):
    with get_db_connection() as conn:
        u = conn.execute("SELECT * FROM users WHERE user_id=?", (uid,)).fetchone()
    if u:
        return jsonify(dict(u))
    return jsonify({"error": "User not found"}), 404
