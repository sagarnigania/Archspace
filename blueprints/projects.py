import os

from flask import Blueprint, render_template, request, redirect, url_for, flash, send_file, jsonify

from db import get_db_connection, now_iso
from utils.helpers import status_badge, PROJECT_STATUS_LABELS, fmt_filesize
from utils.storage import (
    DRAWING_CATEGORIES, project_drawing_dir, unique_safe_filename, to_relpath, from_relpath,
)
from config import ALLOWED_DRAWING_EXTENSIONS
from utils.rbac import current_role, log_activity, admin_only

projects_bp = Blueprint("projects", __name__)


@projects_bp.before_request
def _projects_write_guard():
    """Editors (normal users) have full read/write access to Projects, per
    spec. Viewers are read-only, so any mutating (non-GET) request here is
    blocked for them."""
    if request.method != "GET" and current_role() == "viewer":
        flash("You have read-only access and can't make changes to projects.", "error")
        return redirect(request.referrer or url_for("projects.list_projects"))


def _allowed_drawing(filename):
    return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_DRAWING_EXTENSIONS


@projects_bp.route("/")
def list_projects():
    status_filter = request.args.get("status", "")
    q = request.args.get("q", "").strip().lower()
    with get_db_connection() as conn:
        if status_filter:
            rows = conn.execute(
                """SELECT p.*, u.first_name, u.last_name, u.mobile
                   FROM projects p JOIN users u ON p.user_id = u.user_id
                   WHERE p.status=? ORDER BY p.updated_at DESC""",
                (status_filter,),
            ).fetchall()
        else:
            rows = conn.execute(
                """SELECT p.*, u.first_name, u.last_name, u.mobile
                   FROM projects p JOIN users u ON p.user_id = u.user_id
                   ORDER BY p.updated_at DESC"""
            ).fetchall()

    projects_list = [dict(r, badge=status_badge("project", r["status"])) for r in rows]
    if q:
        projects_list = [
            p for p in projects_list
            if q in f"{p['first_name']} {p['last_name']} {p['project_id']} {p['user_id']} {p['mobile'] or ''}".lower()
        ]
    active_count = sum(1 for p in projects_list if p["status"] in ("planning", "design", "approval", "execution"))
    completed_count = sum(1 for p in projects_list if p["status"] == "completed")

    return render_template(
        "projects/list.html", active_tab="projects", projects_list=projects_list,
        status_filter=status_filter, status_options=PROJECT_STATUS_LABELS,
        active_count=active_count, completed_count=completed_count, search_q=request.args.get("q", ""),
    )


