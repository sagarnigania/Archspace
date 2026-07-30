from reportlab.lib.pagesizes import letter
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image
from reportlab.lib import colors

from utils.helpers import fmt_money, fmt_date
from utils.pdf_common import (
    BODY_STYLE, TERMS_STYLE, NAME_STYLE, REG_STYLE, QR_CAPTION_STYLE,
    DOC_TITLE_STYLE, DOC_SUBTITLE_STYLE,
    INK, GOLD, GOLD_TINT, MUTED, BORDER, GOLD_HEX,
    logo_path, signature_path, qr_code_path, make_page_decorator, build_pricing_table, styled_table,
    amount_to_words_inr, section_heading, letterhead_header, bank_details_and_qr_block,
)
from utils.richtext import quill_html_to_pdf_markup


def _info_panel(title, lines, width=241):
    body = "<br/>".join(lines)
    content = [
        [Paragraph(f'<font color="{GOLD_HEX}"><b>{title.upper()}</b></font>', BODY_STYLE)],
        [Paragraph(body, BODY_STYLE)],
    ]
    from utils.pdf_common import TINT
    t = Table(content, colWidths=[width])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), TINT),
        ("BOX", (0, 0), (-1, -1), 0.75, BORDER),
        ("TOPPADDING", (0, 0), (-1, 0), 9),
        ("BOTTOMPADDING", (0, 0), (-1, 0), 2),
        ("TOPPADDING", (0, 1), (-1, 1), 2),
        ("BOTTOMPADDING", (0, 1), (-1, 1), 9),
        ("LEFTPADDING", (0, 0), (-1, -1), 12),
        ("RIGHTPADDING", (0, 0), (-1, -1), 12),
    ]))
    return t


