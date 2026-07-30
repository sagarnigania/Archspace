"""
Outbound email for Quotations, Bills/Invoices, Payment Receipts, and Project
Files (drawings, site photos, etc). Uses the SMTP settings stored in
system_config (Settings -> Email, admin-only). The firm's own email
(company_email) is always CC'd so the architect has a copy of everything
sent to a client.

Design notes / bugfixes:
  - Every failure mode raises a clear EmailSendError / EmailNotConfigured
    with a human-readable message - nothing fails silently. In particular,
    if the file you're trying to attach is missing on disk, this now raises
    an error instead of quietly sending the email without it (which used to
    look like "it worked" but the client never got the PDF).
  - Messages are built with the classic email.mime classes (not
    EmailMessage's shortcuts) so we can properly nest: mixed (attachment) >
    related (inline logo) > alternative (plain/html). This lets the HTML
    template reference the firm's logo as an inline image (cid:logo) that
    renders directly in the email body, not just in the attached PDF.
"""
import mimetypes
import os
import smtplib
from email.mime.application import MIMEApplication
from email.mime.image import MIMEImage
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

from config import ASSETS_FOLDER


def get_smtp_settings(config):
    return {
        "host": (config.get("smtp_host") or "").strip(),
        "port": int(config.get("smtp_port") or 587),
        "username": (config.get("smtp_username") or "").strip(),
        "password": config.get("smtp_password") or "",
        "use_tls": (config.get("smtp_use_tls", "1") == "1"),
        "from_email": (config.get("smtp_from_email") or config.get("company_email") or "").strip(),
        "from_name": config.get("company_name") or "ArchSpace",
    }


def is_email_configured(config):
    s = get_smtp_settings(config)
    return bool(s["host"] and s["username"] and s["password"] and s["from_email"])


def cc_address(config):
    """The architect/firm's own address - always CC'd on outgoing mail."""
    return (config.get("company_email") or "").strip()


def _logo_path(config):
    """Emails use their own dedicated logo (Settings -> Email & WhatsApp) if
    one has been uploaded, since it's often a simplified/lighter version
    suited to inline email display. Falls back to the main company logo
    (used on PDFs) so nothing breaks for anyone who set that up already but
    hasn't uploaded a separate email logo yet."""
    email_ext = (config.get("email_logo_ext") or "").strip()
    if email_ext:
        path = os.path.join(ASSETS_FOLDER, f"email_logo.{email_ext}")
        if os.path.exists(path):
            return path
    ext = (config.get("logo_ext") or "").strip()
    if not ext:
        return None
    path = os.path.join(ASSETS_FOLDER, f"logo.{ext}")
    return path if os.path.exists(path) else None


def _qr_path(config):
    ext = (config.get("upi_qr_ext") or "").strip()
    if not ext:
        return None
    path = os.path.join(ASSETS_FOLDER, f"upi_qr.{ext}")
    return path if os.path.exists(path) else None


class EmailNotConfigured(RuntimeError):
    pass


class EmailSendError(RuntimeError):
    pass