@projects_bp.route("/<pid>")
def detail_project(pid):
    with get_db_connection() as conn:
        project = conn.execute(
            """SELECT p.*, u.first_name, u.last_name, u.mobile, u.email, u.address
               FROM projects p JOIN users u ON p.user_id = u.user_id WHERE p.project_id=?""",
            (pid,),
        ).fetchone()
        if not project:
            flash("Project not found.", "error")
            return redirect(url_for("projects.list_projects"))

        milestones = conn.execute(
            "SELECT * FROM project_milestones WHERE project_id=? ORDER BY sort_order", (pid,)
        ).fetchall()
        bills = conn.execute(
            "SELECT * FROM bills WHERE project_id=? ORDER BY created_at DESC", (pid,)
        ).fetchall()
        quote = None
        if project["quote_id"]:
            quote = conn.execute(
                "SELECT * FROM quotations WHERE quote_id=?", (project["quote_id"],)
            ).fetchone()
        files = conn.execute(
            "SELECT * FROM project_files WHERE project_id=? ORDER BY category, uploaded_at DESC", (pid,)
        ).fetchall()

    bills = [dict(b, badge=status_badge("bill", b["status"]), balance=(b["total_amount"] - b["amount_paid"])) for b in bills]

    # --- Financial Summary (per enhancement #6) ---
    # Quoted Amount comes from the quotation this project was created from (== project.budget).
    # Total Billed Amount is defined to equal the Quoted Amount (progress invoices are drawn
    # against it, they don't inflate it). Each non-final invoice raised against the project is
    # shown as a numbered "Payment" line; Total Received sums what's actually been paid across
    # all of them, and Outstanding = Quoted Amount - Total Received.
    quoted_amount = project["budget"] or 0
    progress_bills = [b for b in bills if b["status"] != "cancelled" and not b["is_final"]]
    final_bill = next((b for b in bills if b["is_final"] and b["status"] != "cancelled"), None)

    payments_breakdown = []
    for i, b in enumerate(progress_bills, start=1):
        payments_breakdown.append({
            "label": f"Payment {i}", "bill_id": b["bill_id"], "bill_date": b["bill_date"],
            "amount": b["total_amount"], "paid": b["amount_paid"], "balance": b["balance"],
            "status": b["status"],
        })

    total_received = sum(b["amount_paid"] for b in bills if b["status"] != "cancelled")
    total_billed_progress = sum(b["total_amount"] for b in progress_bills)
    outstanding = round(quoted_amount - total_received, 2)
    already_invoiced = round(sum(b["total_amount"] for b in bills if b["status"] != "cancelled"), 2)
    remaining_to_invoice = round(quoted_amount - already_invoiced, 2)

    can_generate_final = (
        outstanding <= 0.005
        and already_invoiced >= (quoted_amount - 0.005)
        and final_bill is None
        and quoted_amount > 0
    )

    # Legacy names kept for the template's older references.
    total_billed = quoted_amount
    total_paid = total_received

    # Group files by category for the upload/browse sections in the template
    files_by_category = {}
    for f in files:
        files_by_category.setdefault(f["category"], []).append(dict(f, size_label=fmt_filesize(f["file_size"])))

    all_categories = list(DRAWING_CATEGORIES)
    for cat in files_by_category:
        if cat not in all_categories:
            all_categories.append(cat)

    return render_template(
        "projects/detail.html", active_tab="projects", project=dict(project),
        badge=status_badge("project", project["status"]),
        milestones=[dict(m) for m in milestones], bills=bills,
        quote=dict(quote) if quote else None,
        status_options=PROJECT_STATUS_LABELS,
        total_billed=total_billed, total_paid=total_paid, outstanding=outstanding,
        quoted_amount=quoted_amount, payments_breakdown=payments_breakdown,
        total_received=total_received, remaining_to_invoice=remaining_to_invoice,
        final_bill=dict(final_bill) if final_bill else None, can_generate_final=can_generate_final,
        drawing_categories=all_categories, files_by_category=files_by_category,
    )


@projects_bp.route("/<pid>/update", methods=["POST"])
@admin_only
def update_project(pid):
    form = request.form
    status = form.get("status")
    progress = form.get("progress_percent", "0")
    try:
        progress = max(0, min(100, int(progress)))
    except ValueError:
        progress = 0

    if status == "completed":
        progress = 100

    with get_db_connection() as conn:
        conn.execute(
            """UPDATE projects SET status=?, progress_percent=?, start_date=?, expected_end_date=?,
               actual_end_date=?, notes=?, updated_at=? WHERE project_id=?""",
            (
                status, progress, form.get("start_date") or None,
                form.get("expected_end_date") or None,
                form.get("actual_end_date") or None,
                form.get("notes", ""), now_iso(), pid,
            ),
        )
        conn.commit()
    log_activity("update", entity_type="project", entity_id=pid, description=f"Updated project status to {status}.")
    flash("Project updated.", "success")
    return redirect(url_for("projects.detail_project", pid=pid))


