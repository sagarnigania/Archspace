import os

from flask import Blueprint, render_template, request, redirect, url_for, flash, jsonify

from config import ASSETS_FOLDER, ALLOWED_IMAGE_EXTENSIONS
from db import get_db_connection
from utils.helpers import allowed_file, validate_image
from utils.rbac import current_role, log_activity
from utils.email_utils import is_email_configured
from utils.whatsapp_utils import is_whatsapp_configured

admin_bp = Blueprint("admin", __name__)


@admin_bp.before_request
def _admin_only():
    """Settings is admin-only: normal users and viewers never see or touch
    billing defaults, GST rate, letterhead/signature, terms, SMTP/WhatsApp
    credentials, backups, or other admins' accounts."""
    if current_role() != "admin":
        flash("Only administrators can access Settings.", "error")
        return redirect(url_for("dashboard.home"))


# Settings is segregated by purpose into five pages, each with its own save
# handler - this keeps each page's form small and focused, and (thanks to
# _save_fields only ever touching fields present in *that* submission) means
# saving one page can never accidentally blank out settings that live on a
# different page.
COMPANY_FIELDS = [
    "company_name", "company_address", "company_phone", "company_email", "company_gstin",
    "architect_name", "architect_reg_id", "bank_details", "bank_branch", "upi_id",
]
POLICY_FIELDS = [
    "gst_rate", "validity_days", "bill_due_days", "terms_conditions", "bill_terms_conditions",
]
COMM_FIELDS = [
    "smtp_host", "smtp_port", "smtp_username", "smtp_from_email", "whatsapp_phone_number_id",
]

# Kept for anything that still refers to the full set (e.g. backup/restore
# sanity checks) - the union of every page's text/select fields.
CONFIG_FIELDS = COMPANY_FIELDS + POLICY_FIELDS + COMM_FIELDS + ["hide_financials_default", "theme_default"]


def _save_fields(conn, field_list):
    """Saves only the fields in field_list that were actually present in the
    submitted form - never touches fields that belong to a different
    Settings page."""
    for field in field_list:
        if field not in request.form:
            continue
        value = request.form.get(field, "")
        conn.execute(
            "INSERT INTO system_config (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (field, value),
        )


def _save_checkbox(conn, field_name):
    value = "1" if request.form.get(field_name) in ("on", "1", "true") else "0"
    conn.execute(
        "INSERT INTO system_config (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (field_name, value),
    )


def _save_secret_if_provided(conn, field_name):
    """For password/token fields that are always rendered blank in the UI
    (never echoed back) - only overwrite the stored value if the person
    actually typed something new this time."""
    value = request.form.get(field_name, "")
    if value:
        conn.execute(
            "INSERT INTO system_config (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (field_name, value),
        )


def _delete_existing_asset(prefix):
    for ext in ALLOWED_IMAGE_EXTENSIONS:
        target = os.path.join(ASSETS_FOLDER, f"{prefix}.{ext}")
        if os.path.exists(target):
            os.remove(target)


def _handle_asset_upload(conn, file_key, prefix, config_key, label):
    """Shared logic for the four image uploads: company logo, signature,
    UPI QR code, and the separate email logo."""
    if file_key not in request.files:
        return
    file = request.files[file_key]
    if not file or file.filename == "":
        return
    if not (allowed_file(file.filename) and validate_image(file)):
        flash(f"{label} was not a valid image and was not saved.", "warning")
        return
    ext = file.filename.rsplit(".", 1)[1].lower()
    _delete_existing_asset(prefix)
    file.save(os.path.join(ASSETS_FOLDER, f"{prefix}.{ext}"))
    conn.execute(
        "INSERT INTO system_config (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (config_key, ext),
    )
    flash(f"{label} updated.", "success")


def _get_config(conn):
    return {row["key"]: row["value"] for row in conn.execute("SELECT * FROM system_config").fetchall()}


def _asset_exists(config, prefix, config_key):
    ext = config.get(config_key, "")
    return bool(ext) and os.path.exists(os.path.join(ASSETS_FOLDER, f"{prefix}.{ext}"))


@admin_bp.route("/")
def settings_index():
    return redirect(url_for("admin.company_settings"))


# --- 1. Company Profile ----------------------------------------------------

@admin_bp.route("/company", methods=["GET", "POST"])
def company_settings():
    with get_db_connection() as conn:
        if request.method == "POST":
            _save_fields(conn, COMPANY_FIELDS)
            _handle_asset_upload(conn, "logo_file", "logo", "logo_ext", "Company logo")
            _handle_asset_upload(conn, "signature_file", "signature", "signature_ext", "Authorized signature")
            _handle_asset_upload(conn, "qr_file", "upi_qr", "upi_qr_ext", "UPI QR code")
            conn.commit()
            log_activity("update", entity_type="settings", description="Updated company profile settings.")
            flash("Company profile saved.", "success")
            return redirect(url_for("admin.company_settings"))

        config = _get_config(conn)

    return render_template(
        "admin/company.html", active_tab="admin", settings_tab="company", config=config,
        logo_exists=_asset_exists(config, "logo", "logo_ext"),
        sig_exists=_asset_exists(config, "signature", "signature_ext"),
        qr_exists=_asset_exists(config, "upi_qr", "upi_qr_ext"),
    )


