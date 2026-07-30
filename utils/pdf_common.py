import os
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT, TA_CENTER
from reportlab.platypus import Paragraph, Table, TableStyle, HRFlowable, Spacer, Image
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

from config import ASSETS_FOLDER, BASE_DIR
from utils.helpers import fmt_money

# ---------------------------------------------------------------------------
# Premium palette - a deep navy ink paired with a muted brass/gold accent,
# used consistently across quotations, bills and receipts.
# ---------------------------------------------------------------------------
INK = colors.HexColor("#1B2340")       # near-black navy - headings, totals
BRAND = colors.HexColor("#2E4C94")     # primary accent - table headers, rules
GOLD = colors.HexColor("#B08D57")      # muted brass - hairlines, highlights
MUTED = colors.HexColor("#64748B")     # secondary text
BORDER = colors.HexColor("#E2E8F0")    # table gridlines
TINT = colors.HexColor("#F7F9FC")      # zebra / highlight background
GOLD_TINT = colors.HexColor("#FBF6EC") # total-row highlight
SUCCESS = colors.HexColor("#1E7F5C")

# Plain hex strings (for inline <font color="..."> markup in Paragraph text,
# which needs a string, not a reportlab Color object)
INK_HEX = "#1B2340"
BRAND_HEX = "#2E4C94"
GOLD_HEX = "#B08D57"
MUTED_HEX = "#64748B"

FONT_DIR = os.path.join(BASE_DIR, "assets", "fonts")

_FONTS_REGISTERED = False


def _register_fonts():
    global _FONTS_REGISTERED
    if _FONTS_REGISTERED:
        return
    try:
        pdfmetrics.registerFont(TTFont("Lora", os.path.join(FONT_DIR, "Lora-Regular.ttf")))
        pdfmetrics.registerFont(TTFont("Lora-Bold", os.path.join(FONT_DIR, "Lora-Bold.ttf")))
        pdfmetrics.registerFont(TTFont("Lora-Italic", os.path.join(FONT_DIR, "Lora-Italic.ttf")))
        pdfmetrics.registerFont(TTFont("Sans", os.path.join(FONT_DIR, "InstrumentSans-Regular.ttf")))
        pdfmetrics.registerFont(TTFont("Sans-Bold", os.path.join(FONT_DIR, "InstrumentSans-Bold.ttf")))
        pdfmetrics.registerFont(TTFont("Sans-Italic", os.path.join(FONT_DIR, "InstrumentSans-Italic.ttf")))

        # Without this, ReportLab has no way to know "Sans-Bold" is the bold
        # variant of "Sans" - so <b>/<i> tags inside Paragraph markup (used
        # for the rich-text Terms & Conditions) would silently have no visual
        # effect at all, even though the tag is "recognized". No bold-italic
        # TTF is bundled, so bold-italic falls back to plain bold - better
        # than an unstyled font swap.
        pdfmetrics.registerFontFamily(
            "Sans", normal="Sans", bold="Sans-Bold", italic="Sans-Italic", boldItalic="Sans-Bold",
        )
        pdfmetrics.registerFontFamily(
            "Lora", normal="Lora", bold="Lora-Bold", italic="Lora-Italic", boldItalic="Lora-Bold",
        )
        _FONTS_REGISTERED = True
    except Exception:
        # Fall back silently to base-14 fonts if the TTFs are ever missing.
        _FONTS_REGISTERED = False


_register_fonts()

_DISPLAY_FONT = "Lora-Bold" if _FONTS_REGISTERED else "Helvetica-Bold"
_DISPLAY_FONT_R = "Lora" if _FONTS_REGISTERED else "Helvetica"
_BODY_FONT = "Sans" if _FONTS_REGISTERED else "Helvetica"
_BODY_FONT_B = "Sans-Bold" if _FONTS_REGISTERED else "Helvetica-Bold"
_BODY_FONT_I = "Sans-Italic" if _FONTS_REGISTERED else "Helvetica-Oblique"

DOC_TITLE_FONT = _DISPLAY_FONT
BODY_FONT = _BODY_FONT
BODY_FONT_BOLD = _BODY_FONT_B