def send_entity_email(config, to_email, subject, html_body, attachment_path=None,
                       attachment_name=None, cc=True, cc_email=None, include_payment_qr=False):
    """cc_email: explicit override from the send-preview modal.
       - None      -> auto-compute (the firm's own company_email), the old default behavior.
       - ""        -> the person cleared the Cc field in the modal: send with no Cc at all.
       - "x@y.com" -> use exactly that address.
       `cc` (bool) is the legacy switch used by callers that never expose a Cc field (e.g. test email).
       `include_payment_qr`: embeds the UPI QR code inline (cid:upiqrcode) so
       render_email's payment_info block can reference it directly in the
       email body - used for payment reminders, which have no PDF attachment
       of their own to show the QR code on."""
    if not is_email_configured(config):
        raise EmailNotConfigured(
            "Email isn't set up yet. An administrator can add SMTP details under Settings -> Email."
        )
    to_email = (to_email or "").strip()
    if not to_email:
        raise EmailSendError("No recipient email address was given.")

    # Fail loudly (not silently) if we were asked to attach a file that
    # isn't actually there - a "successful" send with a missing attachment
    # is worse than a clear error, since the client just never gets it.
    if attachment_path and not os.path.exists(attachment_path):
        raise EmailSendError(
            f"The file to attach ({attachment_name or os.path.basename(attachment_path)}) "
            f"is missing on disk. Try regenerating the PDF first, then send again."
        )

    settings = get_smtp_settings(config)
    if cc_email is not None:
        cc_email = cc_email.strip()
    else:
        cc_email = cc_address(config) if cc else ""
    if cc_email and cc_email.lower() == to_email.lower():
        cc_email = ""

    # mixed (attachment) > related (inline logo/QR) > alternative (plain/html)
    msg_root = MIMEMultipart("mixed")
    msg_root["Subject"] = subject
    msg_root["From"] = f"{settings['from_name']} <{settings['from_email']}>"
    msg_root["To"] = to_email
    if cc_email:
        msg_root["Cc"] = cc_email

    msg_related = MIMEMultipart("related")
    msg_alt = MIMEMultipart("alternative")
    msg_alt.attach(MIMEText("This email contains HTML content. Please view it in an HTML-capable email client.", "plain"))
    msg_alt.attach(MIMEText(html_body, "html"))
    msg_related.attach(msg_alt)

    logo_path = _logo_path(config)
    if logo_path:
        try:
            with open(logo_path, "rb") as f:
                img = MIMEImage(f.read())
            img.add_header("Content-ID", "<companylogo>")
            img.add_header("Content-Disposition", "inline", filename=os.path.basename(logo_path))
            msg_related.attach(img)
        except Exception:
            pass  # a broken logo file should never block the email itself

    if include_payment_qr:
        qr_path = _qr_path(config)
        if qr_path:
            try:
                with open(qr_path, "rb") as f:
                    qr_img = MIMEImage(f.read())
                qr_img.add_header("Content-ID", "<upiqrcode>")
                qr_img.add_header("Content-Disposition", "inline", filename=os.path.basename(qr_path))
                msg_related.attach(qr_img)
            except Exception:
                pass  # a broken QR file should never block the email itself

    msg_root.attach(msg_related)

    if attachment_path:
        with open(attachment_path, "rb") as f:
            data = f.read()
        guessed_type, _ = mimetypes.guess_type(attachment_name or attachment_path)
        subtype = (guessed_type.split("/", 1)[1] if guessed_type else "octet-stream")
        part = MIMEApplication(data, _subtype=subtype)
        part.add_header(
            "Content-Disposition", "attachment",
            filename=attachment_name or os.path.basename(attachment_path),
        )
        msg_root.attach(part)

    recipients = [to_email] + ([cc_email] if cc_email else [])

    try:
        with smtplib.SMTP(settings["host"], settings["port"], timeout=25) as server:
            server.ehlo()
            if settings["use_tls"]:
                server.starttls()
                server.ehlo()
            if settings["username"]:
                server.login(settings["username"], settings["password"])
            server.sendmail(settings["from_email"], recipients, msg_root.as_string())
    except smtplib.SMTPAuthenticationError as e:
        raise EmailSendError(
            "SMTP login was rejected. Double-check the username/password in Settings -> Email "
            "(for Gmail, this must be an App Password, not your normal password)."
        ) from e
    except smtplib.SMTPSenderRefused as e:
        raise EmailSendError(
            f"The mail server rejected the sender address ({settings['from_email']}). "
            f"Many providers (incl. Gmail) require the 'From' address to exactly match the "
            f"SMTP account you're logged in as. Check the 'From Email' field in Settings -> Email."
        ) from e
    except smtplib.SMTPRecipientsRefused as e:
        raise EmailSendError(f"The mail server rejected the recipient address: {to_email}") from e
    except (smtplib.SMTPException, OSError) as e:
        raise EmailSendError(f"Couldn't send the email: {e}") from e
    except Exception as e:
        # Catch-all so a bug here never surfaces as a raw 500 page - the
        # person always gets a message they can act on or report.
        raise EmailSendError(f"Unexpected error while sending email: {e}") from e

    return cc_email


