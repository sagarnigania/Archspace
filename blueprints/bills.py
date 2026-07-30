import os

from flask import Blueprint, render_template, request, redirect, url_for, flash, send_file, jsonify

from db import get_db_connection, next_invoice_id, now_iso, insert_with_unique_id
from utils.helpers import to_float, status_badge, today_str, add_days, recompute_bill_status, allowed_file, validate_image
from utils.pdf_bill import generate_bill_pdf, generate_payment_receipt_pdf
from utils.pdf_common import amount_to_words_inr
from utils.storage import bills_dir, unique_safe_filename, to_relpath, from_relpath
from utils.rbac import current_role, log_activity, admin_only

bills_bp = Blueprint("bills", __name__)


@bills_bp.before_request
def _bills_write_guard():
    """Editors (normal users) have full read/write access to Bills, per
    spec. Viewers are read-only, so any mutating (non-GET) request here is
    blocked for them."""
    if request.method != "GET" and current_role() == "viewer":
        flash("You have read-only access and can't make changes to bills.", "error")
        return redirect(request.referrer or url_for("bills.list_bills"))


def _load_config(conn):
    rows = conn.execute("SELECT key, value FROM system_config").fetchall()
    return {r["key"]: r["value"] for r in rows}


def _regenerate_pdf(conn, bill_id):
    """Rebuild the bill PDF to reflect the latest totals/payment history."""
    bill = conn.execute("SELECT * FROM bills WHERE bill_id=?", (bill_id,)).fetchone()
    client = conn.execute("SELECT * FROM users WHERE user_id=?", (bill["user_id"],)).fetchone()
    items = conn.execute(
        "SELECT description, amount FROM bill_items WHERE bill_id=? ORDER BY sort_order", (bill_id,)
    ).fetchall()
    if bill["is_final"] and bill["project_id"]:
        payments = conn.execute(
            """SELECT p.* FROM payments p JOIN bills b2 ON p.bill_id = b2.bill_id
               WHERE b2.project_id = ? AND b2.status != 'cancelled'
               ORDER BY p.payment_date ASC, p.payment_id ASC""",
            (bill["project_id"],),
        ).fetchall()
    else:
        payments = conn.execute(
            "SELECT * FROM payments WHERE bill_id=? ORDER BY payment_date", (bill_id,)
        ).fetchall()
    config = _load_config(conn)

    quote, quote_pricing_items = None, None
    if (bill["is_final"] or bill["show_quote_breakdown"]) and bill["quote_id"]:
        q_row = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (bill["quote_id"],)).fetchone()
        quote = dict(q_row) if q_row else None
        q_items = conn.execute(
            "SELECT description, amount FROM quotation_items WHERE quote_id=? ORDER BY sort_order", (bill["quote_id"],)
        ).fetchall()
        quote_pricing_items = [[qi["description"], f"{qi['amount']:,.2f}"] for qi in q_items]

    item_rows = [[i["description"], f"{i['amount']:,.2f}"] for i in items]
    if bill["pdf_path"]:
        pdf_path = from_relpath(bill["pdf_path"])
    else:
        bdir = bills_dir(client["first_name"], client["last_name"], client["user_id"])
        pdf_path = os.path.join(bdir, f"{bill_id}.pdf")
    generate_bill_pdf(
        pdf_path, config, dict(bill), dict(client), item_rows, [dict(p) for p in payments],
        is_final=bool(bill["is_final"]), quote=quote, quote_pricing_items=quote_pricing_items,
        show_quote_breakdown=bool(bill["show_quote_breakdown"]),
    )
    if not bill["pdf_path"]:
        conn.execute("UPDATE bills SET pdf_path=? WHERE bill_id=?", (to_relpath(pdf_path), bill_id))


def _remaining_quotable_amount(conn, project_id=None, quote_id=None):
    """The amount still to be invoiced against a project/quotation - used to
    auto-populate (and lock) the billing line item amount per enhancement #7/#8."""
    if project_id:
        proj = conn.execute("SELECT * FROM projects WHERE project_id=?", (project_id,)).fetchone()
        if not proj:
            return None, None
        already_billed = conn.execute(
            "SELECT COALESCE(SUM(total_amount), 0) FROM bills WHERE project_id=? AND status != 'cancelled'",
            (project_id,),
        ).fetchone()[0]
        remaining = round(float(proj["budget"] or 0) - already_billed, 2)
        return (remaining if remaining > 0 else 0.0), (proj["quote_id"] or quote_id)
    if quote_id:
        quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (quote_id,)).fetchone()
        if quote:
            return quote["total_amount"], quote_id
    return None, quote_id


@bills_bp.route("/")
def list_bills():
    status_filter = request.args.get("status", "")
    q = request.args.get("q", "").strip().lower()
    with get_db_connection() as conn:
        if status_filter:
            rows = conn.execute(
                """SELECT b.*, u.first_name, u.last_name FROM bills b
                   JOIN users u ON b.user_id = u.user_id WHERE b.status=? ORDER BY b.created_at DESC""",
                (status_filter,),
            ).fetchall()
        else:
            rows = conn.execute(
                """SELECT b.*, u.first_name, u.last_name FROM bills b
                   JOIN users u ON b.user_id = u.user_id ORDER BY b.created_at DESC"""
            ).fetchall()
    bills_list = [
        dict(r, badge=status_badge("bill", r["status"]), balance=(r["total_amount"] - r["amount_paid"]))
        for r in rows
    ]
    if q:
        bills_list = [
            b for b in bills_list
            if q in f"{b['first_name']} {b['last_name']} {b['bill_id']} {b['user_id']} {b.get('project_id') or ''}".lower()
        ]
    return render_template(
        "bills/list.html", active_tab="bills", bills_list=bills_list, status_filter=status_filter,
        search_q=request.args.get("q", ""),
    )