@projects_bp.route("/<pid>/milestones/add", methods=["POST"])
@admin_only
def add_milestone(pid):
    title = request.form.get("title", "").strip()
    due_date = request.form.get("due_date") or None
    if not title:
        flash("Milestone title is required.", "error")
        return redirect(url_for("projects.detail_project", pid=pid))
    with get_db_connection() as conn:
        max_order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) FROM project_milestones WHERE project_id=?", (pid,)
        ).fetchone()[0]
        conn.execute(
            "INSERT INTO project_milestones (project_id, title, status, due_date, sort_order) VALUES (?,?,?,?,?)",
            (pid, title, "pending", due_date, max_order + 1),
        )
        conn.commit()
    flash("Milestone added.", "success")
    return redirect(url_for("projects.detail_project", pid=pid))


@projects_bp.route("/milestones/<int:mid>/toggle", methods=["POST"])
@admin_only
def toggle_milestone(mid):
    from datetime import datetime
    with get_db_connection() as conn:
        m = conn.execute("SELECT * FROM project_milestones WHERE id=?", (mid,)).fetchone()
        if not m:
            flash("Milestone not found.", "error")
            return redirect(url_for("projects.list_projects"))
        new_status = "done" if m["status"] != "done" else "pending"
        completed_date = datetime.now().strftime("%Y-%m-%d") if new_status == "done" else None
        conn.execute(
            "UPDATE project_milestones SET status=?, completed_date=? WHERE id=?",
            (new_status, completed_date, mid),
        )
        rows = conn.execute(
            "SELECT status FROM project_milestones WHERE project_id=?", (m["project_id"],)
        ).fetchall()
        if rows:
            done = sum(1 for r in rows if r["status"] == "done")
            pct = round(done / len(rows) * 100)
            conn.execute(
                "UPDATE projects SET progress_percent=?, updated_at=? WHERE project_id=?",
                (pct, now_iso(), m["project_id"]),
            )
        conn.commit()
        pid = m["project_id"]
    return redirect(url_for("projects.detail_project", pid=pid))


@projects_bp.route("/<pid>/delete", methods=["POST"])
@admin_only
def delete_project(pid):
    with get_db_connection() as conn:
        bc = conn.execute("SELECT COUNT(*) FROM bills WHERE project_id=?", (pid,)).fetchone()[0]
        if bc > 0:
            flash("Cannot delete a project with linked bills.", "error")
            return redirect(url_for("projects.detail_project", pid=pid))
        conn.execute(
            "UPDATE quotations SET converted_to_project=0 WHERE quote_id=(SELECT quote_id FROM projects WHERE project_id=?)",
            (pid,),
        )
        conn.execute("DELETE FROM projects WHERE project_id=?", (pid,))
        conn.commit()
    log_activity("delete", entity_type="project", entity_id=pid, description="Deleted project.")
    flash("Project deleted.", "success")
    return redirect(url_for("projects.list_projects"))


# --- Drawing / project file management ---

@projects_bp.route("/<pid>/files/upload", methods=["POST"])
def upload_files(pid):
    category = request.form.get("category", "").strip()
    custom_category = request.form.get("custom_category", "").strip()
    if category == "__custom__":
        category = custom_category
    if not category:
        flash("Please choose or name a drawing category.", "error")
        return redirect(url_for("projects.detail_project", pid=pid))

    files = request.files.getlist("files[]")
    files = [f for f in files if f and f.filename]
    if not files:
        flash("Please choose at least one file to upload.", "error")
        return redirect(url_for("projects.detail_project", pid=pid))

    with get_db_connection() as conn:
        project = conn.execute(
            """SELECT p.*, u.first_name, u.last_name FROM projects p
               JOIN users u ON p.user_id = u.user_id WHERE p.project_id=?""",
            (pid,),
        ).fetchone()
        if not project:
            flash("Project not found.", "error")
            return redirect(url_for("projects.list_projects"))

        target_dir = project_drawing_dir(project["first_name"], project["last_name"], project["user_id"], pid, category)

        saved, rejected = 0, []
        for f in files:
            if not _allowed_drawing(f.filename):
                rejected.append(f.filename)
                continue
            fname = unique_safe_filename(target_dir, f.filename)
            full_path = os.path.join(target_dir, fname)
            f.save(full_path)
            size = os.path.getsize(full_path)
            conn.execute(
                """INSERT INTO project_files (project_id, category, original_filename, file_path, file_size, uploaded_at)
                   VALUES (?,?,?,?,?,?)""",
                (pid, category, f.filename, to_relpath(full_path), size, now_iso()),
            )
            saved += 1
        conn.commit()

    if saved:
        log_activity("upload", entity_type="project", entity_id=pid,
                     description=f"Uploaded {saved} file(s) to '{category}'.")
        flash(f"Uploaded {saved} file(s) to '{category}'.", "success")
    if rejected:
        flash(f"Skipped unsupported file type(s): {', '.join(rejected)}", "warning")
    return redirect(url_for("projects.detail_project", pid=pid))