# --- Beautiful, branded HTML template -------------------------------------

_BRAND_INK = "#171B33"
_BRAND_BLUE = "#3548A8"
_BRAND_GOLD = "#B08D57"
_BRAND_GOLD_TINT = "#FBF6EC"

# Each entity type gets its own accent color + badge label so quotations,
# bills, tax invoices, receipts, project files and reminders are visually
# distinct at a glance, while sharing one consistent, professional layout.
_DOC_TYPES = {
    "quotation": ("#3548A8", "QUOTATION"),
    "bill": ("#0F766E", "BILL"),
    "invoice": ("#7C3AED", "TAX INVOICE"),
    "receipt": ("#059669", "PAYMENT RECEIPT"),
    "project_file": ("#B45309", "PROJECT FILE"),
    "reminder": ("#DC2626", "PAYMENT REMINDER"),
}


def _details_table(rows):
    """rows: list of (label, value) tuples -> a clean two-column HTML table."""
    trs = "".join(
        f"""<tr>
              <td style="padding:9px 14px;border-bottom:1px solid #EEF0F6;color:#64748B;font-size:12.5px;font-family:Arial,Helvetica,sans-serif;">{label}</td>
              <td style="padding:9px 14px;border-bottom:1px solid #EEF0F6;color:#171B33;font-size:13.5px;font-weight:700;font-family:Arial,Helvetica,sans-serif;text-align:right;">{value}</td>
            </tr>"""
        for label, value in rows if value not in (None, "")
    )
    return f"""
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #EEF0F6;border-radius:10px;overflow:hidden;margin:18px 0;">
      {trs}
    </table>
    """


def _payment_info_block(config, qr_available):
    """A distinctly-boxed 'How to Pay' section: bank details, then the UPI
    ID in bold, then the QR code itself (inline, if uploaded) so the
    recipient can act on a reminder email without needing any attachment."""
    bank_details = (config.get("bank_details") or "").strip()
    bank_branch = (config.get("bank_branch") or "").strip()
    upi_id = (config.get("upi_id") or "").strip()
    if not (bank_details or upi_id or qr_available):
        return ""

    rows = []
    if bank_details:
        label = "Bank Details:" + (f" {bank_details}" if not bank_branch else f" {bank_details} &nbsp;|&nbsp; Branch: {bank_branch}")
        rows.append(f'<p style="margin:0 0 8px;font-size:12.5px;color:#2A2F52;font-family:Arial,Helvetica,sans-serif;">{label}</p>')
    if upi_id:
        rows.append(
            f'<p style="margin:0 0 10px;font-size:13px;color:#171B33;font-family:Arial,Helvetica,sans-serif;">'
            f'UPI ID: <strong>{upi_id}</strong></p>'
        )
    qr_html = (
        '<img src="cid:upiqrcode" alt="UPI QR Code" style="width:120px;height:120px;display:block;margin-top:4px;border:1px solid #EEF0F6;border-radius:6px;">'
        if qr_available else ""
    )

    return f"""
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #EEF0F6;border-radius:10px;margin:18px 0;background:#FAFBFF;">
      <tr><td style="padding:16px 18px;">
        <p style="margin:0 0 10px;font-size:11px;font-weight:700;letter-spacing:0.5px;color:#3548A8;font-family:Arial,Helvetica,sans-serif;text-transform:uppercase;">How to Pay</p>
        {''.join(rows)}
        {qr_html}
      </td></tr>
    </table>
    """


