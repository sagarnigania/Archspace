"""
Outbound WhatsApp messages for Quotations, Bills/Invoices and Payment
Receipts, via Meta's WhatsApp Cloud API (the official, programmatic way to
send WhatsApp documents - no phone or QR-code pairing needed).

Settings → WhatsApp (admin-only) stores the Cloud API credentials:
  - Phone Number ID  (from the Meta developer console, WhatsApp product)
  - Permanent Access Token

Sending a document is a two-step Graph API call: upload the PDF bytes to
get a media id, then send a "document" message referencing that id. Both
steps go straight to Meta's servers - the PDF is never posted anywhere
public, so this works even though ArchSpace itself isn't publicly hosted.
"""
import os
import requests

GRAPH_API_VERSION = "v20.0"


def get_whatsapp_settings(config):
    return {
        "phone_number_id": (config.get("whatsapp_phone_number_id") or "").strip(),
        "access_token": config.get("whatsapp_access_token") or "",
    }


def is_whatsapp_configured(config):
    s = get_whatsapp_settings(config)
    return bool(s["phone_number_id"] and s["access_token"])


class WhatsAppNotConfigured(RuntimeError):
    pass


class WhatsAppSendError(RuntimeError):
    pass


def _normalize_number(number):
    """WhatsApp Cloud API wants digits only, with country code, no '+',
    spaces, or punctuation (e.g. 919876543210)."""
    return "".join(ch for ch in (number or "") if ch.isdigit())


def _graph_error_detail(resp):
    try:
        return resp.json().get("error", {}).get("message", "")
    except Exception:
        return ""


def send_whatsapp_document(config, to_number, pdf_path, filename, caption):
    if not is_whatsapp_configured(config):
        raise WhatsAppNotConfigured(
            "WhatsApp isn't set up yet. An administrator can add WhatsApp Cloud API details under Settings → WhatsApp."
        )

    to_number = _normalize_number(to_number)
    if not to_number:
        raise WhatsAppSendError("No recipient WhatsApp number was given.")
    if len(to_number) < 8:
        raise WhatsAppSendError("That doesn't look like a valid WhatsApp number - include the country code, e.g. 919876543210.")

    if not os.path.exists(pdf_path):
        raise WhatsAppSendError(f"The file to send ({filename}) is missing on disk. Try regenerating the PDF first, then send again.")

    settings = get_whatsapp_settings(config)
    base_url = f"https://graph.facebook.com/{GRAPH_API_VERSION}/{settings['phone_number_id']}"
    headers = {"Authorization": f"Bearer {settings['access_token']}"}

    try:
        with open(pdf_path, "rb") as f:
            media_resp = requests.post(
                f"{base_url}/media",
                headers=headers,
                data={"messaging_product": "whatsapp", "type": "application/pdf"},
                files={"file": (filename, f, "application/pdf")},
                timeout=30,
            )
        if not media_resp.ok:
            raise WhatsAppSendError(f"Couldn't upload the PDF to WhatsApp: {_graph_error_detail(media_resp) or media_resp.text[:200]}")
        media_id = media_resp.json().get("id")
        if not media_id:
            raise WhatsAppSendError("WhatsApp didn't return a media ID for the uploaded PDF.")

        msg_resp = requests.post(
            f"{base_url}/messages",
            headers={**headers, "Content-Type": "application/json"},
            json={
                "messaging_product": "whatsapp",
                "to": to_number,
                "type": "document",
                "document": {"id": media_id, "filename": filename, "caption": caption},
            },
            timeout=30,
        )
        if not msg_resp.ok:
            raise WhatsAppSendError(f"Couldn't send the WhatsApp message: {_graph_error_detail(msg_resp) or msg_resp.text[:200]}")
    except requests.RequestException as e:
        raise WhatsAppSendError(f"Couldn't reach WhatsApp: {e}") from e
    except (WhatsAppNotConfigured, WhatsAppSendError):
        raise
    except Exception as e:
        raise WhatsAppSendError(f"Unexpected error while sending WhatsApp message: {e}") from e

    return True


