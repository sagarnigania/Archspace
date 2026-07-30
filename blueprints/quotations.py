import os

from flask import Blueprint, render_template, request, redirect, url_for, flash, send_file, jsonify

from db import get_db_connection, next_project_id, next_quote_id, now_iso, insert_with_unique_id
from utils.helpers import to_float, status_badge, today_str, add_days
from utils.pdf_quotation import generate_quotation_pdf
from utils.storage import quotations_dir, unique_safe_filename, to_relpath, from_relpath
from utils.rbac import current_role, current_username, block_viewer, admin_only, log_activity

quotations_bp = Blueprint("quotations", __name__)


def _load_config(conn):
    rows = conn.execute("SELECT key, value FROM system_config").fetchall()
    return {r["key"]: r["value"] for r in rows}


def _compute_totals(item_amounts_raw, discount_type, discount_value, gst_rate, gst_inclusive):
    """Shared calculation used by both the create route and the live JS preview's
    server-side twin, so PDF/DB numbers always match what the form showed.

    Discount is applied to the raw line-item sum first. Then, depending on the
    GST-inclusive checkbox:
      - unchecked (default): subtotal = discounted sum; gst = subtotal * rate%; total = subtotal + gst
      - checked: the discounted sum IS the final (GST-inclusive) total; the
        subtotal and gst are backed out of it: subtotal = total / (1 + rate/100)
    """
    raw_sum = round(sum(item_amounts_raw), 2)

    if discount_type == "percent":
        discount_amount = round(raw_sum * (discount_value / 100.0), 2)
    elif discount_type == "amount":
        discount_amount = round(min(discount_value, raw_sum), 2)
    else:
        discount_amount = 0.0

    discounted_sum = round(raw_sum - discount_amount, 2)

    if gst_inclusive and gst_rate > 0:
        total_amount = discounted_sum
        subtotal = round(total_amount / (1 + gst_rate / 100.0), 2)
        gst_amount = round(total_amount - subtotal, 2)
    else:
        subtotal = discounted_sum
        gst_amount = round(subtotal * gst_rate / 100.0, 2)
        total_amount = round(subtotal + gst_amount, 2)

    return {
        "raw_sum": raw_sum, "discount_amount": discount_amount, "subtotal": subtotal,
        "gst_amount": gst_amount, "total_amount": total_amount,
    }


@quotations_bp.route("/")
def list_quotations():
    status_filter = request.args.get("status", "")
    q = request.args.get("q", "").strip().lower()
    with get_db_connection() as conn:
        if status_filter:
            rows = conn.execute(
                "SELECT * FROM quotations WHERE status=? ORDER BY created_at DESC", (status_filter,)
            ).fetchall()
        else:
            rows = conn.execute("SELECT * FROM quotations ORDER BY created_at DESC").fetchall()
    quotes_list = [dict(r, badge=status_badge("quote", r["status"])) for r in rows]
    if q:
        quotes_list = [
            r for r in quotes_list
            if q in f"{r['client_name']} {r['quote_id']} {r.get('user_id') or ''}".lower()
        ]
    return render_template(
        "quotations/list.html", active_tab="quotations", quotes_list=quotes_list,
        status_filter=status_filter, search_q=request.args.get("q", ""),
    )


@quotations_bp.route("/new", methods=["GET"])
@block_viewer
def new_quotation():
    with get_db_connection() as conn:
        config = _load_config(conn)
        recent_users = conn.execute(
            "SELECT user_id, first_name, last_name, mobile, project_type FROM users ORDER BY created_at DESC LIMIT 20"
        ).fetchall()
        spec_rows = conn.execute("SELECT label, value FROM default_specs ORDER BY sort_order").fetchall()
        price_rows = conn.execute("SELECT description, amount FROM default_pricing ORDER BY sort_order").fetchall()

    specs_list = [[r["label"], r["value"]] for r in spec_rows]
    pricing_list = [[r["description"], r["amount"]] for r in price_rows]
    recent_users_json = [
        {
            "user_id": u["user_id"], "label": f"{u['first_name']} {u['last_name']}",
            "sublabel": f"{u['user_id']} · {u['mobile'] or ''}" + (f" · {u['project_type']}" if u["project_type"] else ""),
        }
        for u in recent_users
    ]

    prefill = {
        "client_name": "", "client_address": "", "client_phone": "",
        "client_email": "", "client_site": "",
    }

    today = today_str()
    valid_days = int(config.get("validity_days", "7") or 7)

    return render_template(
        "quotations/form.html", active_tab="quotations", config=config,
        recent_users_json=recent_users_json, specs_list=specs_list, pricing_list=pricing_list,
        prefill=prefill, today_date=today, valid_date=add_days(today, valid_days),
        edit_mode=False, form_action=url_for("quotations.create_quotation"),
    )