@bills_bp.route("/export.xlsx")
@admin_only
def export_bills_xlsx():
    from utils.reports import get_bills_export_rows, build_bills_export_xlsx

    date_from = request.args.get("date_from", "").strip()
    date_to = request.args.get("date_to", "").strip()
    with get_db_connection() as conn:
        rows = get_bills_export_rows(conn, date_from or None, date_to or None)
    buf = build_bills_export_xlsx(rows, date_from, date_to)

    log_activity("export", entity_type="bills", description=(
        "Exported bills" + (f" ({date_from or '…'} to {date_to or '…'})" if (date_from or date_to) else " (all time)") + "."
    ))

    fname_range = f"_{date_from or 'start'}_to_{date_to or 'now'}" if (date_from or date_to) else "_all_time"
    return send_file(
        buf, as_attachment=True,
        download_name=f"bills_export{fname_range}.xlsx",
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@bills_bp.route("/new")
def new_bill():
    user_id = request.args.get("user_id", "")
    project_id = request.args.get("project_id", "")
    quote_id = request.args.get("quote_id", "")

    with get_db_connection() as conn:
        config = _load_config(conn)
        recent_users = conn.execute(
            "SELECT user_id, first_name, last_name, mobile FROM users ORDER BY created_at DESC LIMIT 20"
        ).fetchall()
        projects_list = conn.execute(
            "SELECT project_id, title, user_id FROM projects ORDER BY created_at DESC"
        ).fetchall()

        prefill_items = []
        prefill_desc = ""
        quote = None
        quote_linked = False

        if project_id:
            proj = conn.execute("SELECT * FROM projects WHERE project_id=?", (project_id,)).fetchone()
            if proj:
                quote_id = quote_id or (proj["quote_id"] or "")
                if not user_id:
                    user_id = proj["user_id"]
                remaining, resolved_quote_id = _remaining_quotable_amount(conn, project_id=project_id)
                quote_id = resolved_quote_id or quote_id
                label = f"Project Contract Amount (balance as per Quotation {quote_id})" if quote_id else "Project Contract Amount (balance)"
                prefill_items = [[label, f"{remaining:.2f}"]]
                prefill_desc = f"Billing for project {project_id}"
                quote_linked = True
        elif quote_id:
            q = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (quote_id,)).fetchone()
            if q:
                prefill_items = [[f"Project Contract Amount (as per Quotation {quote_id})", f"{q['total_amount']:.2f}"]]
                prefill_desc = f"Billing against quotation {quote_id}"
                quote_linked = True
                if not user_id:
                    user_id = q["user_id"] or ""

        if quote_id:
            quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (quote_id,)).fetchone()
            quote = dict(quote) if quote else None

    recent_users_json = [
        {
            "user_id": u["user_id"], "label": f"{u['first_name']} {u['last_name']}",
            "sublabel": f"{u['user_id']} · {u['mobile'] or ''}",
        }
        for u in recent_users
    ]

    return render_template(
        "bills/form.html", active_tab="bills", config=config, recent_users_json=recent_users_json,
        projects_list=projects_list, prefill_user=user_id, prefill_project=project_id,
        prefill_quote=quote_id, prefill_items=prefill_items, prefill_desc=prefill_desc,
        prefill_gst=config.get("gst_rate"), quote=quote, quote_linked=quote_linked,
        today_date=today_str(),
    )