def send_whatsapp_text(config, to_number, body):
    if not is_whatsapp_configured(config):
        raise WhatsAppNotConfigured(
            "WhatsApp isn't set up yet. An administrator can add WhatsApp Cloud API details under Settings → WhatsApp."
        )
    to_number = _normalize_number(to_number)
    if not to_number:
        raise WhatsAppSendError("No recipient WhatsApp number was given.")

    settings = get_whatsapp_settings(config)
    base_url = f"https://graph.facebook.com/{GRAPH_API_VERSION}/{settings['phone_number_id']}"
    headers = {"Authorization": f"Bearer {settings['access_token']}", "Content-Type": "application/json"}

    try:
        resp = requests.post(
            f"{base_url}/messages", headers=headers,
            json={"messaging_product": "whatsapp", "to": to_number, "type": "text", "text": {"body": body}},
            timeout=30,
        )
        if not resp.ok:
            raise WhatsAppSendError(f"Couldn't send the WhatsApp message: {_graph_error_detail(resp) or resp.text[:200]}")
    except requests.RequestException as e:
        raise WhatsAppSendError(f"Couldn't reach WhatsApp: {e}") from e
    except (WhatsAppNotConfigured, WhatsAppSendError):
        raise
    except Exception as e:
        raise WhatsAppSendError(f"Unexpected error while sending WhatsApp message: {e}") from e

    return True


# --- Per-entity captions (WhatsApp keeps these short) ---------------------
# Each has a matching *_default() returning just the plain caption string, so
# the preview endpoint and the actual send can share one source of truth;
# the send functions accept an optional override (from the edited modal).

def quotation_caption_default(config, quote, client_name):
    msg = f"Hi {client_name}, please find attached quotation {quote['quote_id']}"
    msg += f" for ₹{(quote.get('total_amount') or 0):,.2f}"
    if quote.get("valid_until"):
        msg += f", valid until {quote['valid_until']}"
    msg += f", from {config.get('company_name', '')}."
    return msg


def quotation_caption(config, quote, client_name, caption=None):
    return caption or quotation_caption_default(config, quote, client_name)


def bill_caption_default(config, bill, client_name):
    kind = "final GST tax invoice" if bill.get("is_final") else "bill/invoice"
    balance = (bill.get("total_amount") or 0) - (bill.get("amount_paid") or 0)
    msg = f"Hi {client_name}, please find attached your {kind} {bill['bill_id']} for ₹{(bill.get('total_amount') or 0):,.2f}"
    if balance > 0.005:
        msg += f" (balance due ₹{balance:,.2f})"
    else:
        msg += " - paid in full, thank you!"
    msg += f" - {config.get('company_name', '')}."
    return msg


def bill_caption(config, bill, client_name, caption=None):
    return caption or bill_caption_default(config, bill, client_name)


def receipt_caption_default(config, payment, bill_id, client_name):
    return (
        f"Hi {client_name}, we've received your payment of ₹{(payment.get('amount') or 0):,.2f} "
        f"against bill {bill_id}. Receipt attached. Thank you! - {config.get('company_name', '')}"
    )


def receipt_caption(config, payment, bill_id, client_name, caption=None):
    return caption or receipt_caption_default(config, payment, bill_id, client_name)


def project_file_caption_default(config, project, file_row, client_name):
    category = file_row.get("category") or "Project File"
    filename = file_row.get("original_filename") or "attachment"
    return (
        f"Hi {client_name}, please find attached '{filename}' ({category}) from your project "
        f"{project.get('project_id', '')} - {config.get('company_name', '')}."
    )


def project_file_caption(config, project, file_row, client_name, caption=None):
    return caption or project_file_caption_default(config, project, file_row, client_name)


def reminder_caption_default(config, reminder, bill, client_name):
    overdue = reminder.get("due_date", "") < reminder.get("_today", "")
    status = "was due on (now overdue)" if overdue else "is due on"
    return (
        f"Hi {client_name}, friendly reminder: a payment of ₹{(reminder.get('amount') or 0):,.2f} "
        f"against bill {bill.get('bill_id','')} {status} {reminder.get('due_date','')}. "
        f"Please disregard if already paid. - {config.get('company_name', '')}"
    )