@admin_bp.route("/company/logo/delete", methods=["POST"])
def delete_logo():
    _delete_existing_asset("logo")
    with get_db_connection() as conn:
        conn.execute("UPDATE system_config SET value = '' WHERE key = 'logo_ext'")
        conn.commit()
    if request.headers.get("X-Requested-With") == "fetch":
        return jsonify({"ok": True})
    flash("Logo removed.", "success")
    return redirect(url_for("admin.company_settings"))


@admin_bp.route("/company/signature/delete", methods=["POST"])
def delete_signature():
    _delete_existing_asset("signature")
    with get_db_connection() as conn:
        conn.execute("UPDATE system_config SET value = '' WHERE key = 'signature_ext'")
        conn.commit()
    if request.headers.get("X-Requested-With") == "fetch":
        return jsonify({"ok": True})
    flash("Signature removed.", "success")
    return redirect(url_for("admin.company_settings"))


@admin_bp.route("/company/qr/delete", methods=["POST"])
def delete_qr():
    _delete_existing_asset("upi_qr")
    with get_db_connection() as conn:
        conn.execute("UPDATE system_config SET value = '' WHERE key = 'upi_qr_ext'")
        conn.commit()
    if request.headers.get("X-Requested-With") == "fetch":
        return jsonify({"ok": True})
    flash("UPI QR code removed.", "success")
    return redirect(url_for("admin.company_settings"))


# --- 2. Policies & Specifications -------------------------------------------

@admin_bp.route("/policies", methods=["GET", "POST"])
def policies_settings():
    with get_db_connection() as conn:
        if request.method == "POST":
            _save_fields(conn, POLICY_FIELDS)

            spec_labels = request.form.getlist("spec_label[]")
            spec_values = request.form.getlist("spec_value[]")
            conn.execute("DELETE FROM default_specs")
            for i, (l, v) in enumerate(zip(spec_labels, spec_values)):
                if l.strip():
                    conn.execute(
                        "INSERT INTO default_specs (label, value, sort_order) VALUES (?,?,?)",
                        (l.strip(), v.strip(), i),
                    )

            price_descs = request.form.getlist("price_desc[]")
            price_amounts = request.form.getlist("price_amount[]")
            conn.execute("DELETE FROM default_pricing")
            for i, (d, a) in enumerate(zip(price_descs, price_amounts)):
                if d.strip():
                    conn.execute(
                        "INSERT INTO default_pricing (description, amount, sort_order) VALUES (?,?,?)",
                        (d.strip(), a.strip(), i),
                    )
            conn.commit()
            log_activity("update", entity_type="settings", description="Updated policies & specifications settings.")
            flash("Policies & specifications saved.", "success")
            return redirect(url_for("admin.policies_settings"))

        config = _get_config(conn)
        spec_rows = conn.execute("SELECT label, value FROM default_specs ORDER BY sort_order").fetchall()
        specs_list = [[row["label"], row["value"]] for row in spec_rows]
        price_rows = conn.execute("SELECT description, amount FROM default_pricing ORDER BY sort_order").fetchall()
        pricing_list = [[row["description"], row["amount"]] for row in price_rows]

    return render_template(
        "admin/policies.html", active_tab="admin", settings_tab="policies", config=config,
        specs_list=specs_list, pricing_list=pricing_list,
    )


# --- 3. Email & WhatsApp -----------------------------------------------------

@admin_bp.route("/communications", methods=["GET", "POST"])
def communications_settings():
    with get_db_connection() as conn:
        if request.method == "POST":
            _save_fields(conn, COMM_FIELDS)
            _save_checkbox(conn, "smtp_use_tls")
            _save_secret_if_provided(conn, "smtp_password")
            _save_secret_if_provided(conn, "whatsapp_access_token")
            _handle_asset_upload(conn, "email_logo_file", "email_logo", "email_logo_ext", "Email logo")
            conn.commit()
            log_activity("update", entity_type="settings", description="Updated email & WhatsApp settings.")
            flash("Email & WhatsApp settings saved.", "success")
            return redirect(url_for("admin.communications_settings"))

        config = _get_config(conn)

    return render_template(
        "admin/communications.html", active_tab="admin", settings_tab="communications", config=config,
        email_configured=is_email_configured(config),
        whatsapp_configured=is_whatsapp_configured(config),
        email_logo_exists=_asset_exists(config, "email_logo", "email_logo_ext"),
    )


@admin_bp.route("/communications/email-logo/delete", methods=["POST"])
def delete_email_logo():
    _delete_existing_asset("email_logo")
    with get_db_connection() as conn:
        conn.execute("UPDATE system_config SET value = '' WHERE key = 'email_logo_ext'")
        conn.commit()
    if request.headers.get("X-Requested-With") == "fetch":
        return jsonify({"ok": True})
    flash("Email logo removed.", "success")
    return redirect(url_for("admin.communications_settings"))


