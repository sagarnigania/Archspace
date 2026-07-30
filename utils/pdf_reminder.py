"""
Generates a standalone Payment Reminder PDF - client details, the bill/
project it relates to, the amount due with the admin's note, and full
payment instructions (bank details + UPI QR) so the client can act on it
immediately, whether they received it by email, WhatsApp, or in person.
"""
from reportlab.lib.pagesizes import letter
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image

from utils.helpers import fmt_money, fmt_date
from utils.pdf_common import (
    BODY_STYLE, DOC_TITLE_STYLE, DOC_SUBTITLE_STYLE,
    INK, TINT, BORDER,
    signature_path, make_page_decorator, styled_table, section_heading,
    letterhead_header, bank_details_and_qr_block, NAME_STYLE, REG_STYLE,
)


def generate_payment_reminder_pdf(filename, config, bill, client, reminder):
    """
    bill: dict-like row from `bills` (needs bill_id, project_id, total_amount, amount_paid)
    client: dict-like row from `users` (needs first_name, last_name, address, mobile, email)
    reminder: dict-like row from `payment_reminders` (needs amount, due_date, note, _today for overdue check)
    """
    doc = SimpleDocTemplate(
        filename, pagesize=letter, leftMargin=40, rightMargin=40,
        topMargin=48, bottomMargin=90,
    )
    story = []

    story.append(letterhead_header(config, eyebrow="PAYMENT REMINDER"))
    story.append(Spacer(1, 22))

    today = reminder.get("_today", "")
    is_overdue = bool(reminder.get("due_date")) and reminder["due_date"] < today
    subtitle = f"Regarding Bill {bill.get('bill_id', '')}"
    if bill.get("project_id"):
        subtitle += f" &nbsp;·&nbsp; Project {bill['project_id']}"

    story.append(Paragraph("Payment Reminder", DOC_TITLE_STYLE))
    story.append(Paragraph(subtitle, DOC_SUBTITLE_STYLE))
    story.append(Spacer(1, 16))

    client_name = f"{client.get('first_name', '')} {client.get('last_name', '')}"
    info_rows = [
        ["Client", client_name],
        ["Address", client.get("address", "") or "-"],
        ["Phone", client.get("mobile", "") or "-"],
        ["Email", client.get("email", "") or "-"],
        ["Bill Reference", bill.get("bill_id", "")],
        ["Project Reference", bill.get("project_id") or "-"],
    ]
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

    story.extend(section_heading("Reminder Details"))
    due_label = f"{fmt_date(reminder.get('due_date', ''))}" + ("  (OVERDUE)" if is_overdue else "")
    details_content = [
        ["Description", "Amount (INR)"],
        [reminder.get("note") or f"Payment due against Bill {bill.get('bill_id', '')}", fmt_money(reminder.get("amount", 0))],
    ]
    story.append(styled_table(details_content, [332, 150], highlight_last=False))
    story.append(Spacer(1, 8))

    due_row = Table([["Due Date", due_label], ["Total Amount Due", fmt_money(reminder.get("amount", 0))]], colWidths=[160, 342])
    due_row.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (0, -1), TINT),
        ("FONTNAME", (0, 0), (0, -1), "Sans-Bold"),
        ("TEXTCOLOR", (0, 0), (0, 0), INK),
        ("TEXTCOLOR", (0, 1), (0, 1), (0.85, 0.15, 0.15) if is_overdue else INK),
        ("FONTNAME", (1, 0), (1, 0), "Sans"),
        ("FONTNAME", (1, 1), (1, 1), "Sans-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 10),
        ("FONTSIZE", (1, 1), (1, 1), 12),
        ("TEXTCOLOR", (1, 1), (1, 1), (0.85, 0.15, 0.15) if is_overdue else (0.02, 0.45, 0.35)),
        ("GRID", (0, 0), (-1, -1), 0.5, BORDER),
        ("PADDING", (0, 0), (-1, -1), 8),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    story.append(due_row)
    story.append(Spacer(1, 6))

    overall_balance = (bill.get("total_amount", 0) or 0) - (bill.get("amount_paid", 0) or 0)
    story.append(Paragraph(
        f"<i>Total outstanding on Bill {bill.get('bill_id', '')} (all reminders combined): {fmt_money(overall_balance)}</i>",
        BODY_STYLE,
    ))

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
        config, doc_title=f"Payment Reminder - {bill.get('bill_id', '')}"
    )
    doc.build(story, onFirstPage=draw_decorations, onLaterPages=draw_decorations)
