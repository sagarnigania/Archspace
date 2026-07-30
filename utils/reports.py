"""
Financial / GST report: one row per payment received, with the GST and
discount context of the bill/quotation it belongs to. Used by:
  - The admin-only GST panel on the Dashboard (summary + date filter)
  - The full Reports page (admin-only) with a detailed table
  - The Excel export (same rows, either place)

GST proration: a bill has one gst_rate/gst_amount for its whole total, but
payments against it can be partial. We prorate each payment's GST/net split
in proportion to the bill's own GST ratio (gst_amount / total_amount),
which is the standard way to split a partially-paid GST invoice.
"""


def get_financial_report_rows(conn, date_from=None, date_to=None, user_id=None):
    query = """
        SELECT p.payment_id, p.payment_date, p.amount AS amount_received, p.method,
               b.bill_id, b.bill_date, b.gst_rate, b.gst_amount AS bill_gst_amount,
               b.subtotal AS bill_subtotal, b.total_amount AS bill_total, b.is_final,
               u.user_id, u.first_name, u.last_name, u.mobile, u.email,
               q.quote_id, q.discount_type, q.discount_value, q.discount_amount,
               q.total_amount AS quote_total
        FROM payments p
        JOIN bills b ON p.bill_id = b.bill_id
        JOIN users u ON b.user_id = u.user_id
        LEFT JOIN quotations q ON b.quote_id = q.quote_id
        WHERE 1=1
    """
    params = []
    if date_from:
        query += " AND p.payment_date >= ?"
        params.append(date_from)
    if date_to:
        query += " AND p.payment_date <= ?"
        params.append(date_to)
    if user_id:
        query += " AND u.user_id = ?"
        params.append(user_id)
    query += " ORDER BY p.payment_date DESC, p.payment_id DESC"

    rows = []
    for r in conn.execute(query, params).fetchall():
        r = dict(r)
        bill_total = r["bill_total"] or 0
        bill_gst = r["bill_gst_amount"] or 0
        ratio = (bill_gst / bill_total) if bill_total > 0 else 0
        payment_gst = round(r["amount_received"] * ratio, 2)
        payment_net = round(r["amount_received"] - payment_gst, 2)
        r["client_name"] = f"{r['first_name']} {r['last_name']}"
        r["payment_gst"] = payment_gst
        r["payment_net"] = payment_net
        rows.append(r)
    return rows


def summarize_report(rows):
    total_received = round(sum(r["amount_received"] for r in rows), 2)
    total_gst = round(sum(r["payment_gst"] for r in rows), 2)
    total_net = round(sum(r["payment_net"] for r in rows), 2)
    # Sum discount once per distinct quotation touched in this range (a
    # quotation's discount shouldn't be double-counted across its payments).
    seen_quotes = {}
    for r in rows:
        if r["quote_id"]:
            seen_quotes[r["quote_id"]] = r["discount_amount"] or 0
    total_discount = round(sum(seen_quotes.values()), 2)
    return {
        "total_received": total_received,
        "total_gst": total_gst,
        "total_net": total_net,
        "total_discount": total_discount,
        "payment_count": len(rows),
        "quote_count": len(seen_quotes),
    }