SECTION_HEADING = ParagraphStyle(
    "SectionHeading", fontName=_DISPLAY_FONT, fontSize=12.5,
    spaceBefore=14, spaceAfter=2, textColor=INK, alignment=TA_LEFT,
)
BODY_STYLE = ParagraphStyle("Body", fontName=_BODY_FONT, fontSize=9, leading=13.5, textColor=colors.HexColor("#2D3748"))
BODY_BOLD_STYLE = ParagraphStyle("BodyBold", fontName=_BODY_FONT_B, fontSize=9, leading=13.5, textColor=INK)
TERMS_STYLE = ParagraphStyle(
    "TermsBody", fontName=_BODY_FONT, fontSize=8, leading=12.5, textColor=MUTED,
)
NAME_STYLE = ParagraphStyle("SigName", fontName=_BODY_FONT_B, fontSize=9.5, alignment=TA_CENTER, textColor=INK)
REG_STYLE = ParagraphStyle("SigReg", fontName=_BODY_FONT, fontSize=8, alignment=TA_CENTER, textColor=MUTED)
QR_CAPTION_STYLE = ParagraphStyle("QrCaption", fontName=_BODY_FONT, fontSize=9, alignment=TA_LEFT, textColor=INK, spaceBefore=6, leading=13)


def bank_details_and_qr_block(config):
    """Bank details, then - on its own line below, left-aligned and sized
    to actually be scannable - the UPI QR code with a bold UPI ID caption,
    if one has been uploaded. Shared by quotations, bills, final invoices,
    and payment receipts so payment info looks consistent everywhere."""
    flowables = [Paragraph(
        f"<b>Bank Details:</b> {config.get('bank_details', '')} &nbsp;|&nbsp; Branch: {config.get('bank_branch', '')}",
        BODY_STYLE,
    )]

    qr_file = qr_code_path(config.get("upi_qr_ext", ""))
    if qr_file:
        try:
            qr_img = Image(qr_file, width=130, height=130)
            qr_img.hAlign = "LEFT"
            flowables.append(Spacer(1, 8))
            flowables.append(qr_img)
            upi_id = (config.get("upi_id") or "").strip()
            caption = "Scan to Pay via UPI"
            if upi_id:
                caption += f"<br/>UPI ID: <b>{upi_id}</b>"
            flowables.append(Paragraph(caption, QR_CAPTION_STYLE))
        except Exception:
            pass

    return flowables
FOOTER_STYLE = ParagraphStyle(
    "FooterStyle", fontName=_BODY_FONT, fontSize=7.7, leading=11.5, alignment=TA_LEFT, textColor=MUTED,
)
DOC_TITLE_STYLE = ParagraphStyle(
    "DocTitle", fontName=_DISPLAY_FONT, fontSize=22, leading=24, textColor=INK, alignment=TA_LEFT,
)
DOC_SUBTITLE_STYLE = ParagraphStyle(
    "DocSubtitle", fontName=_BODY_FONT, fontSize=9, leading=13, textColor=MUTED, alignment=TA_LEFT,
)
COMPANY_NAME_STYLE = ParagraphStyle(
    "CompanyName", fontName=_DISPLAY_FONT, fontSize=15, leading=18, textColor=INK,
)
COMPANY_TAG_STYLE = ParagraphStyle(
    "CompanyTag", fontName=_BODY_FONT, fontSize=8.5, leading=12, textColor=MUTED,
)


def section_heading(text, subtitle=None):
    """A titled section heading with a thin gold accent rule underneath -
    the recurring visual signature used across every generated document.
    Returns a list of flowables - extend() it into the story."""
    flowables = [Paragraph(text, SECTION_HEADING)]
    if subtitle:
        flowables.append(Paragraph(subtitle, ParagraphStyle(
            "SectionSub", fontName=_BODY_FONT, fontSize=8, textColor=MUTED, spaceAfter=3,
        )))
    flowables.append(HRFlowable(width="100%", thickness=1.1, color=GOLD, spaceBefore=3, spaceAfter=8, lineCap="round"))
    return flowables


def logo_path(logo_ext):
    if not logo_ext:
        return None
    path = os.path.join(ASSETS_FOLDER, f"logo.{logo_ext}")
    return path if os.path.exists(path) else None


def signature_path(signature_ext):
    if not signature_ext:
        return None
    path = os.path.join(ASSETS_FOLDER, f"signature.{signature_ext}")
    return path if os.path.exists(path) else None


def qr_code_path(qr_ext):
    if not qr_ext:
        return None
    path = os.path.join(ASSETS_FOLDER, f"upi_qr.{qr_ext}")
    return path if os.path.exists(path) else None