def _summary_table(rows, emphasize_last=True):
    t = Table(rows, colWidths=[382, 150])
    style = [
        ("FONTNAME", (0, 0), (-1, -1), "Sans-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 9.5),
        ("TEXTCOLOR", (0, 0), (-1, -1), INK),
        ("ALIGN", (1, 0), (1, -1), "RIGHT"),
        ("PADDING", (0, 0), (-1, -1), 5),
    ]
    if emphasize_last and len(rows) > 1:
        style += [
            ("LINEABOVE", (0, -1), (-1, -1), 1, INK),
            ("BACKGROUND", (0, -1), (-1, -1), GOLD_TINT),
            ("FONTSIZE", (0, -1), (-1, -1), 11),
            ("TOPPADDING", (0, -1), (-1, -1), 7),
            ("BOTTOMPADDING", (0, -1), (-1, -1), 7),
        ]
    t.setStyle(TableStyle(style))
    return t


def generate_bill_pdf(filename, config, bill, client, bill_items, payments, is_final=False, quote=None, quote_pricing_items=None, show_quote_breakdown=False):
    """
    bill: dict-like row from `bills` table
    client: dict-like row from `users` table
    bill_items: list of [description, amount_str] - what's actually being billed on this document
    payments: list of dict-like rows from `payments` table (for a final bill, pass the
              consolidated payment history for the whole project)
    is_final: if True, this is the consolidated Final GST Tax Invoice - it reproduces the
              linked quotation's own pricing breakdown (Subtotal/Discount/GST/Total) rather
              than a plain item list, since GST/discount only really exist at quotation level.
    quote: dict-like row from `quotations` table, required when is_final or show_quote_breakdown
    quote_pricing_items: list of [description, amount_str] from the quotation, used for the
              breakdown table (falls back to bill_items if not supplied)
    show_quote_breakdown: if True (and this isn't already a final bill), this regular bill
              still represents the full/untouched quotation amount, so it shows the same
              itemised quotation pricing breakdown instead of a single generic line.
    """
    doc = SimpleDocTemplate(
        filename, pagesize=letter, leftMargin=40, rightMargin=40,
        topMargin=48, bottomMargin=115,
    )
    story = []

    eyebrow = "FINAL TAX INVOICE" if is_final else "BILL"
    story.append(letterhead_header(config, eyebrow=eyebrow))
    story.append(Spacer(1, 22))

    story.append(Paragraph(f"{'Final Tax Invoice' if is_final else 'Bill'} #{bill.get('bill_id', '')}", DOC_TITLE_STYLE))
    subtitle_bits = [f"Billed to <b>{client.get('first_name', '')} {client.get('last_name', '')}</b>"]
    if bill.get("project_id"):
        subtitle_bits.append(f"Project {bill.get('project_id')}")
    story.append(Paragraph(" &nbsp;·&nbsp; ".join(subtitle_bits), DOC_SUBTITLE_STYLE))
    story.append(Spacer(1, 16))

    balance_due = float(bill.get("total_amount", 0)) - float(bill.get("amount_paid", 0))

    # No due date on any bill, per firm policy - only bill date & status are shown.
    client_panel = _info_panel("Invoice To", [
        f"<b>{client.get('first_name', '')} {client.get('last_name', '')}</b>",
        client.get("address", "") or "",
        f"Phone: {client.get('mobile', '') or '-'}",
        f"Email: {client.get('email', '') or '-'}",
        f"Site: {client.get('site_location', '') or '-'}",
    ])
    bill_panel = _info_panel("Bill Info", [
        f"Bill #: <b>{bill.get('bill_id', '')}</b>",
        f"Project: {bill.get('project_id') or '-'}",
        f"Date: {fmt_date(bill.get('bill_date', ''))}",
        f"Status: <b>{bill.get('status', '').upper()}</b>",
    ])
    meta_table = Table([[client_panel, bill_panel]], colWidths=[251, 251], hAlign="LEFT")
    meta_table.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("PADDING", (0, 0), (-1, -1), 0)]))
    story.append(meta_table)

    if bill.get("description"):
        story.append(Spacer(1, 10))
        story.append(Paragraph(f"<b>Reference:</b> {bill['description']}", BODY_STYLE))

    if is_final or show_quote_breakdown:
        story.extend(section_heading("Bill Breakdown"))
        source_quote = quote or bill
        items_for_table = quote_pricing_items if quote_pricing_items else bill_items
        pricing_table = build_pricing_table(source_quote, items_for_table)
        story.append(pricing_table)
        amount_for_words = source_quote.get("total_amount", bill.get("total_amount", 0))
    else:
        # No "Bill Breakdown" / GST for progress bills - just what's being billed now.
        story.extend(section_heading("Billing Details"))
        content = [["Description", "Amount (INR)"]]
        for item in bill_items:
            content.append(item)
        content.append(["TOTAL AMOUNT", fmt_money(bill.get("total_amount", 0))])
        story.append(styled_table(content, [382, 150], highlight_last=True))
        amount_for_words = bill.get("total_amount", 0)

    story.append(Spacer(1, 5))
    story.append(Paragraph(f"<i>Amount in words: {amount_to_words_inr(amount_for_words)}</i>", BODY_STYLE))

    if payments:
        story.extend(section_heading(
            "Payment History",
            subtitle="Every payment recorded across this project" if is_final else None,
        ))
        pay_content = [["Date", "Method", "Reference", "Amount (INR)"]]
        for p in payments:
            pay_content.append([
                fmt_date(p["payment_date"]), p["method"] or "-",
                p["reference_note"] or "-", fmt_money(p["amount"]),
            ])
        story.append(styled_table(pay_content, [90, 110, 202, 130]))

    story.append(Spacer(1, 12))
    total_paid_to_date = sum(p["amount"] for p in payments) if payments else float(bill.get("amount_paid", 0))
    story.append(_summary_table([
        ["Total Paid to Date", fmt_money(total_paid_to_date)],
        ["Balance Due", fmt_money(balance_due)],
    ]))

    story.append(Spacer(1, 12))
    story.extend(bank_details_and_qr_block(config))

    raw_terms = config.get("bill_terms_conditions", "") or ""
    if raw_terms.strip():
        story.extend(section_heading("Terms &amp; Conditions"))
        story.append(Paragraph(quill_html_to_pdf_markup(raw_terms), TERMS_STYLE))

    story.append(Spacer(1, 18))
    sig_elements = []
    sig_file = signature_path(config.get("signature_ext", ""))
    if sig_file:
        try:
            sig_img = Image(sig_file, width=110, height=35)
            sig_img.hAlign = "CENTER"
            sig_elements.append(sig_img)
        except Exception:
            sig_elements.append(Spacer(1, 35))
    else:
        sig_elements.append(Spacer(1, 35))

    sig_elements.append(Paragraph(config.get("architect_name", "Authorized Signatory"), NAME_STYLE))
    sig_elements.append(Paragraph(f"Reg No: {config.get('architect_reg_id', '')}", REG_STYLE))

    sig_layout_table = Table([["", sig_elements]], colWidths=[372, 160])
    sig_layout_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
        ("ALIGN", (1, 0), (1, 0), "CENTER"),
        ("LINEABOVE", (1, 0), (1, 0), 0.75, BORDER),
        ("TOPPADDING", (1, 0), (1, 0), 6),
        ("PADDING", (0, 0), (-1, -1), 2),
    ]))
    story.append(sig_layout_table)

    draw_decorations = make_page_decorator(
        config, doc_title=("Final Tax Invoice " if is_final else "Bill ") + str(bill.get("bill_id", ""))
    )
    doc.build(story, onFirstPage=draw_decorations, onLaterPages=draw_decorations)