def render_email(config, heading, greeting, intro_lines, details_rows=None, cta_note=None,
                  logo_available=True, doc_type=None, payment_info=False, qr_available=False):
    """Builds the full branded HTML email body used by every entity type.
    payment_info=True adds a 'How to Pay' box (bank details, UPI ID, and the
    QR code inline if qr_available) - used for payment reminders, which
    have no PDF attachment to show this on."""
    company = config.get("company_name") or "ArchSpace"
    tagline = "Architecture & Interior Design"
    address = config.get("company_address") or ""
    phone = config.get("company_phone") or ""
    email_addr = config.get("company_email") or ""
    gstin = config.get("company_gstin") or ""
    architect = config.get("architect_name") or ""
    reg_id = config.get("architect_reg_id") or ""

    accent_color, badge_label = _DOC_TYPES.get(doc_type, (_BRAND_BLUE, ""))
    badge_html = (
        f'<span style="display:inline-block;background:{accent_color};color:#ffffff;font-size:10.5px;'
        f'font-weight:700;letter-spacing:0.6px;padding:4px 10px;border-radius:20px;margin-bottom:10px;'
        f'font-family:Arial,Helvetica,sans-serif;">{badge_label}</span><br>'
        if badge_label else ""
    )

    logo_html = (
        f'<img src="cid:companylogo" alt="{company}" style="max-height:48px;max-width:200px;display:block;">'
        if logo_available else
        f'<span style="font-family:Georgia,serif;font-size:22px;font-weight:700;color:#ffffff;letter-spacing:0.3px;">{company}</span>'
    )

    intro_html = "".join(
        f'<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#2A2F52;font-family:Arial,Helvetica,sans-serif;">{line}</p>'
        for line in intro_lines
    )

    details_html = _details_table(details_rows) if details_rows else ""
    payment_html = _payment_info_block(config, qr_available) if payment_info else ""

    cta_html = (
        f'<p style="margin:16px 0 0;font-size:12.5px;color:#64748B;font-family:Arial,Helvetica,sans-serif;line-height:1.6;">{cta_note}</p>'
        if cta_note else ""
    )

    footer_lines = [x for x in [
        f"{architect}{' - ' + reg_id if reg_id else ''}" if architect else "",
        address,
        " - ".join([p for p in [phone, email_addr] if p]),
        f"GSTIN: {gstin}" if gstin else "",
    ] if x]
    footer_html = "<br>".join(footer_lines)

    return f"""\
<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#F4F5F9;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F5F9;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;border-radius:14px;overflow:hidden;box-shadow:0 1px 4px rgba(23,27,51,0.08);">

          <!-- Header band -->
          <tr>
            <td style="background:{_BRAND_INK};padding:22px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="vertical-align:middle;">{logo_html}</td>
                  <td style="vertical-align:middle;text-align:right;">
                    <span style="color:#B9BEDB;font-size:11px;letter-spacing:0.4px;font-family:Arial,Helvetica,sans-serif;">{tagline}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Accent rule (color varies by document type) -->
          <tr><td style="height:4px;background:linear-gradient(90deg,{accent_color} 0%,{accent_color} 60%,{_BRAND_GOLD} 100%);"></td></tr>

          <!-- Body -->
          <tr>
            <td style="padding:30px 28px 10px;">
              {badge_html}
              <h1 style="margin:0 0 18px;font-size:19px;color:{_BRAND_INK};font-family:Georgia,'Times New Roman',serif;font-weight:700;">{heading}</h1>
              <p style="margin:0 0 14px;font-size:14px;color:{_BRAND_INK};font-family:Arial,Helvetica,sans-serif;">{greeting}</p>
              {intro_html}
              {details_html}
              {payment_html}
              {cta_html}
            </td>
          </tr>

          <!-- Sign-off -->
          <tr>
            <td style="padding:6px 28px 26px;">
              <p style="margin:18px 0 0;font-size:13.5px;color:{_BRAND_INK};font-family:Arial,Helvetica,sans-serif;">
                Regards,<br>
                <strong>{architect or company}</strong><br>
                {company}
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background:{_BRAND_GOLD_TINT};padding:18px 28px;border-top:1px solid #F0E4CE;">
              <p style="margin:0;font-size:11px;line-height:1.7;color:#8A7752;font-family:Arial,Helvetica,sans-serif;">
                {footer_html}
              </p>
              <p style="margin:10px 0 0;font-size:10px;color:#B7A780;font-family:Arial,Helvetica,sans-serif;">
                This is an automated email from {company}'s project management system.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
"""