@bills_bp.route("/create", methods=["POST"])
def create_bill():
    form = request.form
    user_id = form.get("user_id")
    if not user_id:
        flash("Please select a client for this bill.", "error")
        return redirect(url_for("bills.new_bill"))

    project_id = form.get("project_id") or None
    quote_id = form.get("quote_id") or None

    item_descs = form.getlist("item_desc[]")
    item_amounts = form.getlist("item_amount[]")
    items = []
    for d, a in zip(item_descs, item_amounts):
        if not d.strip():
            continue
        items.append([d.strip(), to_float(a)])

    if not items:
        flash("Add at least one billing line item.", "error")
        return redirect(url_for("bills.new_bill"))

    items_total = round(sum(amt for _, amt in items), 2)

    with get_db_connection() as conn:
        client = conn.execute("SELECT first_name, last_name FROM users WHERE user_id=?", (user_id,)).fetchone()
        if not client:
            flash("Selected client not found.", "error")
            return redirect(url_for("bills.new_bill"))

        if quote_id or project_id:
            # GST, discount etc. are already baked into the quoted amount - a
            # quotation-linked bill just bills a (editable) portion of it, so
            # no separate GST is applied on top per enhancement request.
            if project_id and not quote_id:
                q_row = conn.execute("SELECT quote_id FROM projects WHERE project_id=?", (project_id,)).fetchone()
                quote_id = q_row["quote_id"] if q_row else None
            subtotal = items_total
            gst_rate = 0.0
            gst_amount = 0.0
            total_amount = items_total
        else:
            gst_rate = to_float(form.get("gst_rate"), 0.0)
            subtotal = items_total
            gst_amount = round(subtotal * gst_rate / 100.0, 2)
            total_amount = round(subtotal + gst_amount, 2)

        # If this bill still represents the (untouched) full/remaining
        # quotation amount - i.e. the person kept our auto-generated single
        # line rather than typing a custom partial-payment description - show
        # the quotation's own itemised pricing breakdown on this bill instead
        # of that one generic line.
        show_quote_breakdown = 1 if (
            quote_id and len(items) == 1 and "Project Contract Amount" in items[0][0]
        ) else 0

        now = now_iso()
        bill_due_days = int((_load_config(conn)).get("bill_due_days", "15") or 15)
        # Due date is tracked internally (used to flag overdue bills) but is no
        # longer collected from the user per enhancement #7.
        due_date = add_days(form.get("bill_date") or today_str(), bill_due_days)

        def _insert_bill(bid_candidate):
            conn.execute(
                """INSERT INTO bills (bill_id, project_id, quote_id, user_id, bill_date, due_date,
                   description, subtotal, gst_rate, gst_amount, total_amount, amount_paid, status,
                   is_final, show_quote_breakdown, pdf_path, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    bid_candidate, project_id, quote_id, user_id,
                    form.get("bill_date") or today_str(), due_date,
                    form.get("description", ""), subtotal, gst_rate, gst_amount, total_amount,
                    0.0, "unpaid", 0, show_quote_breakdown, None, now, now,
                ),
            )

        bill_id = insert_with_unique_id(conn, next_invoice_id, _insert_bill)
        for i, (desc, amt) in enumerate(items):
            conn.execute(
                "INSERT INTO bill_items (bill_id, description, amount, sort_order) VALUES (?,?,?,?)",
                (bill_id, desc, amt, i),
            )
        conn.commit()
        _regenerate_pdf(conn, bill_id)
        conn.commit()

    log_activity("create", entity_type="bill", entity_id=bill_id, description="Created new bill.")
    flash(f"Bill {bill_id} generated successfully.", "success")
    return redirect(url_for("bills.detail_bill", bid=bill_id))


@bills_bp.route("/<bid>")
def detail_bill(bid):
    with get_db_connection() as conn:
        bill = conn.execute(
            """SELECT b.*, u.first_name, u.last_name, u.mobile, u.email FROM bills b
               JOIN users u ON b.user_id = u.user_id WHERE b.bill_id=?""",
            (bid,),
        ).fetchone()
        if not bill:
            flash("Bill not found.", "error")
            return redirect(url_for("bills.list_bills"))
        items = conn.execute(
            "SELECT * FROM bill_items WHERE bill_id=? ORDER BY sort_order", (bid,)
        ).fetchall()

        quote = None
        quote_items = []
        if bill["quote_id"]:
            quote = conn.execute("SELECT * FROM quotations WHERE quote_id=?", (bill["quote_id"],)).fetchone()
            if bill["is_final"] or bill["show_quote_breakdown"]:
                quote_items = conn.execute(
                    "SELECT description, amount FROM quotation_items WHERE quote_id=? ORDER BY sort_order",
                    (bill["quote_id"],),
                ).fetchall()

        if bill["is_final"] and bill["project_id"]:
            # The final bill is a consolidated settlement statement - show the
            # complete payment trail for the whole project, not just this row.
            payments = conn.execute(
                """SELECT p.* FROM payments p JOIN bills b2 ON p.bill_id = b2.bill_id
                   WHERE b2.project_id = ? AND b2.status != 'cancelled'
                   ORDER BY p.payment_date ASC, p.payment_id ASC""",
                (bill["project_id"],),
            ).fetchall()
        else:
            payments = conn.execute(
                "SELECT * FROM payments WHERE bill_id=? ORDER BY payment_date DESC, payment_id DESC", (bid,)
            ).fetchall()

        reminders = conn.execute(
            "SELECT * FROM payment_reminders WHERE bill_id=? ORDER BY due_date ASC", (bid,)
        ).fetchall()
        project = None
        if bill["project_id"]:
            project = conn.execute("SELECT * FROM projects WHERE project_id=?", (bill["project_id"],)).fetchone()

    balance = bill["total_amount"] - bill["amount_paid"]
    total_paid_to_date = sum(p["amount"] for p in payments) if bill["is_final"] else bill["amount_paid"]
    amount_words = amount_to_words_inr(
        (quote["total_amount"] if bill["is_final"] and quote else bill["total_amount"])
    )
    return render_template(
        "bills/detail.html", active_tab="bills", bill=dict(bill),
        badge=status_badge("bill", bill["status"]),
        items=[dict(i) for i in items], payments=[dict(p) for p in payments],
        reminders=[dict(r) for r in reminders], quote=dict(quote) if quote else None,
        quote_items=[dict(qi) for qi in quote_items],
        project=dict(project) if project else None, balance=balance,
        total_paid_to_date=total_paid_to_date, amount_words=amount_words,
        today_date=today_str(),
    )


@bills_bp.route("/<bid>/payments/add", methods=["POST"])
def add_payment(bid):
    amount = to_float(request.form.get("amount"), 0.0)
    payment_date = request.form.get("payment_date") or today_str()
    method = request.form.get("method", "").strip()
    reference_note = request.form.get("reference_note", "").strip()

    if amount <= 0:
        flash("Payment amount must be greater than zero.", "error")
        return redirect(url_for("bills.detail_bill", bid=bid))

    with get_db_connection() as conn:
        bill = conn.execute("SELECT * FROM bills WHERE bill_id=?", (bid,)).fetchone()
        if not bill:
            flash("Bill not found.", "error")
            return redirect(url_for("bills.list_bills"))

        remaining = bill["total_amount"] - bill["amount_paid"]
        if amount - remaining > 0.009:
            flash(f"Payment exceeds the balance due ({remaining:,.2f}). Recorded partial amount capped at balance.", "warning")
            amount = round(remaining, 2)
        if amount <= 0:
            flash("This bill is already fully paid.", "error")
            return redirect(url_for("bills.detail_bill", bid=bid))

        screenshot_rel = None
        if "screenshot" in request.files:
            file = request.files["screenshot"]
            if file and file.filename != "":
                if allowed_file(file.filename) and validate_image(file):
                    client = conn.execute("SELECT * FROM users WHERE user_id=?", (bill["user_id"],)).fetchone()
                    bdir = bills_dir(client["first_name"], client["last_name"], client["user_id"])
                    receipts_dir = os.path.join(bdir, "payment_receipts")
                    os.makedirs(receipts_dir, exist_ok=True)
                    fname = unique_safe_filename(receipts_dir, file.filename)
                    file.save(os.path.join(receipts_dir, fname))
                    screenshot_rel = to_relpath(os.path.join(receipts_dir, fname))
                else:
                    flash("Payment screenshot wasn't a valid image and was not saved.", "warning")

        cur = conn.execute(
            """INSERT INTO payments (bill_id, amount, payment_date, method, reference_note,
               screenshot_path, created_at) VALUES (?,?,?,?,?,?,?)""",
            (bid, amount, payment_date, method, reference_note, screenshot_rel, now_iso()),
        )
        payment_id = cur.lastrowid
        new_paid = round(bill["amount_paid"] + amount, 2)
        new_status = recompute_bill_status(bill["total_amount"], new_paid, bill["due_date"])
        conn.execute(
            "UPDATE bills SET amount_paid=?, status=?, updated_at=? WHERE bill_id=?",
            (new_paid, new_status, now_iso(), bid),
        )
        # Any pending reminder that this payment satisfies gets auto-marked received
        conn.execute(
            """UPDATE payment_reminders SET status='received', updated_at=?
               WHERE bill_id=? AND status='pending' AND due_date <= ? AND amount <= ?""",
            (now_iso(), bid, payment_date, amount),
        )
        conn.commit()

        # Every payment gets its own receipt PDF - so a bill paid in several
        # installments ends up with one receipt per installment.
        client_row = conn.execute("SELECT * FROM users WHERE user_id=?", (bill["user_id"],)).fetchone()
        bdir = bills_dir(client_row["first_name"], client_row["last_name"], client_row["user_id"])
        receipts_pdf_dir = os.path.join(bdir, "receipts")
        os.makedirs(receipts_pdf_dir, exist_ok=True)
        receipt_pdf_path = os.path.join(receipts_pdf_dir, f"{bid}_payment_{payment_id}.pdf")
        payment_row = conn.execute("SELECT * FROM payments WHERE payment_id=?", (payment_id,)).fetchone()
        config = _load_config(conn)
        generate_payment_receipt_pdf(
            receipt_pdf_path, config, dict(bill), dict(client_row), dict(payment_row),
            total_paid_to_date=new_paid, balance_due=round(bill["total_amount"] - new_paid, 2),
        )
        conn.execute(
            "UPDATE payments SET receipt_path=? WHERE payment_id=?",
            (to_relpath(receipt_pdf_path), payment_id),
        )
        conn.commit()
        _regenerate_pdf(conn, bid)
        conn.commit()

    log_activity("create", entity_type="payment", entity_id=bid, description=f"Recorded payment of {amount} on bill {bid}.")
    flash("Payment recorded.", "success")
    return redirect(url_for("bills.detail_bill", bid=bid))


@bills_bp.route("/payments/<int:pid>/delete", methods=["POST"])
@admin_only
def delete_payment(pid):
    """Deletes a single recorded payment/receipt. Only admins can do this,
    since it directly affects revenue and outstanding-balance figures shown
    on the Dashboard and in the Financial Report."""
    with get_db_connection() as conn:
        payment = conn.execute("SELECT * FROM payments WHERE payment_id=?", (pid,)).fetchone()
        if not payment:
            flash("Payment not found.", "error")
            return redirect(url_for("bills.list_bills"))
        bid = payment["bill_id"]
        bill = conn.execute("SELECT * FROM bills WHERE bill_id=?", (bid,)).fetchone()
        if not bill:
            flash("The bill this payment belongs to no longer exists.", "error")
            return redirect(url_for("bills.list_bills"))

        new_paid = round(max(0.0, bill["amount_paid"] - payment["amount"]), 2)
        new_status = recompute_bill_status(bill["total_amount"], new_paid, bill["due_date"])
        # A cancelled bill should stay cancelled even if its paid amount changes.
        if bill["status"] == "cancelled":
            new_status = "cancelled"
        conn.execute(
            "UPDATE bills SET amount_paid=?, status=?, updated_at=? WHERE bill_id=?",
            (new_paid, new_status, now_iso(), bid),
        )
        conn.execute("DELETE FROM payments WHERE payment_id=?", (pid,))
        conn.commit()

        # Best-effort cleanup of the receipt files on disk - never let a
        # missing/locked file block the actual deletion above.
        for rel_path in (payment["screenshot_path"], payment["receipt_path"]):
            if rel_path:
                try:
                    full_path = from_relpath(rel_path)
                    if os.path.exists(full_path):
                        os.remove(full_path)
                except OSError:
                    pass

    log_activity("delete", entity_type="payment", entity_id=str(pid),
                 description=f"Deleted a payment of {payment['amount']} on bill {bid} (dashboard revenue/outstanding totals updated accordingly).")
    flash(f"Payment of ₹{payment['amount']:,.2f} deleted. Dashboard and report totals now reflect this.", "success")
    return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))


@bills_bp.route("/payments/<int:pid>/receipt")
def view_payment_receipt(pid):
    with get_db_connection() as conn:
        p = conn.execute("SELECT screenshot_path FROM payments WHERE payment_id=?", (pid,)).fetchone()
    if not p or not p["screenshot_path"]:
        flash("No receipt screenshot was uploaded for this payment.", "error")
        return redirect(url_for("bills.list_bills"))
    path = from_relpath(p["screenshot_path"])
    if not os.path.exists(path):
        flash("Receipt file is missing on disk.", "error")
        return redirect(url_for("bills.list_bills"))
    return send_file(path, as_attachment=False)


@bills_bp.route("/payments/<int:pid>/receipt-pdf")
def download_payment_receipt_pdf(pid):
    with get_db_connection() as conn:
        p = conn.execute("SELECT bill_id, receipt_path FROM payments WHERE payment_id=?", (pid,)).fetchone()
    if not p or not p["receipt_path"]:
        flash("No receipt PDF was generated for this payment.", "error")
        return redirect(url_for("bills.list_bills"))
    path = from_relpath(p["receipt_path"])
    if not os.path.exists(path):
        flash("Receipt PDF file is missing on disk.", "error")
        return redirect(url_for("bills.list_bills"))
    return send_file(path, as_attachment=True, download_name=f"receipt_{p['bill_id']}_{pid}.pdf")


@bills_bp.route("/<bid>/download")
def download_bill(bid):
    with get_db_connection() as conn:
        b = conn.execute("SELECT pdf_path FROM bills WHERE bill_id=?", (bid,)).fetchone()
    if not b or not b["pdf_path"]:
        flash("Bill PDF not found.", "error")
        return redirect(url_for("bills.list_bills"))
    path = from_relpath(b["pdf_path"])
    if not os.path.exists(path):
        flash("Bill PDF file is missing on disk.", "error")
        return redirect(url_for("bills.list_bills"))
    return send_file(path, as_attachment=True, download_name=f"{bid}.pdf")


@bills_bp.route("/<bid>/email/preview")
def email_bill_preview(bid):
    from utils.email_utils import bill_email_defaults, cc_address

    with get_db_connection() as conn:
        bill = conn.execute(
            """SELECT b.*, u.first_name, u.last_name, u.email FROM bills b
               JOIN users u ON b.user_id = u.user_id WHERE b.bill_id=?""",
            (bid,),
        ).fetchone()
        if not bill:
            return jsonify({"error": "Bill not found."}), 404
        config = _load_config(conn)

    client_name = f"{bill['first_name']} {bill['last_name']}"
    d = bill_email_defaults(config, dict(bill), client_name)
    kind = "invoice" if bill["is_final"] else "bill"
    return jsonify({
        "to": bill["email"] or "",
        "cc": cc_address(config),
        "subject": d["subject"],
        "message": d["message"],
        "attachment_note": f"The {kind} PDF ({bid}.pdf) will be attached automatically." if bill["pdf_path"]
                            else f"⚠️ No PDF has been generated for this {kind} yet.",
    })


@bills_bp.route("/<bid>/email", methods=["POST"])
def email_bill(bid):
    from utils.email_utils import bill_email, send_entity_email, EmailNotConfigured, EmailSendError

    recipient = request.form.get("email", "").strip()
    custom_cc = request.form.get("cc")
    custom_subject = request.form.get("subject", "").strip() or None
    custom_message = request.form.get("message", "").strip() or None
    with get_db_connection() as conn:
        bill = conn.execute(
            """SELECT b.*, u.first_name, u.last_name FROM bills b
               JOIN users u ON b.user_id = u.user_id WHERE b.bill_id=?""",
            (bid,),
        ).fetchone()
        if not bill:
            flash("Bill not found.", "error")
            return redirect(url_for("bills.list_bills"))
        config = _load_config(conn)

    if not bill["pdf_path"]:
        flash("No PDF has been generated for this bill yet.", "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))

    pdf_path = from_relpath(bill["pdf_path"])
    client_name = f"{bill['first_name']} {bill['last_name']}"
    subject, body = bill_email(config, dict(bill), client_name, subject=custom_subject, message=custom_message)
    try:
        cc = send_entity_email(config, recipient, subject, body, pdf_path, f"{bid}.pdf", cc_email=custom_cc)
    except (EmailNotConfigured, EmailSendError) as e:
        flash(str(e), "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))
    except Exception as e:
        flash(f"Something went wrong while sending: {e}", "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))

    log_activity("email", entity_type="bill", entity_id=bid,
                 description=f"Emailed bill to {recipient}" + (f" (cc {cc})" if cc else "") + ".")
    flash(f"Bill emailed to {recipient}" + (f" (cc'd {cc})" if cc else "") + ".", "success")
    return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))


@bills_bp.route("/<bid>/whatsapp/preview")
def whatsapp_bill_preview(bid):
    from utils.whatsapp_utils import bill_caption_default

    with get_db_connection() as conn:
        bill = conn.execute(
            """SELECT b.*, u.first_name, u.last_name, u.mobile FROM bills b
               JOIN users u ON b.user_id = u.user_id WHERE b.bill_id=?""",
            (bid,),
        ).fetchone()
        if not bill:
            return jsonify({"error": "Bill not found."}), 404
        config = _load_config(conn)

    client_name = f"{bill['first_name']} {bill['last_name']}"
    kind = "invoice" if bill["is_final"] else "bill"
    return jsonify({
        "to": bill["mobile"] or "",
        "message": bill_caption_default(config, dict(bill), client_name),
        "attachment_note": f"The {kind} PDF ({bid}.pdf) will be sent as a WhatsApp document." if bill["pdf_path"]
                            else f"⚠️ No PDF has been generated for this {kind} yet.",
    })


@bills_bp.route("/<bid>/whatsapp", methods=["POST"])
def whatsapp_bill(bid):
    from utils.whatsapp_utils import bill_caption, send_whatsapp_document, WhatsAppNotConfigured, WhatsAppSendError

    to_number = request.form.get("number", "").strip()
    custom_message = request.form.get("message", "").strip() or None
    with get_db_connection() as conn:
        bill = conn.execute(
            """SELECT b.*, u.first_name, u.last_name FROM bills b
               JOIN users u ON b.user_id = u.user_id WHERE b.bill_id=?""",
            (bid,),
        ).fetchone()
        if not bill:
            flash("Bill not found.", "error")
            return redirect(url_for("bills.list_bills"))
        config = _load_config(conn)

    if not bill["pdf_path"]:
        flash("No PDF has been generated for this bill yet.", "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))

    pdf_path = from_relpath(bill["pdf_path"])
    client_name = f"{bill['first_name']} {bill['last_name']}"
    caption = bill_caption(config, dict(bill), client_name, caption=custom_message)
    try:
        send_whatsapp_document(config, to_number, pdf_path, f"{bid}.pdf", caption)
    except (WhatsAppNotConfigured, WhatsAppSendError) as e:
        flash(str(e), "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))
    except Exception as e:
        flash(f"Something went wrong while sending: {e}", "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))

    log_activity("whatsapp", entity_type="bill", entity_id=bid,
                 description=f"Sent bill via WhatsApp to {to_number}.")
    flash(f"Bill sent via WhatsApp to {to_number}.", "success")
    return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))


@bills_bp.route("/payments/<int:pid>/whatsapp-receipt/preview")
def whatsapp_receipt_preview(pid):
    from utils.whatsapp_utils import receipt_caption_default

    with get_db_connection() as conn:
        payment = conn.execute("SELECT * FROM payments WHERE payment_id=?", (pid,)).fetchone()
        if not payment:
            return jsonify({"error": "Payment not found."}), 404
        bill = conn.execute(
            """SELECT b.bill_id, u.first_name, u.last_name, u.mobile FROM bills b
               JOIN users u ON b.user_id = u.user_id WHERE b.bill_id=?""",
            (payment["bill_id"],),
        ).fetchone()
        config = _load_config(conn)

    client_name = f"{bill['first_name']} {bill['last_name']}" if bill else ""
    return jsonify({
        "to": bill["mobile"] if bill else "",
        "message": receipt_caption_default(config, dict(payment), payment["bill_id"], client_name),
        "attachment_note": "The receipt PDF will be sent as a WhatsApp document." if payment["receipt_path"]
                            else "⚠️ No receipt PDF has been generated for this payment yet.",
    })


@bills_bp.route("/payments/<int:pid>/whatsapp-receipt", methods=["POST"])
def whatsapp_receipt(pid):
    from utils.whatsapp_utils import receipt_caption, send_whatsapp_document, WhatsAppNotConfigured, WhatsAppSendError

    to_number = request.form.get("number", "").strip()
    custom_message = request.form.get("message", "").strip() or None
    with get_db_connection() as conn:
        payment = conn.execute("SELECT * FROM payments WHERE payment_id=?", (pid,)).fetchone()
        if not payment:
            flash("Payment not found.", "error")
            return redirect(url_for("bills.list_bills"))
        bill = conn.execute(
            """SELECT b.bill_id, u.first_name, u.last_name FROM bills b
               JOIN users u ON b.user_id = u.user_id WHERE b.bill_id=?""",
            (payment["bill_id"],),
        ).fetchone()
        config = _load_config(conn)

    if not payment["receipt_path"]:
        flash("No receipt PDF has been generated for this payment yet.", "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=payment["bill_id"]))

    pdf_path = from_relpath(payment["receipt_path"])
    client_name = f"{bill['first_name']} {bill['last_name']}" if bill else ""
    caption = receipt_caption(config, dict(payment), payment["bill_id"], client_name, caption=custom_message)
    try:
        send_whatsapp_document(config, to_number, pdf_path, f"receipt_{payment['bill_id']}_{pid}.pdf", caption)
    except (WhatsAppNotConfigured, WhatsAppSendError) as e:
        flash(str(e), "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=payment["bill_id"]))
    except Exception as e:
        flash(f"Something went wrong while sending: {e}", "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=payment["bill_id"]))

    log_activity("whatsapp", entity_type="payment", entity_id=str(pid),
                 description=f"Sent payment receipt via WhatsApp to {to_number}.")
    flash(f"Receipt sent via WhatsApp to {to_number}.", "success")
    return redirect(request.referrer or url_for("bills.detail_bill", bid=payment["bill_id"]))


@bills_bp.route("/payments/<int:pid>/email-receipt/preview")
def email_receipt_preview(pid):
    from utils.email_utils import receipt_email_defaults, cc_address

    with get_db_connection() as conn:
        payment = conn.execute("SELECT * FROM payments WHERE payment_id=?", (pid,)).fetchone()
        if not payment:
            return jsonify({"error": "Payment not found."}), 404
        bill = conn.execute(
            """SELECT b.bill_id, u.first_name, u.last_name, u.email FROM bills b
               JOIN users u ON b.user_id = u.user_id WHERE b.bill_id=?""",
            (payment["bill_id"],),
        ).fetchone()
        config = _load_config(conn)

    client_name = f"{bill['first_name']} {bill['last_name']}" if bill else ""
    d = receipt_email_defaults(config, dict(payment), payment["bill_id"], client_name)
    return jsonify({
        "to": bill["email"] if bill else "",
        "cc": cc_address(config),
        "subject": d["subject"],
        "message": d["message"],
        "attachment_note": "The receipt PDF will be attached automatically." if payment["receipt_path"]
                            else "⚠️ No receipt PDF has been generated for this payment yet.",
    })


@bills_bp.route("/payments/<int:pid>/email-receipt", methods=["POST"])
def email_receipt(pid):
    from utils.email_utils import receipt_email, send_entity_email, EmailNotConfigured, EmailSendError

    recipient = request.form.get("email", "").strip()
    custom_cc = request.form.get("cc")
    custom_subject = request.form.get("subject", "").strip() or None
    custom_message = request.form.get("message", "").strip() or None
    with get_db_connection() as conn:
        payment = conn.execute("SELECT * FROM payments WHERE payment_id=?", (pid,)).fetchone()
        if not payment:
            flash("Payment not found.", "error")
            return redirect(url_for("bills.list_bills"))
        bill = conn.execute(
            """SELECT b.bill_id, u.first_name, u.last_name FROM bills b
               JOIN users u ON b.user_id = u.user_id WHERE b.bill_id=?""",
            (payment["bill_id"],),
        ).fetchone()
        config = _load_config(conn)

    if not payment["receipt_path"]:
        flash("No receipt PDF has been generated for this payment yet.", "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=payment["bill_id"]))

    pdf_path = from_relpath(payment["receipt_path"])
    client_name = f"{bill['first_name']} {bill['last_name']}" if bill else ""
    subject, body = receipt_email(config, dict(payment), payment["bill_id"], client_name, subject=custom_subject, message=custom_message)
    try:
        cc = send_entity_email(config, recipient, subject, body, pdf_path, f"receipt_{payment['bill_id']}_{pid}.pdf", cc_email=custom_cc)
    except (EmailNotConfigured, EmailSendError) as e:
        flash(str(e), "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=payment["bill_id"]))
    except Exception as e:
        flash(f"Something went wrong while sending: {e}", "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=payment["bill_id"]))

    log_activity("email", entity_type="payment", entity_id=str(pid),
                 description=f"Emailed payment receipt to {recipient}" + (f" (cc {cc})" if cc else "") + ".")
    flash(f"Receipt emailed to {recipient}" + (f" (cc'd {cc})" if cc else "") + ".", "success")
    return redirect(request.referrer or url_for("bills.detail_bill", bid=payment["bill_id"]))


@bills_bp.route("/<bid>/cancel", methods=["POST"])
def cancel_bill(bid):
    delete_payments = request.form.get("delete_payments") == "1"

    with get_db_connection() as conn:
        bill = conn.execute("SELECT * FROM bills WHERE bill_id=?", (bid,)).fetchone()
        if not bill:
            flash("Bill not found.", "error")
            return redirect(url_for("bills.list_bills"))

        removed_amount = 0.0
        if delete_payments:
            payments = conn.execute("SELECT * FROM payments WHERE bill_id=?", (bid,)).fetchall()
            removed_amount = round(sum(p["amount"] for p in payments), 2)
            for p in payments:
                for rel_path in (p["screenshot_path"], p["receipt_path"]):
                    if rel_path:
                        try:
                            full_path = from_relpath(rel_path)
                            if os.path.exists(full_path):
                                os.remove(full_path)
                        except OSError:
                            pass
            conn.execute("DELETE FROM payments WHERE bill_id=?", (bid,))
            conn.execute(
                "UPDATE bills SET status='cancelled', amount_paid=0, updated_at=? WHERE bill_id=?",
                (now_iso(), bid),
            )
        else:
            conn.execute(
                "UPDATE bills SET status='cancelled', updated_at=? WHERE bill_id=?", (now_iso(), bid)
            )
        conn.commit()

    if delete_payments and removed_amount > 0:
        log_activity("cancel", entity_type="bill", entity_id=bid,
                     description=f"Cancelled bill and deleted its recorded payments (₹{removed_amount:,.2f} removed from dashboard/report totals).")
        flash(f"Bill cancelled and its ₹{removed_amount:,.2f} in recorded payments were deleted.", "success")
    else:
        log_activity("cancel", entity_type="bill", entity_id=bid, description="Cancelled bill.")
        flash("Bill cancelled. Any recorded payments were kept as-is.", "success")
    return redirect(url_for("bills.detail_bill", bid=bid))


@bills_bp.route("/<bid>/delete", methods=["POST"])
def delete_bill(bid):
    with get_db_connection() as conn:
        pc = conn.execute("SELECT COUNT(*) FROM payments WHERE bill_id=?", (bid,)).fetchone()[0]
        if pc > 0:
            flash("Cannot delete a bill with recorded payments. Cancel it instead.", "error")
            return redirect(url_for("bills.detail_bill", bid=bid))
        conn.execute("DELETE FROM bills WHERE bill_id=?", (bid,))
        conn.commit()
    log_activity("delete", entity_type="bill", entity_id=bid, description="Deleted bill.")
    flash("Bill deleted.", "success")
    return redirect(url_for("bills.list_bills"))


# --- Payment reminders ---

@bills_bp.route("/<bid>/reminders/add", methods=["POST"])
def add_reminder(bid):
    amount = to_float(request.form.get("amount"), 0.0)
    due_date = request.form.get("due_date")
    note = request.form.get("note", "").strip()
    if amount <= 0 or not due_date:
        flash("A reminder needs a valid amount and due date.", "error")
        return redirect(url_for("bills.detail_bill", bid=bid))
    with get_db_connection() as conn:
        now = now_iso()
        conn.execute(
            "INSERT INTO payment_reminders (bill_id, amount, due_date, note, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
            (bid, amount, due_date, note, "pending", now, now),
        )
        conn.commit()
    flash("Payment reminder scheduled.", "success")
    return redirect(url_for("bills.detail_bill", bid=bid))


@bills_bp.route("/reminders/<int:rid>/update", methods=["POST"])
def update_reminder(rid):
    due_date = request.form.get("due_date")
    amount = request.form.get("amount")
    with get_db_connection() as conn:
        r = conn.execute("SELECT * FROM payment_reminders WHERE id=?", (rid,)).fetchone()
        if not r:
            flash("Reminder not found.", "error")
            return redirect(url_for("dashboard.home"))
        new_amount = to_float(amount, r["amount"]) if amount else r["amount"]
        conn.execute(
            "UPDATE payment_reminders SET due_date=?, amount=?, updated_at=? WHERE id=?",
            (due_date or r["due_date"], new_amount, now_iso(), rid),
        )
        conn.commit()
        bid = r["bill_id"]
    flash("Reminder updated.", "success")
    return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))


@bills_bp.route("/reminders/<int:rid>/status", methods=["POST"])
def update_reminder_status(rid):
    new_status = request.form.get("status")
    if new_status not in ("pending", "received", "cancelled"):
        flash("Invalid reminder status.", "error")
        return redirect(url_for("dashboard.home"))
    with get_db_connection() as conn:
        r = conn.execute("SELECT bill_id FROM payment_reminders WHERE id=?", (rid,)).fetchone()
        if not r:
            flash("Reminder not found.", "error")
            return redirect(url_for("dashboard.home"))
        conn.execute(
            "UPDATE payment_reminders SET status=?, updated_at=? WHERE id=?",
            (new_status, now_iso(), rid),
        )
        conn.commit()
        bid = r["bill_id"]
    flash("Reminder updated.", "success")
    return redirect(request.referrer or url_for("bills.detail_bill", bid=bid))


def _reminder_and_bill(conn, rid):
    r = conn.execute("SELECT * FROM payment_reminders WHERE id=?", (rid,)).fetchone()
    if not r:
        return None, None
    bill = conn.execute(
        """SELECT b.bill_id, u.first_name, u.last_name, u.email, u.mobile FROM bills b
           JOIN users u ON b.user_id = u.user_id WHERE b.bill_id=?""",
        (r["bill_id"],),
    ).fetchone()
    return r, bill


def _reminder_bill_client(conn, rid):
    """Full rows (not just the name/email/mobile subset above) needed to
    build the Payment Reminder PDF: the reminder itself, the full bill row
    (for project_id/total_amount/amount_paid), and the full client row
    (for address, on top of name/email/mobile)."""
    r = conn.execute("SELECT * FROM payment_reminders WHERE id=?", (rid,)).fetchone()
    if not r:
        return None, None, None
    bill = conn.execute("SELECT * FROM bills WHERE bill_id=?", (r["bill_id"],)).fetchone()
    if not bill:
        return r, None, None
    client = conn.execute("SELECT * FROM users WHERE user_id=?", (bill["user_id"],)).fetchone()
    return r, bill, client


def _build_reminder_pdf(config, reminder_row, bill_row, client_row):
    from utils.pdf_reminder import generate_payment_reminder_pdf

    reminder = dict(reminder_row)
    reminder["_today"] = today_str()
    bdir = bills_dir(client_row["first_name"], client_row["last_name"], client_row["user_id"])
    filename = f"reminder_{bill_row['bill_id']}_{reminder_row['id']}.pdf"
    filepath = os.path.join(bdir, filename)
    generate_payment_reminder_pdf(filepath, config, dict(bill_row), dict(client_row), reminder)
    return filepath


@bills_bp.route("/reminders/<int:rid>/pdf")
def download_reminder_pdf(rid):
    with get_db_connection() as conn:
        r, bill, client = _reminder_bill_client(conn, rid)
        if not r or not bill or not client:
            flash("Reminder, bill, or client not found.", "error")
            return redirect(url_for("bills.list_bills"))
        config = _load_config(conn)
        filepath = _build_reminder_pdf(config, r, bill, client)
    return send_file(filepath, as_attachment=True, download_name=os.path.basename(filepath))


@bills_bp.route("/reminders/<int:rid>/email/preview")
def email_reminder_preview(rid):
    from utils.email_utils import reminder_email_defaults, cc_address

    with get_db_connection() as conn:
        r, bill = _reminder_and_bill(conn, rid)
        if not r or not bill:
            return jsonify({"error": "Reminder or bill not found."}), 404
        config = _load_config(conn)

    reminder = dict(r)
    reminder["_today"] = today_str()
    client_name = f"{bill['first_name']} {bill['last_name']}"
    d = reminder_email_defaults(config, reminder, dict(bill), client_name)
    return jsonify({
        "to": bill["email"] or "",
        "cc": cc_address(config),
        "subject": d["subject"],
        "message": d["message"],
        "attachment_note": "A Payment Reminder PDF (with client & bill details, the amount due, and your Bank Details/UPI QR code) will be attached automatically.",
    })


@bills_bp.route("/reminders/<int:rid>/email", methods=["POST"])
def email_reminder(rid):
    from utils.email_utils import reminder_email, send_entity_email, EmailNotConfigured, EmailSendError

    recipient = request.form.get("email", "").strip()
    custom_cc = request.form.get("cc")
    custom_subject = request.form.get("subject", "").strip() or None
    custom_message = request.form.get("message", "").strip() or None
    with get_db_connection() as conn:
        r, bill_full, client_full = _reminder_bill_client(conn, rid)
        if not r or not bill_full or not client_full:
            flash("Reminder, bill, or client not found.", "error")
            return redirect(url_for("bills.list_bills"))
        config = _load_config(conn)
        pdf_path = _build_reminder_pdf(config, r, bill_full, client_full)

    reminder = dict(r)
    reminder["_today"] = today_str()
    bill = {"bill_id": bill_full["bill_id"], "first_name": client_full["first_name"], "last_name": client_full["last_name"]}
    client_name = f"{client_full['first_name']} {client_full['last_name']}"
    subject, body = reminder_email(config, reminder, bill, client_name, subject=custom_subject, message=custom_message)
    pdf_name = f"Payment_Reminder_{bill_full['bill_id']}.pdf"
    try:
        cc = send_entity_email(
            config, recipient, subject, body, attachment_path=pdf_path, attachment_name=pdf_name,
            cc_email=custom_cc, include_payment_qr=True,
        )
    except (EmailNotConfigured, EmailSendError) as e:
        flash(str(e), "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=r["bill_id"]))
    except Exception as e:
        flash(f"Something went wrong while sending: {e}", "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=r["bill_id"]))

    log_activity("email", entity_type="reminder", entity_id=str(rid),
                 description=f"Emailed payment reminder (with PDF) to {recipient}" + (f" (cc {cc})" if cc else "") + ".")
    flash(f"Reminder (with PDF attached) emailed to {recipient}" + (f" (cc'd {cc})" if cc else "") + ".", "success")
    return redirect(request.referrer or url_for("bills.detail_bill", bid=r["bill_id"]))


@bills_bp.route("/reminders/<int:rid>/whatsapp/preview")
def whatsapp_reminder_preview(rid):
    from utils.whatsapp_utils import reminder_caption_default

    with get_db_connection() as conn:
        r, bill = _reminder_and_bill(conn, rid)
        if not r or not bill:
            return jsonify({"error": "Reminder or bill not found."}), 404
        config = _load_config(conn)

    reminder = dict(r)
    reminder["_today"] = today_str()
    client_name = f"{bill['first_name']} {bill['last_name']}"
    return jsonify({
        "to": bill["mobile"] or "",
        "message": reminder_caption_default(config, reminder, dict(bill), client_name),
        "attachment_note": "A Payment Reminder PDF (client & bill details, amount due, Bank Details/UPI QR code) will be sent as a WhatsApp document.",
    })


@bills_bp.route("/reminders/<int:rid>/whatsapp", methods=["POST"])
def whatsapp_reminder(rid):
    from utils.whatsapp_utils import reminder_caption, send_whatsapp_file, WhatsAppNotConfigured, WhatsAppSendError

    to_number = request.form.get("number", "").strip()
    custom_message = request.form.get("message", "").strip() or None
    with get_db_connection() as conn:
        r, bill_full, client_full = _reminder_bill_client(conn, rid)
        if not r or not bill_full or not client_full:
            flash("Reminder, bill, or client not found.", "error")
            return redirect(url_for("bills.list_bills"))
        config = _load_config(conn)
        pdf_path = _build_reminder_pdf(config, r, bill_full, client_full)

    reminder = dict(r)
    reminder["_today"] = today_str()
    bill = {"bill_id": bill_full["bill_id"], "first_name": client_full["first_name"], "last_name": client_full["last_name"]}
    client_name = f"{client_full['first_name']} {client_full['last_name']}"
    caption = reminder_caption(config, reminder, bill, client_name, caption=custom_message)
    pdf_name = f"Payment_Reminder_{bill_full['bill_id']}.pdf"
    try:
        send_whatsapp_file(config, to_number, pdf_path, pdf_name, caption)
    except (WhatsAppNotConfigured, WhatsAppSendError) as e:
        flash(str(e), "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=r["bill_id"]))
    except Exception as e:
        flash(f"Something went wrong while sending: {e}", "error")
        return redirect(request.referrer or url_for("bills.detail_bill", bid=r["bill_id"]))

    log_activity("whatsapp", entity_type="reminder", entity_id=str(rid),
                 description=f"Sent payment reminder via WhatsApp to {to_number}.")
    flash(f"Reminder sent via WhatsApp to {to_number}.", "success")
    return redirect(request.referrer or url_for("bills.detail_bill", bid=r["bill_id"]))
