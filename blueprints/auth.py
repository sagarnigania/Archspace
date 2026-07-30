from flask import Blueprint, render_template, request, redirect, url_for, session, flash
from werkzeug.security import check_password_hash, generate_password_hash

from db import get_db_connection, now_iso
from utils.rbac import log_activity, current_account_id

auth_bp = Blueprint("auth", __name__)


@auth_bp.route("/login", methods=["GET", "POST"])
def login():
    if session.get("logged_in"):
        return redirect(url_for("dashboard.home"))

    if request.method == "POST":
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")

        with get_db_connection() as conn:
            account = conn.execute(
                "SELECT * FROM accounts WHERE username=?", (username,)
            ).fetchone()

            if account and account["status"] == "disabled":
                flash("This account has been disabled. Contact your administrator.", "error")
                return redirect(url_for("auth.login"))

            if account and check_password_hash(account["password_hash"], password):
                session.clear()
                session["logged_in"] = True
                session["account_id"] = account["account_id"]
                session["username"] = account["username"]
                session["full_name"] = account["full_name"]
                session["role"] = account["role"]
                session.permanent = True

                conn.execute(
                    "UPDATE accounts SET last_login_at=? WHERE account_id=?",
                    (now_iso(), account["account_id"]),
                )
                conn.commit()

                log_activity("login", entity_type="account", entity_id=account["account_id"],
                             description=f"{account['username']} signed in.")

                flash(f"Welcome back, {account['full_name']}.", "success")
                next_url = request.args.get("next") or url_for("dashboard.home")
                return redirect(next_url)

        flash("Incorrect username or password.", "error")
        return redirect(url_for("auth.login"))

    return render_template("login.html")


@auth_bp.route("/logout", methods=["POST", "GET"])
def logout():
    if session.get("logged_in"):
        log_activity("logout", entity_type="account", entity_id=current_account_id(),
                     description=f"{session.get('username')} signed out.")
    session.clear()
    flash("You have been signed out.", "success")
    return redirect(url_for("auth.login"))


@auth_bp.route("/settings/credentials", methods=["POST"])
def change_credentials():
    """Lets the currently logged-in user change their own username/password
    (any role). Managing *other* accounts - creating users, resetting their
    passwords, enabling/disabling them - lives in blueprints/accounts.py and
    is admin-only."""
    if not session.get("logged_in"):
        return redirect(url_for("auth.login"))

    account_id = session.get("account_id")
    new_username = request.form.get("new_username", "").strip()
    current_password = request.form.get("current_password", "")
    new_password = request.form.get("new_password", "")
    confirm_password = request.form.get("confirm_password", "")

    with get_db_connection() as conn:
        account = conn.execute("SELECT * FROM accounts WHERE account_id=?", (account_id,)).fetchone()
        if not account or not check_password_hash(account["password_hash"], current_password):
            flash("Current password is incorrect. Login credentials were not changed.", "error")
            return redirect(url_for("admin.account_settings"))

        if new_password:
            if new_password != confirm_password:
                flash("New password and confirmation do not match.", "error")
                return redirect(url_for("admin.account_settings"))
            if len(new_password) < 6:
                flash("New password should be at least 6 characters.", "error")
                return redirect(url_for("admin.account_settings"))
            conn.execute(
                "UPDATE accounts SET password_hash=?, updated_at=? WHERE account_id=?",
                (generate_password_hash(new_password), now_iso(), account_id),
            )

        if new_username and new_username != account["username"]:
            existing = conn.execute(
                "SELECT 1 FROM accounts WHERE username=? AND account_id!=?", (new_username, account_id)
            ).fetchone()
            if existing:
                flash("That username is already taken.", "error")
                return redirect(url_for("admin.account_settings"))
            conn.execute(
                "UPDATE accounts SET username=?, updated_at=? WHERE account_id=?",
                (new_username, now_iso(), account_id),
            )
            session["username"] = new_username

        conn.commit()

    log_activity("update", entity_type="account", entity_id=account_id,
                 description="Updated own login credentials.")
    flash("Login credentials updated.", "success")
    return redirect(url_for("admin.account_settings"))
