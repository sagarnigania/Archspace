from reportlab.lib.pagesizes import letter
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image
from reportlab.lib import colors

from utils.helpers import fmt_money, fmt_date
from utils.pdf_common import (
    SECTION_HEADING, BODY_STYLE, TERMS_STYLE, NAME_STYLE, REG_STYLE, QR_CAPTION_STYLE,
    DOC_TITLE_STYLE, DOC_SUBTITLE_STYLE,
    INK, BRAND, GOLD, MUTED, BORDER, TINT, GOLD_HEX,
    logo_path, signature_path, qr_code_path, make_page_decorator, build_pricing_table, amount_to_words_inr,
    section_heading, letterhead_header, bank_details_and_qr_block,
)
from utils.richtext import quill_html_to_pdf_markup


def _info_panel(title, lines):
    """A bordered, tinted mini-card used for the Client / Quotation Info
    blocks - a small but consistent 'premium' touch over plain paragraphs."""
    body = "<br/>".join(lines)
    content = [
        [Paragraph(f'<font color="{GOLD_HEX}"><b>{title.upper()}</b></font>', BODY_STYLE)],
        [Paragraph(body, BODY_STYLE)],
    ]
    t = Table(content, colWidths=[241])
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


def generate_quotation_pdf(filename, config, quote, specs_list, pricing_items):
    """
    quote: dict-like row from `quotations` table (already merged with client info)
    specs_list: list of [label, value]
    pricing_items: list of [description, amount_str]
    """
    doc = SimpleDocTemplate(
        filename, pagesize=letter, leftMargin=40, rightMargin=40,
        topMargin=48, bottomMargin=115,
    )
    story = []

    story.append(letterhead_header(config, eyebrow="QUOTATION"))
    story.append(Spacer(1, 22))

    story.append(Paragraph(f"Quotation #{quote.get('quote_id', '')}", DOC_TITLE_STYLE))
    story.append(Paragraph(
        f"Prepared for <b>{quote.get('client_name', '')}</b>"
        + (f" &nbsp;·&nbsp; {quote.get('client_site')}" if quote.get("client_site") else ""),
        DOC_SUBTITLE_STYLE,
    ))
    story.append(Spacer(1, 16))

    client_panel = _info_panel("Client", [
        f"<b>{quote.get('client_name', '')}</b>",
        quote.get("client_address", "") or "",
        f"Phone: {quote.get('client_phone', '') or '-'}",
        f"Email: {quote.get('client_email', '') or '-'}",
        f"Site: {quote.get('client_site', '') or '-'}",
    ])
    quote_panel = _info_panel("Quotation Details", [
        f"Quote #: <b>{quote.get('quote_id', '')}</b>",
        f"Date Issued: {fmt_date(quote.get('quote_date', ''))}",
        f"Valid Until: {fmt_date(quote.get('valid_until', ''))}",
        f"Status: <b>{(quote.get('status') or '').upper()}</b>",
    ])
    meta_table = Table([[client_panel, quote_panel]], colWidths=[251, 251], hAlign="LEFT")
    meta_table.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("PADDING", (0, 0), (-1, -1), 0)]))
    story.append(meta_table)

    if specs_list:
        story.extend(section_heading("Project Requirements"))
        grid_data = []
        for i in range(0, len(specs_list), 2):
            row = [specs_list[i][0], specs_list[i][1]]
            if i + 1 < len(specs_list):
                row.extend([specs_list[i + 1][0], specs_list[i + 1][1]])
            else:
                row.extend(["", ""])
            grid_data.append(row)

        specs_table = Table(grid_data, colWidths=[130, 136, 130, 136])
        specs_table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (0, -1), TINT),
            ("BACKGROUND", (2, 0), (2, -1), TINT),
            ("FONTNAME", (0, 0), (0, -1), "Sans-Bold"),
            ("FONTNAME", (2, 0), (2, -1), "Sans-Bold"),
            ("TEXTCOLOR", (0, 0), (0, -1), INK),
            ("TEXTCOLOR", (2, 0), (2, -1), INK),
            ("FONTNAME", (1, 0), (1, -1), "Sans"),
            ("FONTNAME", (3, 0), (3, -1), "Sans"),
            ("FONTSIZE", (0, 0), (-1, -1), 9),
            ("GRID", (0, 0), (-1, -1), 0.5, BORDER),
            ("PADDING", (0, 0), (-1, -1), 6),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ]))
        story.append(specs_table)

    story.extend(section_heading("Pricing Breakdown"))
    pricing_table = build_pricing_table(quote, pricing_items)
    story.append(pricing_table)
    story.append(Spacer(1, 5))
    story.append(Paragraph(f"<i>Amount in words: {amount_to_words_inr(quote.get('total_amount', 0))}</i>", BODY_STYLE))

    story.append(Spacer(1, 12))
    story.extend(bank_details_and_qr_block(config))

    raw_terms = config.get("terms_conditions", "") or ""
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

    draw_decorations = make_page_decorator(config, doc_title=f"Quotation {quote.get('quote_id', '')}")
    doc.build(story, onFirstPage=draw_decorations, onLaterPages=draw_decorations)