def build_financial_report_xlsx(rows, summary, date_from="", date_to=""):
    import io
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = "Financial Report"

    label = " (all time)" if not (date_from or date_to) else f" ({date_from or '…'} to {date_to or '…'})"
    ws.merge_cells("A1:F1")
    ws["A1"] = f"Financial / GST Report{label}"
    ws["A1"].font = Font(bold=True, size=14, color="1E3A8A")

    ws.append([])
    summary_rows = [
        ("Total Amount Received", summary["total_received"]),
        ("Total GST Collected", summary["total_gst"]),
        ("Net Amount (excl. GST)", summary["total_net"]),
        ("Total Discount Given (across quotations in range)", summary["total_discount"]),
        ("Number of Payments", summary["payment_count"]),
    ]
    for label_text, value in summary_rows:
        ws.append([label_text, value])
        ws.cell(row=ws.max_row, column=1).font = Font(bold=True)
    ws.append([])

    headers = [
        "Payment Date", "Client Name", "Mobile", "Email", "Bill ID", "Bill Date",
        "Payment Method", "Amount Received", "GST Rate %", "GST Amount",
        "Net Amount (excl GST)", "Quotation ID", "Discount on Quotation", "Quotation Total",
    ]
    ws.append(headers)
    header_row_idx = ws.max_row
    for cell in ws[header_row_idx]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
        cell.alignment = Alignment(horizontal="center")

    for r in rows:
        ws.append([
            r["payment_date"], r["client_name"], r["mobile"] or "", r["email"] or "",
            r["bill_id"], r["bill_date"], r["method"] or "",
            r["amount_received"], r["gst_rate"] or 0, r["payment_gst"], r["payment_net"],
            r["quote_id"] or "", r["discount_amount"] or 0, r["quote_total"] or 0,
        ])

    widths = [13, 22, 14, 24, 16, 12, 14, 16, 11, 13, 18, 16, 18, 15]
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w

    for col in ("H", "J", "K", "M", "N"):
        for row in range(header_row_idx + 1, ws.max_row + 1):
            ws[f"{col}{row}"].number_format = "#,##0.00"

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


# --- Bills export (list of bills, not payment-level like the report above) ---

def get_bills_export_rows(conn, date_from=None, date_to=None):
    query = """
        SELECT b.*, u.first_name, u.last_name, u.mobile, u.email
        FROM bills b JOIN users u ON b.user_id = u.user_id
        WHERE 1=1
    """
    params = []
    if date_from:
        query += " AND b.bill_date >= ?"
        params.append(date_from)
    if date_to:
        query += " AND b.bill_date <= ?"
        params.append(date_to)
    query += " ORDER BY b.bill_date DESC, b.bill_id DESC"

    rows = []
    for r in conn.execute(query, params).fetchall():
        r = dict(r)
        r["client_name"] = f"{r['first_name']} {r['last_name']}"
        r["balance"] = (r["total_amount"] or 0) - (r["amount_paid"] or 0)
        rows.append(r)
    return rows


def build_bills_export_xlsx(rows, date_from="", date_to=""):
    import io
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = "Bills"

    label = " (all time)" if not (date_from or date_to) else f" ({date_from or '…'} to {date_to or '…'})"
    ws.merge_cells("A1:F1")
    ws["A1"] = f"Bills Export{label}"
    ws["A1"].font = Font(bold=True, size=14, color="1E3A8A")

    total_billed = round(sum(r["total_amount"] or 0 for r in rows), 2)
    total_paid = round(sum(r["amount_paid"] or 0 for r in rows), 2)
    total_balance = round(sum(r["balance"] for r in rows), 2)

    ws.append([])
    for label_text, value in [
        ("Total Billed", total_billed),
        ("Total Paid", total_paid),
        ("Total Outstanding", total_balance),
        ("Number of Bills", len(rows)),
    ]:
        ws.append([label_text, value])
        ws.cell(row=ws.max_row, column=1).font = Font(bold=True)
    ws.append([])

    headers = [
        "Bill ID", "Type", "Client", "Mobile", "Email", "Bill Date", "Due Date", "Status",
        "Subtotal", "GST Rate %", "GST Amount", "Total Amount", "Amount Paid", "Balance",
    ]
    ws.append(headers)
    header_row_idx = ws.max_row
    for cell in ws[header_row_idx]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
        cell.alignment = Alignment(horizontal="center")

    for r in rows:
        ws.append([
            r["bill_id"], ("Final GST Invoice" if r.get("is_final") else "Bill"),
            r["client_name"], r["mobile"] or "", r["email"] or "",
            r["bill_date"], r.get("due_date") or "", (r["status"] or "").capitalize(),
            r.get("subtotal") or 0, r.get("gst_rate") or 0, r.get("gst_amount") or 0,
            r["total_amount"] or 0, r["amount_paid"] or 0, r["balance"],
        ])

    widths = [16, 16, 22, 14, 24, 12, 12, 12, 13, 11, 13, 14, 13, 13]
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w

    for col in ("I", "K", "L", "M", "N"):
        for row in range(header_row_idx + 1, ws.max_row + 1):
            ws[f"{col}{row}"].number_format = "#,##0.00"

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf
