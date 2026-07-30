"""
Role-based access control helpers.

Three roles exist for staff/login accounts (see the `accounts` table):
  - admin  : full access to everything, incl. managing accounts, the
             activity log, firm settings, and approving/rejecting quotations
             that other users have marked as sent.
  - editor : the "normal user" role - read/write on Clients, Quotations,
             Projects and Bills, with a few carve-outs (see blueprints).
  - viewer : read-only role across the whole app.

This module intentionally centralises the enforcement so every blueprint
uses the same source of truth instead of re-implementing checks.
"""
from functools import wraps

from flask import session, redirect, url_for, flash, request, abort

from db import get_db_connection, log_activity as _log_activity

ADMIN = "admin"
EDITOR = "editor"
VIEWER = "viewer"
ALL_ROLES = (ADMIN, EDITOR, VIEWER)


def current_role():
    return session.get("role", VIEWER)


def current_account_id():
    return session.get("account_id")


def current_username():
    return session.get("username")


def is_admin():
    return current_role() == ADMIN


def is_editor():
    return current_role() == EDITOR


def is_viewer():
    return current_role() == VIEWER


def can_write():
    """True for roles that may create/edit/delete at least some modules."""
    return current_role() in (ADMIN, EDITOR)


def require_role(*roles):
    """Only allow the given roles to reach this view. Anyone else is bounced
    back with a flash message (never a hard 403, to keep the UI friendly)."""
    def decorator(f):
        @wraps(f)
        def wrapper(*args, **kwargs):
            if current_role() not in roles:
                flash("You don't have permission to do that.", "error")
                return redirect(request.referrer or url_for("dashboard.home"))
            return f(*args, **kwargs)
        return wrapper
    return decorator


def admin_only(f):
    return require_role(ADMIN)(f)


def block_viewer(f):
    """Convenience decorator for the very common "editors and admins may
    write, viewers may only look" rule."""
    return require_role(ADMIN, EDITOR)(f)


def log_activity(action, entity_type=None, entity_id=None, description=""):
    """Fire-and-forget activity log write using the current session + request
    context. Opens its own short-lived connection so callers don't need to
    thread one through."""
    try:
        with get_db_connection() as conn:
            _log_activity(
                conn, action, entity_type=entity_type, entity_id=entity_id,
                description=description,
                account_id=current_account_id(), username=current_username(),
                role=current_role(), ip_address=request.remote_addr,
            )
            conn.commit()
    except Exception:
        # Activity logging must never break the actual feature it's attached to.
        pass