def quotation_email_defaults(config, quote, client_name):
    return {
        "subject": f"Quotation {quote['quote_id']} - {config.get('company_name', '')}",
        "message": (
            "Thank you for the opportunity to work on your project. Please find your quotation attached as a PDF, "
            "with the full scope, specifications and pricing breakdown."
        ),
    }


def quotation_email(config, quote, client_name, subject=None, message=None):
    d = quotation_email_defaults(config, quote, client_name)
    subject = subject or d["subject"]
    message = message or d["message"]
    logo_available = _logo_path(config) is not None
    body = render_email(
        config,
        heading=f"Quotation {quote['quote_id']}",
        greeting=f"Dear {client_name},",
        intro_lines=[message],
        details_rows=[
            ("Quotation No.", quote.get("quote_id", "")),
            ("Date Issued", quote.get("quote_date", "")),
            ("Valid Until", quote.get("valid_until", "")),
            ("Total Quoted Amount", f"₹{(quote.get('total_amount') or 0):,.2f}"),
        ],
        cta_note="Please review the attached PDF and let us know if you have any questions or would like to proceed - we're happy to walk you through any part of it.",
        logo_available=logo_available,
        doc_type="quotation",
    )
    return subject, body


def bill_email_defaults(config, bill, client_name):
    kind = "Final GST Tax Invoice" if bill.get("is_final") else "Bill / Invoice"
    balance = (bill.get("total_amount") or 0) - (bill.get("amount_paid") or 0)
    if balance > 0.005:
        message = f"Please find attached your {kind.lower()}. The balance due is shown below - we'd appreciate settlement by the due date."
    else:
        message = f"Please find attached your {kind.lower()}. This has been paid in full - thank you for your prompt payment!"
    return {
        "subject": f"{kind} {bill['bill_id']} - {config.get('company_name', '')}",
        "message": message,
    }


def bill_email(config, bill, client_name, subject=None, message=None):
    kind = "Final GST Tax Invoice" if bill.get("is_final") else "Bill / Invoice"
    d = bill_email_defaults(config, bill, client_name)
    subject = subject or d["subject"]
    message = message or d["message"]
    balance = (bill.get("total_amount") or 0) - (bill.get("amount_paid") or 0)
    logo_available = _logo_path(config) is not None
    rows = [
        (f"{kind} No.", bill.get("bill_id", "")),
        ("Date", bill.get("bill_date", "")),
        ("Total Amount", f"₹{(bill.get('total_amount') or 0):,.2f}"),
    ]
    if balance > 0.005:
        rows.append(("Balance Due", f"₹{balance:,.2f}"))
        if bill.get("due_date"):
            rows.append(("Due Date", bill["due_date"]))
    else:
        rows.append(("Status", "Paid in Full"))
    body = render_email(
        config,
        heading=f"{kind} {bill['bill_id']}",
        greeting=f"Dear {client_name},",
        intro_lines=[message],
        details_rows=rows,
        cta_note="If you have any questions about this invoice, just reply to this email or call us anytime.",
        logo_available=logo_available,
        doc_type=("invoice" if bill.get("is_final") else "bill"),
    )
    return subject, body


def receipt_email_defaults(config, payment, bill_id, client_name):
    return {
        "subject": f"Payment Receipt - {bill_id} - {config.get('company_name', '')}",
        "message": (
            f"We've received your payment against bill <strong>{bill_id}</strong>. "
            "The official receipt is attached as a PDF for your records."
        ),
    }