@admin_bp.route("/test-email", methods=["POST"])
def send_test_email():
    from utils.email_utils import send_entity_email, EmailNotConfigured, EmailSendError

    to = request.form.get("test_email", "").strip()
    with get_db_connection() as conn:
        config = _get_config(conn)
    if not to:
        flash("Enter an email address to send the test to.", "error")
        return redirect(url_for("admin.communications_settings"))
    try:
        send_entity_email(
            config, to, f"Test email from {config.get('company_name','ArchSpace')}",
            "<p>This is a test email from your ArchSpace instance. If you're reading this, your SMTP settings are working correctly. ✅</p>",
            cc=True,
        )
    except (EmailNotConfigured, EmailSendError) as e:
        flash(str(e), "error")
        return redirect(url_for("admin.communications_settings"))
    log_activity("email", entity_type="settings", description=f"Sent a test email to {to}.")
    flash(f"Test email sent to {to}.", "success")
    return redirect(url_for("admin.communications_settings"))


@admin_bp.route("/test-whatsapp", methods=["POST"])
def send_test_whatsapp():
    from utils.whatsapp_utils import send_whatsapp_text, WhatsAppNotConfigured, WhatsAppSendError

    to = request.form.get("test_number", "").strip()
    with get_db_connection() as conn:
        config = _get_config(conn)
    if not to:
        flash("Enter a WhatsApp number to send the test to.", "error")
        return redirect(url_for("admin.communications_settings"))
    try:
        send_whatsapp_text(
            config, to,
            f"This is a test WhatsApp message from {config.get('company_name','ArchSpace')}. "
            "If you're reading this, your WhatsApp Cloud API settings are working correctly. ✅",
        )
    except (WhatsAppNotConfigured, WhatsAppSendError) as e:
        flash(str(e), "error")
        return redirect(url_for("admin.communications_settings"))
    log_activity("whatsapp", entity_type="settings", description=f"Sent a test WhatsApp message to {to}.")
    flash(f"Test WhatsApp message sent to {to}.", "success")
    return redirect(url_for("admin.communications_settings"))


# --- 4. Backup & Restore -----------------------------------------------------

@admin_bp.route("/backup")
def backup_settings():
    return render_template("admin/backup.html", active_tab="admin", settings_tab="backup")


@admin_bp.route("/backup/download")
def download_backup():
    import tempfile
    from flask import send_file, after_this_request
    from utils.backup import create_backup

    path, manifest = create_backup()
    log_activity("backup", entity_type="settings", description="Downloaded a full data backup.")

    @after_this_request
    def _cleanup(response):
        try:
            os.remove(path)
        except OSError:
            pass
        return response

    ts = manifest["created_at"].replace(":", "").replace("-", "")
    return send_file(path, as_attachment=True, download_name=f"archspace_backup_{ts}.zip", mimetype="application/zip")


@admin_bp.route("/backup/restore", methods=["POST"])
def restore_backup_route():
    import tempfile
    from flask import session
    from utils.backup import restore_backup, RestoreError

    file = request.files.get("backup_file")
    confirm = request.form.get("confirm_restore")
    if confirm != "yes":
        flash("Please tick the confirmation checkbox to proceed with a restore.", "error")
        return redirect(url_for("admin.backup_settings"))
    if not file or file.filename == "":
        flash("Please choose a backup .zip file to restore.", "error")
        return redirect(url_for("admin.backup_settings"))

    tmp_path = os.path.join(tempfile.gettempdir(), f"archspace_upload_{os.getpid()}.zip")
    file.save(tmp_path)
    try:
        manifest, safety_path = restore_backup(tmp_path)
    except RestoreError as e:
        flash(str(e), "error")
        return redirect(url_for("admin.backup_settings"))
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)

    log_activity("restore", entity_type="settings",
                 description=f"Restored data from a backup made {manifest.get('created_at','')}.")
    flash(
        f"Backup restored (originally made {manifest.get('created_at','')}). "
        f"You've been signed out since the account data has changed — please log in again."
        + (f" A safety copy of your previous data was saved on the server at {safety_path}." if safety_path else ""),
        "success",
    )
    # Clear auth state (the restored DB may not even contain this session's
    # account anymore) but keep the flash message we just queued - it lives
    # in the session too, so a blind session.clear() would wipe it.
    pending_flashes = session.get("_flashes")
    session.clear()
    if pending_flashes:
        session["_flashes"] = pending_flashes
    return redirect(url_for("auth.login"))


# --- 5. Dashboard Defaults & Login Credentials ------------------------------

@admin_bp.route("/account", methods=["GET", "POST"])
def account_settings():
    with get_db_connection() as conn:
        if request.method == "POST":
            _save_fields(conn, ["theme_default"])
            _save_checkbox(conn, "hide_financials_default")
            conn.commit()
            log_activity("update", entity_type="settings", description="Updated dashboard default settings.")
            flash("Dashboard defaults saved.", "success")
            return redirect(url_for("admin.account_settings"))

        config = _get_config(conn)

    return render_template("admin/account.html", active_tab="admin", settings_tab="account", config=config)