def letterhead_header(config, eyebrow=None):
    """A premium two-column letterhead: logo/company identity on the left,
    a document eyebrow label (e.g. 'QUOTATION') on the right. Returns a
    single flowable (a Table) to append to the story."""
    logo_file = logo_path(config.get("logo_ext", ""))
    left_cell = []
    if logo_file:
        try:
            img = Image(logo_file, width=118, height=40)
            img.hAlign = "LEFT"
            left_cell.append(img)
        except Exception:
            left_cell = []
    if not left_cell:
        # No logo uploaded - fall back to showing the company name as text
        # so the letterhead isn't blank.
        left_cell.append(Paragraph(config.get("company_name", "ArchSpace"), COMPANY_NAME_STYLE))

    right_cell = []
    if eyebrow:
        right_cell.append(Paragraph(
            eyebrow,
            ParagraphStyle("Eyebrow", fontName=_BODY_FONT_B, fontSize=10, textColor=GOLD,
                           alignment=2, spaceAfter=2),
        ))

    header_table = Table([[left_cell, right_cell]], colWidths=[330, 202])
    header_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ALIGN", (1, 0), (1, 0), "RIGHT"),
        ("PADDING", (0, 0), (-1, -1), 0),
    ]))
    return header_table


def make_page_decorator(config, doc_title=None):
    """Returns a callback that draws a letterhead accent bar, background
    watermark, and a refined footer with a gold hairline on every page."""

    comp_address = config.get("company_address", "")
    comp_phone = config.get("company_phone", "")
    comp_email = config.get("company_email", "")
    comp_gstin = config.get("company_gstin", "")
    comp_name = config.get("company_name", "ArchSpace")
    logo_file = logo_path(config.get("logo_ext", ""))

    def draw(canvas, document):
        canvas.saveState()
        width, height = letter

        # Slim brand-colored accent bar across the very top of the page.
        canvas.setFillColor(INK)
        canvas.rect(0, height - 6, width, 6, fill=1, stroke=0)
        canvas.setFillColor(GOLD)
        canvas.rect(0, height - 6, width * 0.22, 6, fill=1, stroke=0)

        if logo_file:
            try:
                canvas.saveState()
                canvas.setFillAlpha(0.045)
                canvas.translate(width / 2.0, height / 2.0)
                canvas.rotate(35)
                canvas.drawImage(logo_file, -200, -65, width=400, height=130, mask="auto")
                canvas.restoreState()
            except Exception:
                pass

        margin = 40
        canvas.setStrokeColor(GOLD)
        canvas.setLineWidth(1)
        canvas.line(margin, 56, width - margin, 56)

        p1 = Paragraph(f"<b>{comp_name}</b> &nbsp;|&nbsp; {comp_address}", FOOTER_STYLE)
        p1.wrapOn(canvas, width - 80, 20)
        p1.drawOn(canvas, margin, 38)

        p2 = Paragraph(
            f"Phone: {comp_phone} &nbsp;|&nbsp; Email: {comp_email} &nbsp;|&nbsp; GSTIN: {comp_gstin}",
            FOOTER_STYLE,
        )
        p2.wrapOn(canvas, width - 80, 20)
        p2.drawOn(canvas, margin, 24)

        canvas.setFont(_BODY_FONT_B if _FONTS_REGISTERED else "Helvetica-Bold", 7.5)
        canvas.setFillColor(MUTED)
        canvas.drawRightString(width - margin, 30, f"Page {canvas.getPageNumber()}")

        if doc_title:
            canvas.setFont(_BODY_FONT_B if _FONTS_REGISTERED else "Helvetica-Bold", 8)
            canvas.setFillColor(GOLD)
            canvas.drawRightString(width - margin, height - 22, doc_title.upper())
        canvas.restoreState()

    return draw


