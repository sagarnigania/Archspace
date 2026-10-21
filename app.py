from datetime import timedelta

from flask import Flask, render_template, send_file, jsonify, session, redirect, url_for, request
import os

from config import Config, ASSETS_FOLDER
from db import init_db, get_db_connection


def create_app():
    app = Flask(__name__)
    app.config.from_object(Config)
    app.permanent_session_lifetime = timedelta(days=14)

    init_db()

    from blueprints.auth import auth_bp
    from blueprints.dashboard import dashboard_bp
    from blueprints.users import users_bp
    from blueprints.quotations import quotations_bp
    from blueprints.projects import projects_bp
    from blueprints.bills import bills_bp
    from blueprints.admin import admin_bp
    from blueprints.accounts import accounts_bp
    from blueprints.reports import reports_bp

    app.register_blueprint(auth_bp)
    app.register_blueprint(dashboard_bp)
    app.register_blueprint(users_bp, url_prefix="/users")
    app.register_blueprint(quotations_bp, url_prefix="/quotations")
    app.register_blueprint(projects_bp, url_prefix="/projects")
    app.register_blueprint(bills_bp, url_prefix="/bills")
    app.register_blueprint(admin_bp, url_prefix="/admin")
    app.register_blueprint(accounts_bp, url_prefix="/team")
    app.register_blueprint(reports_bp, url_prefix="/reports")

    # --- Require login for every page except the login route + static assets ---
    OPEN_ENDPOINTS = {"auth.login", "static"}

    @app.before_request
    def _require_login():
        if request.endpoint in OPEN_ENDPOINTS or request.endpoint is None:
            return None
        if not session.get("logged_in"):
            return redirect(url_for("auth.login", next=request.path))
        return None

    # --- Firm-level branding assets (logo / signature) ---
    @app.route("/assets/logo")
    def get_logo():
        with get_db_connection() as conn:
            r = conn.execute("SELECT value FROM system_config WHERE key='logo_ext'").fetchone()
        if r and r["value"]:
            path = os.path.join(ASSETS_FOLDER, f"logo.{r['value']}")
            if os.path.exists(path):
                return send_file(path)
        return "No logo uploaded", 404

    @app.route("/assets/signature")
    def get_signature():
        with get_db_connection() as conn:
            r = conn.execute("SELECT value FROM system_config WHERE key='signature_ext'").fetchone()
        if r and r["value"]:
            path = os.path.join(ASSETS_FOLDER, f"signature.{r['value']}")
            if os.path.exists(path):
                return send_file(path)
        return "No signature uploaded", 404

    @app.route("/assets/qr")
    def get_qr():
        with get_db_connection() as conn:
            r = conn.execute("SELECT value FROM system_config WHERE key='upi_qr_ext'").fetchone()
        if r and r["value"]:
            path = os.path.join(ASSETS_FOLDER, f"upi_qr.{r['value']}")
            if os.path.exists(path):
                return send_file(path)
        return "No UPI QR code uploaded", 404

    @app.route("/assets/email-logo")
    def get_email_logo():
        with get_db_connection() as conn:
            r = conn.execute("SELECT value FROM system_config WHERE key='email_logo_ext'").fetchone()
        if r and r["value"]:
            path = os.path.join(ASSETS_FOLDER, f"email_logo.{r['value']}")
            if os.path.exists(path):
                return send_file(path)
        return "No email logo uploaded", 404

    @app.context_processor
    def inject_globals():
        try:
            with get_db_connection() as conn:
                cfg = {
                    r["key"]: r["value"]
                    for r in conn.execute(
                        "SELECT key, value FROM system_config WHERE key IN ('hide_financials_default','theme_default')"
                    ).fetchall()
                }
        except Exception:
            cfg = {}
        role = session.get("role", "viewer")
        return {
            "hide_financials_default": cfg.get("hide_financials_default", "0") == "1",
            "theme_default": cfg.get("theme_default", "system"),
            "current_role": role,
            "is_admin": role == "admin",
            "is_editor": role == "editor",
            "is_viewer": role == "viewer",
            "can_write": role in ("admin", "editor"),
        }

    @app.errorhandler(404)
    def not_found(e):
        return render_template("404.html"), 404

    @app.errorhandler(413)
    def too_large(e):
        return jsonify({"error": "Uploaded file is too large (max 25MB)."}), 413

    return app


app = create_app()

if __name__ == "__main__":
    app.run(debug=True, host="0.0.0.0", port=5003)