@projects_bp.route("/<pid>/files/<int:fid>/download")
def download_file(pid, fid):
    with get_db_connection() as conn:
        row = conn.execute(
            "SELECT * FROM project_files WHERE id=? AND project_id=?", (fid, pid)
        ).fetchone()
    if not row:
        flash("File not found.", "error")
        return redirect(url_for("projects.detail_project", pid=pid))
    path = from_relpath(row["file_path"])
    if not os.path.exists(path):
        flash("File is missing on disk.", "error")
        return redirect(url_for("projects.detail_project", pid=pid))
    return send_file(path, as_attachment=True, download_name=row["original_filename"])


@projects_bp.route("/<pid>/files/<int:fid>/view")
def view_file(pid, fid):
    with get_db_connection() as conn:
        row = conn.execute(
            "SELECT * FROM project_files WHERE id=? AND project_id=?", (fid, pid)
        ).fetchone()
    if not row:
        flash("File not found.", "error")
        return redirect(url_for("projects.detail_project", pid=pid))
    path = from_relpath(row["file_path"])
    if not os.path.exists(path):
        flash("File is missing on disk.", "error")
        return redirect(url_for("projects.detail_project", pid=pid))
    return send_file(path, as_attachment=False)


@projects_bp.route("/<pid>/files/<int:fid>/email/preview")
def email_project_file_preview(pid, fid):
    from utils.email_utils import project_file_email_defaults, cc_address

    with get_db_connection() as conn:
        project = conn.execute(
            """SELECT p.*, u.first_name, u.last_name, u.email FROM projects p
               JOIN users u ON p.user_id = u.user_id WHERE p.project_id=?""",
            (pid,),
        ).fetchone()
        file_row = conn.execute(
            "SELECT * FROM project_files WHERE id=? AND project_id=?", (fid, pid)
        ).fetchone()
        if not project or not file_row:
            return jsonify({"error": "File not found."}), 404
        config = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM system_config").fetchall()}

    client_name = f"{project['first_name']} {project['last_name']}"
    d = project_file_email_defaults(config, dict(project), dict(file_row), client_name)
    return jsonify({
        "to": project["email"] or "",
        "cc": cc_address(config),
        "subject": d["subject"],
        "message": d["message"],
        "attachment_note": f"'{file_row['original_filename']}' will be attached automatically.",
    })


