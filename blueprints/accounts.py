from flask import Blueprint, render_template, request, redirect, url_for, flash, jsonify
from werkzeug.security import generate_password_hash

from db import get_db_connection, next_account_id, now_iso, ACCOUNT_ROLES, insert_with_unique_id
from utils.rbac import admin_only, log_activity, current_account_id

accounts_bp = Blueprint("accounts", __name__)

ROLE_LABELS = {
    "admin": "Admin",
    "editor": "Normal User (Read/Write)",
    "viewer": "Viewer (Read-Only)",
}


@accounts_bp.route("/")
@admin_only
def list_accounts():
    with get_db_connection() as conn:
        rows = conn.execute("SELECT * FROM accounts ORDER BY created_at DESC").fetchall()
    accounts_list = [dict(r, role_label=ROLE_LABELS.get(r["role"], r["role"])) for r in rows]
    return render_template(
        "accounts/list.html", active_tab="accounts", accounts_list=accounts_list,
        role_labels=ROLE_LABELS, roles=ACCOUNT_ROLES,
    )


@accounts_bp.route("/create", methods=["POST"])
@admin_only
def create_account():
    full_name = request.form.get("full_name", "").strip()
    username = request.form.get("username", "").strip()
    email = request.form.get("email", "").strip()
    password = request.form.get("password", "")
    role = request.form.get("role", "editor")

    if role not in ACCOUNT_ROLES:
        role = "editor"

    if not full_name or not username or not password:
        flash("Full name, username and password are required.", "error")
        return redirect(url_for("accounts.list_accounts"))
    if len(password) < 6:
        flash("Password should be at least 6 characters.", "error")
        return redirect(url_for("accounts.list_accounts"))

    with get_db_connection() as conn:
        existing = conn.execute("SELECT 1 FROM accounts WHERE username=?", (username,)).fetchone()
        if existing:
            flash("That username is already taken.", "error")
            return redirect(url_for("accounts.list_accounts"))

        now = now_iso()

        def _insert_account(aid_candidate):
            conn.execute(
                """INSERT INTO accounts (account_id, full_name, username, email, password_hash,
                   role, status, created_by, last_login_at, created_at, updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                (aid_candidate, full_name, username, email, generate_password_hash(password),
                 role, "active", current_account_id(), None, now, now),
            )

        account_id = insert_with_unique_id(conn, next_account_id, _insert_account)

    log_activity("create", entity_type="account", entity_id=account_id,
                 description=f"Created {ROLE_LABELS.get(role, role)} account '{username}'.")
    flash(f"Account '{username}' created as {ROLE_LABELS.get(role, role)}.", "success")
    return redirect(url_for("accounts.list_accounts"))


@accounts_bp.route("/<aid>/role", methods=["POST"])
@admin_only
def change_role(aid):
    new_role = request.form.get("role")
    if new_role not in ACCOUNT_ROLES:
        flash("Invalid role.", "error")
        return redirect(url_for("accounts.list_accounts"))

    if aid == current_account_id() and new_role != "admin":
        flash("You can't remove your own admin access.", "error")
        return redirect(url_for("accounts.list_accounts"))

    with get_db_connection() as conn:
        account = conn.execute("SELECT * FROM accounts WHERE account_id=?", (aid,)).fetchone()
        if not account:
            flash("Account not found.", "error")
            return redirect(url_for("accounts.list_accounts"))
        conn.execute(
            "UPDATE accounts SET role=?, updated_at=? WHERE account_id=?", (new_role, now_iso(), aid)
        )
        conn.commit()

    log_activity("update", entity_type="account", entity_id=aid,
                 description=f"Changed role of '{account['username']}' to {ROLE_LABELS.get(new_role, new_role)}.")
    flash(f"Role updated to {ROLE_LABELS.get(new_role, new_role)}.", "success")
    return redirect(url_for("accounts.list_accounts"))


@accounts_bp.route("/<aid>/reset-password", methods=["POST"])
@admin_only
def reset_password(aid):
    new_password = request.form.get("new_password", "")
    if len(new_password) < 6:
        flash("New password should be at least 6 characters.", "error")
        return redirect(url_for("accounts.list_accounts"))

    with get_db_connection() as conn:
        account = conn.execute("SELECT * FROM accounts WHERE account_id=?", (aid,)).fetchone()
        if not account:
            flash("Account not found.", "error")
            return redirect(url_for("accounts.list_accounts"))
        conn.execute(
            "UPDATE accounts SET password_hash=?, updated_at=? WHERE account_id=?",
            (generate_password_hash(new_password), now_iso(), aid),
        )
        conn.commit()

    log_activity("reset_password", entity_type="account", entity_id=aid,
                 description=f"Reset password for '{account['username']}'.")
    flash(f"Password reset for '{account['username']}'.", "success")
    return redirect(url_for("accounts.list_accounts"))


@accounts_bp.route("/<aid>/toggle-status", methods=["POST"])
@admin_only
def toggle_status(aid):
    if aid == current_account_id():
        flash("You can't disable your own account.", "error")
        return redirect(url_for("accounts.list_accounts"))

    with get_db_connection() as conn:
        account = conn.execute("SELECT * FROM accounts WHERE account_id=?", (aid,)).fetchone()
        if not account:
            flash("Account not found.", "error")
            return redirect(url_for("accounts.list_accounts"))
        new_status = "disabled" if account["status"] == "active" else "active"
        conn.execute(
            "UPDATE accounts SET status=?, updated_at=? WHERE account_id=?", (new_status, now_iso(), aid)
        )
        conn.commit()

    log_activity("disable" if new_status == "disabled" else "enable",
                 entity_type="account", entity_id=aid,
                 description=f"{'Disabled' if new_status == 'disabled' else 'Enabled'} account '{account['username']}'.")
    flash(f"Account '{account['username']}' is now {new_status}.", "success")
    return redirect(url_for("accounts.list_accounts"))


@accounts_bp.route("/<aid>/delete", methods=["POST"])
@admin_only
def delete_account(aid):
    if aid == current_account_id():
        flash("You can't delete your own account.", "error")
        return redirect(url_for("accounts.list_accounts"))

    with get_db_connection() as conn:
        account = conn.execute("SELECT * FROM accounts WHERE account_id=?", (aid,)).fetchone()
        if not account:
            flash("Account not found.", "error")
            return redirect(url_for("accounts.list_accounts"))
        remaining_admins = conn.execute(
            "SELECT COUNT(*) FROM accounts WHERE role='admin' AND account_id!=?", (aid,)
        ).fetchone()[0]
        if account["role"] == "admin" and remaining_admins == 0:
            flash("Cannot delete the last remaining admin account.", "error")
            return redirect(url_for("accounts.list_accounts"))
        conn.execute("DELETE FROM accounts WHERE account_id=?", (aid,))
        conn.commit()

    log_activity("delete", entity_type="account", entity_id=aid,
                 description=f"Deleted account '{account['username']}'.")
    flash(f"Account '{account['username']}' deleted.", "success")
    return redirect(url_for("accounts.list_accounts"))


@accounts_bp.route("/activity")
@admin_only
def activity_log():
    action_filter = request.args.get("action", "")
    username_filter = request.args.get("username", "").strip()
    limit = min(int(request.args.get("limit", 200) or 200), 1000)

    query = "SELECT * FROM activity_log WHERE 1=1"
    params = []
    if action_filter:
        query += " AND action=?"
        params.append(action_filter)
    if username_filter:
        query += " AND lower(username) LIKE ?"
        params.append(f"%{username_filter.lower()}%")
    query += " ORDER BY created_at DESC LIMIT ?"
    params.append(limit)

    with get_db_connection() as conn:
        rows = conn.execute(query, params).fetchall()
        distinct_actions = [r[0] for r in conn.execute(
            "SELECT DISTINCT action FROM activity_log ORDER BY action"
        ).fetchall()]

    return render_template(
        "accounts/activity_log.html", active_tab="accounts", logs=[dict(r) for r in rows],
        action_filter=action_filter, username_filter=username_filter,
        distinct_actions=distinct_actions, limit=limit,
    )