def build_pricing_table(quote, pricing_items):
    """Builds the same Description/Price(INR) breakdown table used on
    quotation PDFs (Items -> Items Total -> Discount -> Subtotal -> GST ->
    TOTAL AMOUNT). Shared so a Final GST Bill can reproduce the exact same
    quotation pricing breakdown.
    quote: dict-like with subtotal/discount_type/discount_value/discount_amount/
           gst_rate/gst_amount/gst_inclusive/total_amount
    pricing_items: list of [description, amount_str]
    """
    pricing_table_content = [["Description", "Price (INR)"]]
    for item in pricing_items:
        pricing_table_content.append(item)
    n_items = len(pricing_table_content) - 1
    discount_amount = quote.get("discount_amount") or 0
    items_total = (quote.get("subtotal", 0) or 0) + discount_amount
    pricing_table_content.append(
        ["Items Total" if discount_amount else "Subtotal",
         fmt_money(items_total if discount_amount else quote.get("subtotal", 0))]
    )
    if discount_amount:
        label = "Discount"
        if quote.get("discount_type") == "percent":
            label = f"Discount ({quote.get('discount_value', 0)}%)"
        pricing_table_content.append([label, f"- {fmt_money(discount_amount)}"])
        pricing_table_content.append(["Subtotal", fmt_money(quote.get("subtotal", 0))])
    gst_label = f"GST ({quote.get('gst_rate', 0)}%)"
    if quote.get("gst_inclusive"):
        gst_label += " (included in total)"
    pricing_table_content.append([gst_label, fmt_money(quote.get("gst_amount", 0))])
    pricing_table_content.append(["TOTAL AMOUNT", fmt_money(quote.get("total_amount", 0))])

    pricing_table = Table(pricing_table_content, colWidths=[382, 150])
    style = [
        ("BACKGROUND", (0, 0), (1, 0), INK),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), _BODY_FONT_B),
        ("FONTSIZE", (0, 0), (-1, -1), 9.5),
        ("TOPPADDING", (0, 0), (-1, 0), 8),
        ("BOTTOMPADDING", (0, 0), (-1, 0), 8),
        ("FONTNAME", (0, 1), (-1, -1), _BODY_FONT),
        ("TEXTCOLOR", (0, 1), (-1, -1), colors.HexColor("#2D3748")),
        ("LINEBELOW", (0, 0), (-1, -2), 0.5, BORDER),
        ("LINEABOVE", (0, -3), (-1, -1), 1, INK),
        ("FONTNAME", (0, -3), (-1, -1), _BODY_FONT_B),
        ("BACKGROUND", (0, -1), (-1, -1), GOLD_TINT),
        ("TEXTCOLOR", (0, -1), (-1, -1), INK),
        ("FONTSIZE", (0, -1), (-1, -1), 10.5),
        ("PADDING", (0, 0), (-1, -1), 7),
        ("ALIGN", (1, 0), (1, -1), "RIGHT"),
    ]
    # Zebra-stripe the item rows for readability on longer quotations.
    if n_items > 1:
        for i in range(1, n_items + 1):
            if i % 2 == 0:
                style.append(("BACKGROUND", (0, i), (-1, i), TINT))
    pricing_table.setStyle(TableStyle(style))
    return pricing_table


def styled_table(content, col_widths, header=True, highlight_last=False):
    """A general-purpose bordered table matching the document's visual
    language, for simpler description/amount lists (progress bills, payment
    history, receipts) that don't need the full quotation pricing treatment."""
    t = Table(content, colWidths=col_widths)
    style = [
        ("FONTNAME", (0, 0), (-1, -1), _BODY_FONT),
        ("FONTSIZE", (0, 0), (-1, -1), 9),
        ("GRID", (0, 0), (-1, -1), 0.5, BORDER),
        ("PADDING", (0, 0), (-1, -1), 7),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]
    if header:
        style += [
            ("BACKGROUND", (0, 0), (-1, 0), INK),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), _BODY_FONT_B),
        ]
    if highlight_last:
        style += [
            ("LINEABOVE", (0, -1), (-1, -1), 1, INK),
            ("FONTNAME", (0, -1), (-1, -1), _BODY_FONT_B),
            ("BACKGROUND", (0, -1), (-1, -1), GOLD_TINT),
            ("TEXTCOLOR", (0, -1), (-1, -1), INK),
        ]
    t.setStyle(TableStyle(style))
    return t


_ONES = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen",
]
_TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"]


def _two_digit_words(n):
    if n < 20:
        return _ONES[n]
    return _TENS[n // 10] + (f" {_ONES[n % 10]}" if n % 10 else "")


def _upto_three_digit_words(n):
    if n >= 100:
        rest = n % 100
        return f"{_ONES[n // 100]} Hundred" + (f" {_two_digit_words(rest)}" if rest else "")
    return _two_digit_words(n)


def _number_to_words_indian(n):
    if n == 0:
        return "Zero"
    parts = []
    crore, n = divmod(n, 10000000)
    lakh, n = divmod(n, 100000)
    thousand, n = divmod(n, 1000)
    hundred = n
    if crore:
        parts.append(f"{_upto_three_digit_words(crore)} Crore")
    if lakh:
        parts.append(f"{_upto_three_digit_words(lakh)} Lakh")
    if thousand:
        parts.append(f"{_upto_three_digit_words(thousand)} Thousand")
    if hundred:
        parts.append(_upto_three_digit_words(hundred))
    return " ".join(parts)


def amount_to_words_inr(amount):
    """e.g. 47500.50 -> 'Rupees Forty Seven Thousand Five Hundred and Fifty Paise Only'"""
    amount = round(float(amount or 0), 2)
    rupees = int(amount)
    paise = int(round((amount - rupees) * 100))
    if paise:
        return f"Rupees {_number_to_words_indian(rupees)} and {_number_to_words_indian(paise)} Paise Only"
    return f"Rupees {_number_to_words_indian(rupees)} Only"