@projects_bp.route("/<pid>/files/<int:fid>/email", methods=["POST"])
def email_project_file(pid, fid):
    from utils.email_utils import project_file_email, send_entity_email, EmailNotConfigured, EmailSendError

    recipient = request.form.get("email", "").strip()
    custom_cc = request.form.get("cc")
    custom_subject = request.form.get("subject", "").strip() or None
    custom_message = request.form.get("message", "").strip() or None
    with get_db_connection() as conn:
        project = conn.execute(
            """SELECT p.*, u.first_name, u.last_name, u.email FROM projects p
               JOIN users u ON p.user_id = u.user_id WHERE p.project_id=?""",
            (pid,),
        ).fetchone()
        file_row = conn.execute(
            "SELECT * FROM project_files WHERE id=? AND project_id=?", (fid, pid)
        ).fetchone()
        if not project or not file_row:
            flash("File not found.", "error")
            return redirect(url_for("projects.list_projects"))
        config = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM system_config").fetchall()}

    file_path = from_relpath(file_row["file_path"])
    client_name = f"{project['first_name']} {project['last_name']}"
    subject, body = project_file_email(config, dict(project), dict(file_row), client_name, subject=custom_subject, message=custom_message)
    try:
        cc = send_entity_email(config, recipient, subject, body, file_path, file_row["original_filename"], cc_email=custom_cc)
    except (EmailNotConfigured, EmailSendError) as e:
        flash(str(e), "error")
        return redirect(request.referrer or url_for("projects.detail_project", pid=pid))
    except Exception as e:
        flash(f"Something went wrong while sending: {e}", "error")
        return redirect(request.referrer or url_for("projects.detail_project", pid=pid))

    log_activity("email", entity_type="project_file", entity_id=str(fid),
                 description=f"Emailed '{file_row['original_filename']}' to {recipient}" + (f" (cc {cc})" if cc else "") + ".")
    flash(f"'{file_row['original_filename']}' emailed to {recipient}" + (f" (cc'd {cc})" if cc else "") + ".", "success")
    return redirect(request.referrer or url_for("projects.detail_project", pid=pid))


@projects_bp.route("/<pid>/files/<int:fid>/whatsapp/preview")
def whatsapp_project_file_preview(pid, fid):
    from utils.whatsapp_utils import project_file_caption_default

    with get_db_connection() as conn:
        project = conn.execute(
            """SELECT p.*, u.first_name, u.last_name, u.mobile FROM projects p
               JOIN users u ON p.user_id = u.user_id WHERE p.project_id=?""",
            (pid,),
        ).fetchone()
        file_row = conn.execute(
            "SELECT * FROM project_files WHERE id=? AND project_id=?", (fid, pid)
        ).fetchone()
        if not project or not file_row:
            return jsonify({"error": "File not found."}), 404
        config = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM system_config").fetchall()}

    client_name = f"{project['first_name']} {project['last_name']}"
    return jsonify({
        "to": project["mobile"] or "",
        "message": project_file_caption_default(config, dict(project), dict(file_row), client_name),
        "attachment_note": f"'{file_row['original_filename']}' will be sent as a WhatsApp document/image, if that file type is supported.",
    })


@projects_bp.route("/<pid>/files/<int:fid>/whatsapp", methods=["POST"])
def whatsapp_project_file(pid, fid):
    from utils.whatsapp_utils import project_file_caption, send_whatsapp_file, WhatsAppNotConfigured, WhatsAppSendError

    to_number = request.form.get("number", "").strip()
    custom_message = request.form.get("message", "").strip() or None
    with get_db_connection() as conn:
        project = conn.execute(
            """SELECT p.*, u.first_name, u.last_name, u.mobile FROM projects p
               JOIN users u ON p.user_id = u.user_id WHERE p.project_id=?""",
            (pid,),
        ).fetchone()
        file_row = conn.execute(
            "SELECT * FROM project_files WHERE id=? AND project_id=?", (fid, pid)
        ).fetchone()
        if not project or not file_row:
            flash("File not found.", "error")
            return redirect(url_for("projects.list_projects"))
        config = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM system_config").fetchall()}

    file_path = from_relpath(file_row["file_path"])
    client_name = f"{project['first_name']} {project['last_name']}"
    caption = project_file_caption(config, dict(project), dict(file_row), client_name, caption=custom_message)
    try:
        send_whatsapp_file(config, to_number, file_path, file_row["original_filename"], caption)
    except (WhatsAppNotConfigured, WhatsAppSendError) as e:
        flash(str(e), "error")
        return redirect(request.referrer or url_for("projects.detail_project", pid=pid))
    except Exception as e:
        flash(f"Something went wrong while sending: {e}", "error")
        return redirect(request.referrer or url_for("projects.detail_project", pid=pid))

    log_activity("whatsapp", entity_type="project_file", entity_id=str(fid),
                 description=f"Sent '{file_row['original_filename']}' via WhatsApp to {to_number}.")
    flash(f"'{file_row['original_filename']}' sent via WhatsApp to {to_number}.", "success")
    return redirect(request.referrer or url_for("projects.detail_project", pid=pid))