@quotations_bp.route("/create", methods=["POST"])
@block_viewer
def create_quotation():
    form = request.form
    crm_user_id = form.get("crm_user_id") or None

    client_name = form.get("client_name", "").strip()
    if not client_name:
        flash("Client name is required.", "error")
        return redirect(url_for("quotations.new_quotation"))

    spec_labels = form.getlist("spec_label[]")
    spec_values = form.getlist("spec_value[]")
    item_descs = form.getlist("item_desc[]")
    item_amounts = form.getlist("item_amount[]")

    specs_list = [[l.strip(), v.strip()] for l, v in zip(spec_labels, spec_values) if l.strip()]
    raw_items = []
    for d, a in zip(item_descs, item_amounts):
        if not d.strip():
            continue
        raw_items.append((d.strip(), to_float(a)))

    gst_rate = to_float(form.get("gst_rate"), 0.0)
    gst_inclusive = 1 if form.get("gst_inclusive") in ("on", "1", "true") else 0
    discount_type = form.get("discount_type", "none")
    if discount_type not in ("none", "percent", "amount"):
        discount_type = "none"
    discount_value = to_float(form.get("discount_value"), 0.0) if discount_type != "none" else 0.0

    totals = _compute_totals([amt for _, amt in raw_items], discount_type, discount_value, gst_rate, bool(gst_inclusive))
    pricing_list = [[d, f"{amt:,.2f}"] for d, amt in raw_items]

    with get_db_connection() as conn:
        client_first, client_last = "", ""
        if crm_user_id:
            u = conn.execute("SELECT first_name, last_name FROM users WHERE user_id=?", (crm_user_id,)).fetchone()
            if u:
                client_first, client_last = u["first_name"], u["last_name"]

        now = now_iso()

        def _insert_quote(qid):
            conn.execute(
                """INSERT INTO quotations (quote_id, user_id, client_name, client_address, client_phone,
                   client_email, client_site, quote_date, valid_until, version, subtotal,
                   discount_type, discount_value, discount_amount, gst_inclusive, gst_rate,
                   gst_amount, total_amount, status, pdf_path, converted_to_project, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    qid, crm_user_id, client_name,
                    form.get("client_address", ""), form.get("client_phone", ""),
                    form.get("client_email", ""), form.get("client_site", ""),
                    form.get("quote_date") or today_str(), form.get("valid_until"),
                    "1", totals["subtotal"],
                    discount_type, discount_value, totals["discount_amount"], gst_inclusive, gst_rate,
                    totals["gst_amount"], totals["total_amount"],
                    "draft", None, 0, now, now,
                ),
            )

        quote_id = insert_with_unique_id(conn, next_quote_id, _insert_quote)
        for i, (label, value) in enumerate(specs_list):
            conn.execute(
                "INSERT INTO quotation_specs (quote_id, label, value, sort_order) VALUES (?,?,?,?)",
                (quote_id, label, value, i),
            )
        for i, (desc, amt_str) in enumerate(pricing_list):
            conn.execute(
                "INSERT INTO quotation_items (quote_id, description, amount, sort_order) VALUES (?,?,?,?)",
                (quote_id, desc, to_float(amt_str), i),
            )
        conn.commit()

        config = _load_config(conn)
        quote_row = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (quote_id,)).fetchone()

        qdir = quotations_dir(client_first, client_last, crm_user_id)
        pdf_filename = f"{quote_id}.pdf"
        pdf_path = os.path.join(qdir, pdf_filename)
        generate_quotation_pdf(pdf_path, config, dict(quote_row), specs_list, pricing_list)

        conn.execute("UPDATE quotations SET pdf_path=? WHERE quote_id=?", (to_relpath(pdf_path), quote_id))
        conn.commit()

    log_activity("create", entity_type="quotation", entity_id=quote_id,
                 description=f"Created quotation for {client_name}.")
    flash(f"Quotation {quote_id} generated successfully.", "success")
    return redirect(url_for("quotations.detail_quotation", qid=quote_id))


def _assert_editable(quote):
    """A quotation can only be edited while it's still a Draft - once it's
    been sent, accepted/rejected, or converted into a project, the details
    are locked. Returns an error message string, or None if it's fine."""
    if not quote:
        return "Quotation not found."
    if quote["converted_to_project"]:
        return "This quotation has already been converted into a project and can no longer be edited."
    if quote["status"] != "draft":
        return f"This quotation is no longer a draft (status: {quote['status']}) and can no longer be edited."
    return None


@quotations_bp.route("/<qid>/edit", methods=["GET"])
@block_viewer
def edit_quotation(qid):
    with get_db_connection() as conn:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        error = _assert_editable(quote)
        if error:
            flash(error, "error")
            return redirect(url_for("quotations.detail_quotation", qid=qid))

        config = _load_config(conn)
        recent_users = conn.execute(
            "SELECT user_id, first_name, last_name, mobile, project_type FROM users ORDER BY created_at DESC LIMIT 20"
        ).fetchall()
        spec_rows = conn.execute(
            "SELECT label, value FROM quotation_specs WHERE quote_id=? ORDER BY sort_order", (qid,)
        ).fetchall()
        item_rows = conn.execute(
            "SELECT description, amount FROM quotation_items WHERE quote_id=? ORDER BY sort_order", (qid,)
        ).fetchall()

        client_label = None
        if quote["user_id"]:
            u = conn.execute("SELECT first_name, last_name, user_id FROM users WHERE user_id=?", (quote["user_id"],)).fetchone()
            if u:
                client_label = f"{u['first_name']} {u['last_name']} ({u['user_id']})"

    specs_list = [[r["label"], r["value"]] for r in spec_rows]
    pricing_list = [[r["description"], r["amount"]] for r in item_rows]
    recent_users_json = [
        {
            "user_id": u["user_id"], "label": f"{u['first_name']} {u['last_name']}",
            "sublabel": f"{u['user_id']} · {u['mobile'] or ''}" + (f" · {u['project_type']}" if u["project_type"] else ""),
        }
        for u in recent_users
    ]

    prefill = {
        "quote_id": quote["quote_id"],
        "client_name": quote["client_name"], "client_address": quote["client_address"],
        "client_phone": quote["client_phone"], "client_email": quote["client_email"],
        "client_site": quote["client_site"], "crm_user_id": quote["user_id"] or "",
        "client_search_label": client_label,
        "quote_date": quote["quote_date"], "valid_until": quote["valid_until"],
        "gst_rate": quote["gst_rate"], "gst_inclusive": bool(quote["gst_inclusive"]),
        "discount_type": quote["discount_type"], "discount_value": quote["discount_value"],
    }

    return render_template(
        "quotations/form.html", active_tab="quotations", config=config,
        recent_users_json=recent_users_json, specs_list=specs_list, pricing_list=pricing_list,
        prefill=prefill, today_date=quote["quote_date"], valid_date=quote["valid_until"],
        edit_mode=True, form_action=url_for("quotations.update_quotation", qid=qid),
    )


@quotations_bp.route("/<qid>/edit", methods=["POST"])
@block_viewer
def update_quotation(qid):
    with get_db_connection() as conn:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        error = _assert_editable(quote)
        if error:
            flash(error, "error")
            return redirect(url_for("quotations.detail_quotation", qid=qid))

        form = request.form
        crm_user_id = form.get("crm_user_id") or None

        client_name = form.get("client_name", "").strip()
        if not client_name:
            flash("Client name is required.", "error")
            return redirect(url_for("quotations.edit_quotation", qid=qid))

        spec_labels = form.getlist("spec_label[]")
        spec_values = form.getlist("spec_value[]")
        item_descs = form.getlist("item_desc[]")
        item_amounts = form.getlist("item_amount[]")

        specs_list = [[l.strip(), v.strip()] for l, v in zip(spec_labels, spec_values) if l.strip()]
        raw_items = []
        for d, a in zip(item_descs, item_amounts):
            if not d.strip():
                continue
            raw_items.append((d.strip(), to_float(a)))

        gst_rate = to_float(form.get("gst_rate"), 0.0)
        gst_inclusive = 1 if form.get("gst_inclusive") in ("on", "1", "true") else 0
        discount_type = form.get("discount_type", "none")
        if discount_type not in ("none", "percent", "amount"):
            discount_type = "none"
        discount_value = to_float(form.get("discount_value"), 0.0) if discount_type != "none" else 0.0

        totals = _compute_totals([amt for _, amt in raw_items], discount_type, discount_value, gst_rate, bool(gst_inclusive))
        pricing_list = [[d, f"{amt:,.2f}"] for d, amt in raw_items]

        client_first, client_last = "", ""
        if crm_user_id:
            u = conn.execute("SELECT first_name, last_name FROM users WHERE user_id=?", (crm_user_id,)).fetchone()
            if u:
                client_first, client_last = u["first_name"], u["last_name"]

        now = now_iso()
        conn.execute(
            """UPDATE quotations SET user_id=?, client_name=?, client_address=?, client_phone=?,
               client_email=?, client_site=?, quote_date=?, valid_until=?, subtotal=?,
               discount_type=?, discount_value=?, discount_amount=?, gst_inclusive=?, gst_rate=?,
               gst_amount=?, total_amount=?, updated_at=? WHERE quote_id=?""",
            (
                crm_user_id, client_name, form.get("client_address", ""), form.get("client_phone", ""),
                form.get("client_email", ""), form.get("client_site", ""),
                form.get("quote_date") or today_str(), form.get("valid_until"), totals["subtotal"],
                discount_type, discount_value, totals["discount_amount"], gst_inclusive, gst_rate,
                totals["gst_amount"], totals["total_amount"], now, qid,
            ),
        )
        conn.execute("DELETE FROM quotation_specs WHERE quote_id=?", (qid,))
        conn.execute("DELETE FROM quotation_items WHERE quote_id=?", (qid,))
        for i, (label, value) in enumerate(specs_list):
            conn.execute(
                "INSERT INTO quotation_specs (quote_id, label, value, sort_order) VALUES (?,?,?,?)",
                (qid, label, value, i),
            )
        for i, (desc, amt_str) in enumerate(pricing_list):
            conn.execute(
                "INSERT INTO quotation_items (quote_id, description, amount, sort_order) VALUES (?,?,?,?)",
                (qid, desc, to_float(amt_str), i),
            )
        conn.commit()

        config = _load_config(conn)
        quote_row = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()

        # Regenerate the PDF in place, replacing the old one - the quotation
        # may have moved client folders if the linked client changed.
        old_pdf = from_relpath(quote["pdf_path"]) if quote["pdf_path"] else None
        qdir = quotations_dir(client_first, client_last, crm_user_id)
        pdf_filename = f"{qid}.pdf"
        pdf_path = os.path.join(qdir, pdf_filename)
        generate_quotation_pdf(pdf_path, config, dict(quote_row), specs_list, pricing_list)
        if old_pdf and os.path.exists(old_pdf) and os.path.abspath(old_pdf) != os.path.abspath(pdf_path):
            try:
                os.remove(old_pdf)
            except OSError:
                pass

        conn.execute("UPDATE quotations SET pdf_path=? WHERE quote_id=?", (to_relpath(pdf_path), qid))
        conn.commit()

    log_activity("update", entity_type="quotation", entity_id=qid, description=f"Edited quotation for {client_name}.")
    flash(f"Quotation {qid} updated.", "success")
    return redirect(url_for("quotations.detail_quotation", qid=qid))


@quotations_bp.route("/<qid>")
def detail_quotation(qid):
    with get_db_connection() as conn:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        if not quote:
            flash("Quotation not found.", "error")
            return redirect(url_for("quotations.list_quotations"))
        specs = conn.execute(
            "SELECT label, value FROM quotation_specs WHERE quote_id=? ORDER BY sort_order", (qid,)
        ).fetchall()
        items = conn.execute(
            "SELECT description, amount FROM quotation_items WHERE quote_id=? ORDER BY sort_order", (qid,)
        ).fetchall()
        project = conn.execute("SELECT * FROM projects WHERE quote_id=?", (qid,)).fetchone()

    return render_template(
        "quotations/detail.html", active_tab="quotations", quote=dict(quote),
        badge=status_badge("quote", quote["status"]), specs=[dict(s) for s in specs],
        items=[dict(i) for i in items], project=dict(project) if project else None,
    )


@quotations_bp.route("/<qid>/download")
def download_quotation(qid):
    with get_db_connection() as conn:
        q = conn.execute("SELECT pdf_path FROM quotations WHERE quote_id=?", (qid,)).fetchone()
    if not q or not q["pdf_path"]:
        flash("Quotation PDF not found.", "error")
        return redirect(url_for("quotations.list_quotations"))
    path = from_relpath(q["pdf_path"])
    if not os.path.exists(path):
        flash("Quotation PDF file is missing on disk.", "error")
        return redirect(url_for("quotations.list_quotations"))
    return send_file(path, as_attachment=True, download_name=f"{qid}.pdf")


@quotations_bp.route("/<qid>/email/preview")
@block_viewer
def email_quotation_preview(qid):
    from utils.email_utils import quotation_email_defaults, cc_address

    with get_db_connection() as conn:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        if not quote:
            return jsonify({"error": "Quotation not found."}), 404
        config = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM system_config").fetchall()}

    d = quotation_email_defaults(config, dict(quote), quote["client_name"])
    return jsonify({
        "to": quote["client_email"] or "",
        "cc": cc_address(config),
        "subject": d["subject"],
        "message": d["message"],
        "attachment_note": f"The quotation PDF ({qid}.pdf) will be attached automatically." if quote["pdf_path"]
                            else "⚠️ No PDF has been generated for this quotation yet - generate it first.",
    })


@quotations_bp.route("/<qid>/email", methods=["POST"])
@block_viewer
def email_quotation(qid):
    from utils.email_utils import quotation_email, send_entity_email, EmailNotConfigured, EmailSendError

    recipient = request.form.get("email", "").strip()
    custom_cc = request.form.get("cc")
    custom_subject = request.form.get("subject", "").strip() or None
    custom_message = request.form.get("message", "").strip() or None

    with get_db_connection() as conn:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        if not quote:
            flash("Quotation not found.", "error")
            return redirect(url_for("quotations.list_quotations"))
        config = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM system_config").fetchall()}

    if not quote["pdf_path"]:
        flash("No PDF has been generated for this quotation yet.", "error")
        return redirect(request.referrer or url_for("quotations.detail_quotation", qid=qid))

    pdf_path = from_relpath(quote["pdf_path"])
    subject, body = quotation_email(config, dict(quote), quote["client_name"], subject=custom_subject, message=custom_message)
    try:
        cc = send_entity_email(config, recipient, subject, body, pdf_path, f"{qid}.pdf", cc_email=custom_cc)
    except (EmailNotConfigured, EmailSendError) as e:
        flash(str(e), "error")
        return redirect(request.referrer or url_for("quotations.detail_quotation", qid=qid))
    except Exception as e:
        flash(f"Something went wrong while sending: {e}", "error")
        return redirect(request.referrer or url_for("quotations.detail_quotation", qid=qid))

    log_activity("email", entity_type="quotation", entity_id=qid,
                 description=f"Emailed quotation to {recipient}" + (f" (cc {cc})" if cc else "") + ".")
    flash(f"Quotation emailed to {recipient}" + (f" (cc'd {cc})" if cc else "") + ".", "success")
    return redirect(request.referrer or url_for("quotations.detail_quotation", qid=qid))


@quotations_bp.route("/<qid>/whatsapp/preview")
@block_viewer
def whatsapp_quotation_preview(qid):
    from utils.whatsapp_utils import quotation_caption_default

    with get_db_connection() as conn:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        if not quote:
            return jsonify({"error": "Quotation not found."}), 404
        config = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM system_config").fetchall()}

    return jsonify({
        "to": quote["client_phone"] or "",
        "message": quotation_caption_default(config, dict(quote), quote["client_name"]),
        "attachment_note": f"The quotation PDF ({qid}.pdf) will be sent as a WhatsApp document." if quote["pdf_path"]
                            else "⚠️ No PDF has been generated for this quotation yet - generate it first.",
    })


@quotations_bp.route("/<qid>/whatsapp", methods=["POST"])
@block_viewer
def whatsapp_quotation(qid):
    from utils.whatsapp_utils import quotation_caption, send_whatsapp_document, WhatsAppNotConfigured, WhatsAppSendError

    to_number = request.form.get("number", "").strip()
    custom_message = request.form.get("message", "").strip() or None
    with get_db_connection() as conn:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        if not quote:
            flash("Quotation not found.", "error")
            return redirect(url_for("quotations.list_quotations"))
        config = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM system_config").fetchall()}

    if not quote["pdf_path"]:
        flash("No PDF has been generated for this quotation yet.", "error")
        return redirect(request.referrer or url_for("quotations.detail_quotation", qid=qid))

    pdf_path = from_relpath(quote["pdf_path"])
    caption = quotation_caption(config, dict(quote), quote["client_name"], caption=custom_message)
    try:
        send_whatsapp_document(config, to_number, pdf_path, f"{qid}.pdf", caption)
    except (WhatsAppNotConfigured, WhatsAppSendError) as e:
        flash(str(e), "error")
        return redirect(request.referrer or url_for("quotations.detail_quotation", qid=qid))
    except Exception as e:
        flash(f"Something went wrong while sending: {e}", "error")
        return redirect(request.referrer or url_for("quotations.detail_quotation", qid=qid))

    log_activity("whatsapp", entity_type="quotation", entity_id=qid,
                 description=f"Sent quotation via WhatsApp to {to_number}.")
    flash(f"Quotation sent via WhatsApp to {to_number}.", "success")
    return redirect(request.referrer or url_for("quotations.detail_quotation", qid=qid))


@quotations_bp.route("/<qid>/status", methods=["POST"])
@block_viewer
def update_status(qid):
    new_status = request.form.get("status")
    valid_statuses = {"draft", "sent", "accepted", "rejected", "expired"}
    if new_status not in valid_statuses:
        flash("Invalid status.", "error")
        return redirect(url_for("quotations.list_quotations"))

    role = current_role()

    # Normal users (editor role) can't mark a quotation "sent" themselves -
    # that goes to the admin as an approval request instead. Every other
    # status transition (accept / reject / expire) is admin-only, since
    # those are the outcomes of the client's own decision, not something a
    # normal user should be able to record unilaterally.
    if role != "admin":
        if new_status != "sent":
            flash("Only an administrator can set that status.", "error")
            return redirect(request.referrer or url_for("quotations.list_quotations"))

        with get_db_connection() as conn:
            quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
            if not quote:
                flash("Quotation not found.", "error")
                return redirect(url_for("quotations.list_quotations"))
            if quote["status"] != "draft":
                flash("Only draft quotations can be submitted for sending.", "error")
                return redirect(request.referrer or url_for("quotations.list_quotations"))
            conn.execute(
                """UPDATE quotations SET approval_status='pending', sent_requested_by=?,
                   sent_reviewed_by=NULL, sent_reviewed_at=NULL, sent_review_note=NULL,
                   updated_at=? WHERE quote_id=?""",
                (current_username(), now_iso(), qid),
            )
            conn.commit()

        log_activity("request_approval", entity_type="quotation", entity_id=qid,
                     description="Requested admin approval to mark quotation as sent.")
        flash(f"Quotation {qid} submitted to the admin for approval before it's marked sent.", "success")
        return redirect(request.referrer or url_for("quotations.list_quotations"))

    # Admin: applies the status change directly.
    with get_db_connection() as conn:
        conn.execute(
            "UPDATE quotations SET status=?, updated_at=? WHERE quote_id=?",
            (new_status, now_iso(), qid),
        )
        if new_status == "sent":
            conn.execute(
                """UPDATE quotations SET approval_status='none', sent_reviewed_by=?,
                   sent_reviewed_at=? WHERE quote_id=?""",
                (current_username(), now_iso(), qid),
            )
        conn.commit()
    log_activity("status_change", entity_type="quotation", entity_id=qid,
                 description=f"Marked quotation as {new_status}.")
    flash(f"Quotation {qid} marked as {new_status}.", "success")
    return redirect(request.referrer or url_for("quotations.list_quotations"))


@quotations_bp.route("/<qid>/approve-send", methods=["POST"])
@admin_only
def approve_send(qid):
    with get_db_connection() as conn:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        if not quote or quote["approval_status"] != "pending":
            flash("There is no pending send-approval request for this quotation.", "error")
            return redirect(request.referrer or url_for("quotations.list_quotations"))
        conn.execute(
            """UPDATE quotations SET status='sent', approval_status='none', sent_reviewed_by=?,
               sent_reviewed_at=?, sent_review_note=NULL, updated_at=? WHERE quote_id=?""",
            (current_username(), now_iso(), now_iso(), qid),
        )
        conn.commit()
    log_activity("approve", entity_type="quotation", entity_id=qid,
                 description=f"Approved sending quotation (requested by {quote['sent_requested_by']}).")
    flash(f"Quotation {qid} approved and marked as sent.", "success")
    return redirect(request.referrer or url_for("quotations.list_quotations"))


@quotations_bp.route("/<qid>/reject-send", methods=["POST"])
@admin_only
def reject_send(qid):
    note = request.form.get("note", "").strip()
    with get_db_connection() as conn:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        if not quote or quote["approval_status"] != "pending":
            flash("There is no pending send-approval request for this quotation.", "error")
            return redirect(request.referrer or url_for("quotations.list_quotations"))
        conn.execute(
            """UPDATE quotations SET approval_status='rejected', sent_reviewed_by=?,
               sent_reviewed_at=?, sent_review_note=?, updated_at=? WHERE quote_id=?""",
            (current_username(), now_iso(), note or "Rejected by admin.", now_iso(), qid),
        )
        conn.commit()
    log_activity("reject", entity_type="quotation", entity_id=qid,
                 description=f"Rejected sending quotation (requested by {quote['sent_requested_by']}).")
    flash(f"Send request for {qid} was rejected.", "success")
    return redirect(request.referrer or url_for("quotations.list_quotations"))


@quotations_bp.route("/<qid>/convert", methods=["POST"])
@block_viewer
def convert_to_project(qid):
    with get_db_connection() as conn:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        if not quote:
            flash("Quotation not found.", "error")
            return redirect(url_for("quotations.list_quotations"))
        if quote["status"] != "accepted":
            flash("Only accepted quotations can be converted into a project.", "error")
            return redirect(url_for("quotations.list_quotations"))
        if quote["converted_to_project"]:
            flash("This quotation has already been converted to a project.", "error")
            return redirect(url_for("quotations.list_quotations"))
        if not quote["user_id"]:
            flash("This quotation isn't linked to a CRM client, so it can't be tracked as a project. Link a client first.", "error")
            return redirect(url_for("quotations.list_quotations"))

        now = now_iso()
        title = f"{quote['client_name']} - {quote['client_site'] or 'Project'}"

        def _insert_project(pid):
            conn.execute(
                """INSERT INTO projects (project_id, quote_id, user_id, title, project_type, status,
                   progress_percent, budget, start_date, expected_end_date, actual_end_date,
                   site_location, notes, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    pid, qid, quote["user_id"], title, None, "planning", 0,
                    quote["total_amount"], today_str(), None, None, quote["client_site"], "",
                    now, now,
                ),
            )

        project_id = insert_with_unique_id(conn, next_project_id, _insert_project)
        default_milestones = ["Concept Design", "Design Approval", "Working Drawings", "Execution", "Handover"]
        for i, m in enumerate(default_milestones):
            conn.execute(
                "INSERT INTO project_milestones (project_id, title, status, sort_order) VALUES (?,?,?,?)",
                (project_id, m, "pending", i),
            )
        conn.execute(
            "UPDATE quotations SET converted_to_project=1, updated_at=? WHERE quote_id=?", (now, qid)
        )
        conn.commit()

    log_activity("convert", entity_type="quotation", entity_id=qid,
                 description=f"Converted quotation to project {project_id}.")
    flash(f"Quotation {qid} converted to project {project_id}.", "success")
    return redirect(url_for("projects.detail_project", pid=project_id))


@quotations_bp.route("/<qid>/delete", methods=["POST"])
@admin_only
def delete_quotation(qid):
    with get_db_connection() as conn:
        row = conn.execute("SELECT converted_to_project, pdf_path FROM quotations WHERE quote_id=?", (qid,)).fetchone()
        if row and row["converted_to_project"]:
            flash("Cannot delete a quotation that has already been converted to a project.", "error")
            return redirect(url_for("quotations.list_quotations"))
        conn.execute("DELETE FROM quotations WHERE quote_id=?", (qid,))
        conn.commit()
    log_activity("delete", entity_type="quotation", entity_id=qid, description="Deleted quotation.")
    flash("Quotation deleted. Its PDF file was left on disk in case you need it back.", "success")
    return redirect(url_for("quotations.list_quotations"))