def reminder_caption(config, reminder, bill, client_name, caption=None):
    return caption or reminder_caption_default(config, reminder, bill, client_name)


def send_whatsapp_text_message(config, to_number, body):
    """Sends a plain text WhatsApp message (used for payment reminders,
    which don't have an attachment)."""
    return send_whatsapp_text(config, to_number, body)


# --- Generic file sending (project drawings, site photos, etc.) -----------
# Unlike quotations/bills/receipts (always PDFs), project files can be many
# types. WhatsApp Cloud API only supports a limited set as "document" or
# "image" messages - anything else isn't sendable via WhatsApp at all, so we
# fail with a clear, specific message rather than trying and getting a
# cryptic Graph API error back.

_WHATSAPP_IMAGE_EXTS = {"jpg", "jpeg", "png"}
_WHATSAPP_DOCUMENT_EXTS = {"pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt"}


def send_whatsapp_file(config, to_number, file_path, filename, caption):
    """Sends any supported project file (image or document) via WhatsApp.
    Raises WhatsAppSendError with a clear message for unsupported types
    (e.g. DWG, SKP, RVT, ZIP) - WhatsApp itself doesn't accept these."""
    if not is_whatsapp_configured(config):
        raise WhatsAppNotConfigured(
            "WhatsApp isn't set up yet. An administrator can add WhatsApp Cloud API details under Settings → WhatsApp."
        )

    to_number = _normalize_number(to_number)
    if not to_number:
        raise WhatsAppSendError("No recipient WhatsApp number was given.")
    if len(to_number) < 8:
        raise WhatsAppSendError("That doesn't look like a valid WhatsApp number - include the country code, e.g. 919876543210.")

    if not os.path.exists(file_path):
        raise WhatsAppSendError(f"The file to send ({filename}) is missing on disk.")

    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext in _WHATSAPP_IMAGE_EXTS:
        message_type = "image"
        upload_mime = "image/jpeg" if ext in ("jpg", "jpeg") else "image/png"
    elif ext in _WHATSAPP_DOCUMENT_EXTS:
        message_type = "document"
        upload_mime = "application/pdf" if ext == "pdf" else "application/octet-stream"
    else:
        raise WhatsAppSendError(
            f"'.{ext}' files can't be sent over WhatsApp (supported: PDF, Word, Excel, PowerPoint, JPG, PNG). "
            f"Try emailing this file instead."
        )

    settings = get_whatsapp_settings(config)
    base_url = f"https://graph.facebook.com/{GRAPH_API_VERSION}/{settings['phone_number_id']}"
    headers = {"Authorization": f"Bearer {settings['access_token']}"}

    try:
        with open(file_path, "rb") as f:
            media_resp = requests.post(
                f"{base_url}/media",
                headers=headers,
                data={"messaging_product": "whatsapp", "type": upload_mime},
                files={"file": (filename, f, upload_mime)},
                timeout=30,
            )
        if not media_resp.ok:
            raise WhatsAppSendError(f"Couldn't upload the file to WhatsApp: {_graph_error_detail(media_resp) or media_resp.text[:200]}")
        media_id = media_resp.json().get("id")
        if not media_id:
            raise WhatsAppSendError("WhatsApp didn't return a media ID for the uploaded file.")

        payload_key = "image" if message_type == "image" else "document"
        payload = {"id": media_id, "caption": caption}
        if message_type == "document":
            payload["filename"] = filename

        msg_resp = requests.post(
            f"{base_url}/messages",
            headers={**headers, "Content-Type": "application/json"},
            json={"messaging_product": "whatsapp", "to": to_number, "type": message_type, payload_key: payload},
            timeout=30,
        )
        if not msg_resp.ok:
            raise WhatsAppSendError(f"Couldn't send the WhatsApp message: {_graph_error_detail(msg_resp) or msg_resp.text[:200]}")
    except requests.RequestException as e:
        raise WhatsAppSendError(f"Couldn't reach WhatsApp: {e}") from e
    except (WhatsAppNotConfigured, WhatsAppSendError):
        raise
    except Exception as e:
        raise WhatsAppSendError(f"Unexpected error while sending WhatsApp message: {e}") from e

    return True