@projects_bp.route("/<pid>/files/<int:fid>/delete", methods=["POST"])
@admin_only
def delete_file(pid, fid):
    with get_db_connection() as conn:
        row = conn.execute(
            "SELECT * FROM project_files WHERE id=? AND project_id=?", (fid, pid)
        ).fetchone()
        if row:
            path = from_relpath(row["file_path"])
            if os.path.exists(path):
                os.remove(path)
            conn.execute("DELETE FROM project_files WHERE id=?", (fid,))
            conn.commit()
            log_activity("delete", entity_type="project_file", entity_id=str(fid),
                         description=f"Deleted file '{row['original_filename']}' from project {pid}.")
    flash("File deleted.", "success")
    return redirect(url_for("projects.detail_project", pid=pid))


# --- Final GST bill workflow (enhancement #9) ---
# Available once the project's quoted amount has been fully invoiced AND fully
# received (outstanding == 0). Review first, then generate the consolidated
# final tax invoice.

def _project_financials(conn, pid):
    project = conn.execute("SELECT * FROM projects WHERE project_id=?", (pid,)).fetchone()
    bills = conn.execute("SELECT * FROM bills WHERE project_id=?", (pid,)).fetchall()
    quoted_amount = project["budget"] or 0
    total_received = sum(b["amount_paid"] for b in bills if b["status"] != "cancelled")
    already_invoiced = sum(b["total_amount"] for b in bills if b["status"] != "cancelled")
    final_bill = next((b for b in bills if b["is_final"] and b["status"] != "cancelled"), None)
    outstanding = round(quoted_amount - total_received, 2)
    can_generate_final = (
        outstanding <= 0.005 and already_invoiced >= (quoted_amount - 0.005)
        and final_bill is None and quoted_amount > 0
    )
    return project, quoted_amount, total_received, final_bill, can_generate_final


@projects_bp.route("/<pid>/final-bill/review")
def review_final_bill(pid):
    with get_db_connection() as conn:
        project, quoted_amount, total_received, final_bill, can_generate_final = _project_financials(conn, pid)
        if not project:
            flash("Project not found.", "error")
            return redirect(url_for("projects.list_projects"))
        if final_bill:
            flash("A final GST bill has already been generated for this project.", "error")
            return redirect(url_for("bills.detail_bill", bid=final_bill["bill_id"]))
        if not can_generate_final:
            flash("The final GST bill can only be generated once the full quoted amount has been invoiced and received.", "error")
            return redirect(url_for("projects.detail_project", pid=pid))

        quote = None
        if project["quote_id"]:
            quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (project["quote_id"],)).fetchone()
        progress_bills = conn.execute(
            "SELECT * FROM bills WHERE project_id=? AND status != 'cancelled' AND is_final=0 ORDER BY created_at",
            (pid,),
        ).fetchall()

    return render_template(
        "projects/final_bill_review.html", active_tab="projects", project=dict(project),
        quote=dict(quote) if quote else None, quoted_amount=quoted_amount,
        total_received=total_received, progress_bills=[dict(b) for b in progress_bills],
    )