def receipt_email(config, payment, bill_id, client_name, subject=None, message=None):
    d = receipt_email_defaults(config, payment, bill_id, client_name)
    subject = subject or d["subject"]
    message = message or d["message"]
    logo_available = _logo_path(config) is not None
    body = render_email(
        config,
        heading="Payment Received - Thank You",
        greeting=f"Dear {client_name},",
        intro_lines=[message],
        details_rows=[
            ("Bill Reference", bill_id),
            ("Amount Received", f"₹{(payment.get('amount') or 0):,.2f}"),
            ("Payment Date", payment.get("payment_date", "")),
            ("Method", payment.get("method") or "-"),
        ],
        cta_note="Thank you for your business - we appreciate it!",
        logo_available=logo_available,
        doc_type="receipt",
    )
    return subject, body


def project_file_email_defaults(config, project, file_row, client_name):
    category = file_row.get("category") or "Project File"
    filename = file_row.get("original_filename") or "attachment"
    return {
        "subject": f"{category} - {project.get('project_id', '')} - {config.get('company_name', '')}",
        "message": f"Please find attached <strong>{filename}</strong> from the '{category}' section of your project.",
    }


def project_file_email(config, project, file_row, client_name, subject=None, message=None):
    category = file_row.get("category") or "Project File"
    filename = file_row.get("original_filename") or "attachment"
    d = project_file_email_defaults(config, project, file_row, client_name)
    subject = subject or d["subject"]
    message = message or d["message"]
    logo_available = _logo_path(config) is not None
    body = render_email(
        config,
        heading=f"{category}: {project.get('project_id', '')}",
        greeting=f"Dear {client_name},",
        intro_lines=[message],
        details_rows=[
            ("Project", project.get("project_id", "")),
            ("Category", category),
            ("File", filename),
        ],
        cta_note="Let us know if you have any questions about this file.",
        logo_available=logo_available,
        doc_type="project_file",
    )
    return subject, body


def reminder_email_defaults(config, reminder, bill, client_name):
    overdue = reminder.get("due_date", "") < reminder.get("_today", "")
    if overdue:
        message = (
            f"This is a friendly reminder that a payment of <strong>₹{(reminder.get('amount') or 0):,.2f}</strong> "
            f"against bill <strong>{bill.get('bill_id','')}</strong> was due on {reminder.get('due_date','')} and "
            f"is now overdue. We'd appreciate it if you could settle this at your earliest convenience."
        )
    else:
        message = (
            f"This is a friendly reminder that a payment of <strong>₹{(reminder.get('amount') or 0):,.2f}</strong> "
            f"against bill <strong>{bill.get('bill_id','')}</strong> is due on {reminder.get('due_date','')}."
        )
    return {
        "subject": f"Payment Reminder - {bill.get('bill_id','')} - {config.get('company_name', '')}",
        "message": message,
    }


def reminder_email(config, reminder, bill, client_name, subject=None, message=None):
    d = reminder_email_defaults(config, reminder, bill, client_name)
    subject = subject or d["subject"]
    message = message or d["message"]
    logo_available = _logo_path(config) is not None
    qr_available = _qr_path(config) is not None
    body = render_email(
        config,
        heading="Payment Reminder",
        greeting=f"Dear {client_name},",
        intro_lines=[message],
        details_rows=[
            ("Bill Reference", bill.get("bill_id", "")),
            ("Amount Due", f"₹{(reminder.get('amount') or 0):,.2f}"),
            ("Due Date", reminder.get("due_date", "")),
            ("Note", reminder.get("note") or ""),
        ],
        cta_note="If you've already made this payment, please disregard this reminder - thank you!",
        logo_available=logo_available,
        doc_type="reminder",
        payment_info=True,
        qr_available=qr_available,
    )
    return subject, body