def generate_payment_receipt_pdf(filename, config, bill, client, payment, total_paid_to_date, balance_due):
    """
    A short standalone receipt for a single payment transaction, generated
    automatically every time a payment is recorded against a bill (so a bill
    that receives several installments ends up with one receipt per
    installment, in addition to the bill's own document).
    payment: dict-like row from the `payments` table
    """
    doc = SimpleDocTemplate(
        filename, pagesize=letter, leftMargin=40, rightMargin=40,
        topMargin=48, bottomMargin=90,
    )
    story = []

    story.append(letterhead_header(config, eyebrow="PAYMENT RECEIPT"))
    story.append(Spacer(1, 22))

    receipt_no = f"RCPT-{bill.get('bill_id', '')}-{payment.get('payment_id', '')}"
    project_bit = f" for Project {bill.get('project_id')}" if bill.get("project_id") else ""

    story.append(Paragraph(f"Receipt #{receipt_no.replace('RCPT-', '')}", DOC_TITLE_STYLE))
    story.append(Paragraph(
        f"Received {fmt_date(payment.get('payment_date', ''))} &nbsp;·&nbsp; "
        f"<b>Subject:</b> Payment received against Bill {bill.get('bill_id', '')}{project_bit}",
        DOC_SUBTITLE_STYLE,
    ))
    story.append(Spacer(1, 16))

    # --- Received From / Payment Info, as a proper bordered table rather than free text ---
    info_rows = [
        ["Received From", f"{client.get('first_name', '')} {client.get('last_name', '')}"],
        ["Address", client.get("address", "") or "-"],
        ["Phone", client.get("mobile", "") or "-"],
        ["Bill #", bill.get("bill_id", "")],
        ["Project", bill.get("project_id") or "-"],
        ["Payment Method", payment.get("method") or "-"],
        ["Reference / Note", payment.get("reference_note") or "-"],
    ]
    from utils.pdf_common import TINT
    info_table = Table(info_rows, colWidths=[160, 342])
    info_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (0, -1), TINT),
        ("FONTNAME", (0, 0), (0, -1), "Sans-Bold"),
        ("TEXTCOLOR", (0, 0), (0, -1), INK),
        ("FONTNAME", (1, 0), (1, -1), "Sans"),
        ("FONTSIZE", (0, 0), (-1, -1), 9.5),
        ("GRID", (0, 0), (-1, -1), 0.5, BORDER),
        ("PADDING", (0, 0), (-1, -1), 7),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story.append(info_table)
    story.append(Spacer(1, 16))

    # --- Payment Details, in the same Description / Amount table style used elsewhere ---
    story.extend(section_heading("Payment Details"))
    payment_desc = f"Payment received towards Bill {bill.get('bill_id', '')}"
    if payment.get("reference_note"):
        payment_desc += f" ({payment['reference_note']})"
    details_content = [
        ["Description", "Amount (INR)"],
        [payment_desc, fmt_money(payment.get("amount", 0))],
        ["Total Paid to Date (this bill)", fmt_money(total_paid_to_date)],
        ["Balance Due (this bill)", fmt_money(balance_due)],
    ]
    story.append(styled_table(details_content, [332, 150], highlight_last=True))
    story.append(Spacer(1, 5))
    story.append(Paragraph(f"<i>Amount in words: {amount_to_words_inr(payment.get('amount', 0))}</i>", BODY_STYLE))

    story.append(Spacer(1, 20))
    story.extend(bank_details_and_qr_block(config))

    story.append(Spacer(1, 18))
    sig_elements = []
    sig_file = signature_path(config.get("signature_ext", ""))
    if sig_file:
        try:
            sig_img = Image(sig_file, width=110, height=35)
            sig_img.hAlign = "CENTER"
            sig_elements.append(sig_img)
        except Exception:
            sig_elements.append(Spacer(1, 35))
    else:
        sig_elements.append(Spacer(1, 35))
    sig_elements.append(Paragraph(config.get("architect_name", "Authorized Signatory"), NAME_STYLE))
    sig_elements.append(Paragraph(f"Reg No: {config.get('architect_reg_id', '')}", REG_STYLE))

    sig_layout_table = Table([["", sig_elements]], colWidths=[332, 160])
    sig_layout_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
        ("ALIGN", (1, 0), (1, 0), "CENTER"),
        ("LINEABOVE", (1, 0), (1, 0), 0.75, BORDER),
        ("TOPPADDING", (1, 0), (1, 0), 6),
        ("PADDING", (0, 0), (-1, -1), 2),
    ]))
    story.append(sig_layout_table)

    draw_decorations = make_page_decorator(
        config, doc_title=f"Receipt for {bill.get('bill_id', '')}"
    )
    doc.build(story, onFirstPage=draw_decorations, onLaterPages=draw_decorations)