@projects_bp.route("/<pid>/final-bill/generate", methods=["POST"])
def generate_final_bill(pid):
    from db import next_invoice_id, insert_with_unique_id
    from utils.pdf_bill import generate_bill_pdf
    from utils.storage import bills_dir

    with get_db_connection() as conn:
        project, quoted_amount, total_received, final_bill, can_generate_final = _project_financials(conn, pid)
        if not project:
            flash("Project not found.", "error")
            return redirect(url_for("projects.list_projects"))
        if final_bill or not can_generate_final:
            flash("This project isn't eligible for a final GST bill right now.", "error")
            return redirect(url_for("projects.detail_project", pid=pid))

        quote = None
        gst_rate, subtotal, gst_amount = 0.0, quoted_amount, 0.0
        if project["quote_id"]:
            quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (project["quote_id"],)).fetchone()
        if quote:
            gst_rate = quote["gst_rate"] or 0
            subtotal = quote["subtotal"] or quoted_amount
            gst_amount = quote["gst_amount"] or 0

        user = conn.execute("SELECT * FROM users WHERE user_id=?", (project["user_id"],)).fetchone()

        now = now_iso()
        today = now[:10]

        def _insert_final_bill(bid_candidate):
            conn.execute(
                """INSERT INTO bills (bill_id, project_id, user_id, quote_id, bill_date, due_date,
                   description, subtotal, gst_rate, gst_amount, total_amount, amount_paid, status,
                   is_final, pdf_path, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    bid_candidate, pid, project["user_id"], project["quote_id"], today, None,
                    f"Final GST Tax Invoice - Project {pid} (full & final settlement)",
                    subtotal, gst_rate, gst_amount, quoted_amount, quoted_amount, "paid",
                    1, None, now, now,
                ),
            )

        bill_id = insert_with_unique_id(conn, next_invoice_id, _insert_final_bill)
        conn.execute(
            "INSERT INTO bill_items (bill_id, description, amount, sort_order) VALUES (?,?,?,?)",
            (bill_id, f"Full & final settlement for project {pid} — balance as per quotation {project['quote_id'] or ''}".strip(" —"), subtotal, 0),
        )
        conn.commit()

        config = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM system_config").fetchall()}
        bill_row = conn.execute("SELECT * FROM bills WHERE bill_id=?", (bill_id,)).fetchone()
        items = [[r["description"], f"{r['amount']:,.2f}"] for r in conn.execute(
            "SELECT description, amount FROM bill_items WHERE bill_id=? ORDER BY sort_order", (bill_id,)
        ).fetchall()]
        quote_pricing_items = None
        if project["quote_id"]:
            quote_pricing_items = [[r["description"], f"{r['amount']:,.2f}"] for r in conn.execute(
                "SELECT description, amount FROM quotation_items WHERE quote_id=? ORDER BY sort_order",
                (project["quote_id"],),
            ).fetchall()]
        consolidated_payments = conn.execute(
            """SELECT p.* FROM payments p JOIN bills b2 ON p.bill_id = b2.bill_id
               WHERE b2.project_id = ? AND b2.status != 'cancelled'
               ORDER BY p.payment_date ASC, p.payment_id ASC""",
            (pid,),
        ).fetchall()

        bdir = bills_dir(user["first_name"], user["last_name"], project["user_id"])
        pdf_path = os.path.join(bdir, f"{bill_id}.pdf")
        generate_bill_pdf(
            pdf_path, config, dict(bill_row), dict(user), items, [dict(p) for p in consolidated_payments],
            is_final=True, quote=dict(quote) if quote else None, quote_pricing_items=quote_pricing_items,
        )
        conn.execute("UPDATE bills SET pdf_path=? WHERE bill_id=?", (to_relpath(pdf_path), bill_id))
        conn.commit()

    log_activity("create", entity_type="bill", entity_id=bill_id,
                 description=f"Generated final GST tax invoice for project {pid}.")
    flash(f"Final GST tax invoice {bill_id} generated.", "success")
    return redirect(url_for("bills.detail_bill", bid=bill_id))

