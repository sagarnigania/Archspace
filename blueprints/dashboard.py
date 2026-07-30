from datetime import datetime, timedelta

from flask import Blueprint, render_template, request

from db import get_db_connection
from utils.helpers import status_badge
from utils.rbac import current_role

dashboard_bp = Blueprint("dashboard", __name__)


def _default_range():
    today = datetime.now()
    start = (today.replace(day=1) - timedelta(days=365)).replace(day=1)
    return start.strftime("%Y-%m-%d"), today.strftime("%Y-%m-%d")


@dashboard_bp.route("/")
def home():
    quick = request.args.get("range", "")  # '7d' | '30d' | '90d' | 'ytd' | '12m' | 'all' | '' (custom)
    date_from = request.args.get("date_from", "")
    date_to = request.args.get("date_to", "")

    today = datetime.now()
    if quick and quick != "custom":
        date_to = today.strftime("%Y-%m-%d")
        if quick == "7d":
            date_from = (today - timedelta(days=7)).strftime("%Y-%m-%d")
        elif quick == "30d":
            date_from = (today - timedelta(days=30)).strftime("%Y-%m-%d")
        elif quick == "90d":
            date_from = (today - timedelta(days=90)).strftime("%Y-%m-%d")
        elif quick == "ytd":
            date_from = today.replace(month=1, day=1).strftime("%Y-%m-%d")
        elif quick == "12m":
            date_from = (today.replace(day=1) - timedelta(days=365)).replace(day=1).strftime("%Y-%m-%d")
        elif quick == "all":
            date_from, date_to = "2000-01-01", "9999-12-31"
    elif not date_from and not date_to:
        date_from, date_to = _default_range()
        quick = "12m"

    if not date_from:
        date_from = "2000-01-01"
    if not date_to:
        date_to = "9999-12-31"

    period_start, period_end = date_from, date_to

    with get_db_connection() as conn:
        total_clients = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]

        total_quotes = conn.execute("SELECT COUNT(*) FROM quotations").fetchone()[0]
        accepted_quotes = conn.execute(
            "SELECT COUNT(*) FROM quotations WHERE status='accepted'"
        ).fetchone()[0]
        conversion_rate = (accepted_quotes / total_quotes * 100) if total_quotes else 0

        project_status_rows = conn.execute(
            "SELECT status, COUNT(*) AS c FROM projects GROUP BY status"
        ).fetchall()
        project_status_counts = {r["status"]: r["c"] for r in project_status_rows}
        total_projects = sum(project_status_counts.values())
        active_projects = sum(
            v for k, v in project_status_counts.items()
            if k in ("planning", "design", "approval", "execution")
        )

        total_revenue = conn.execute("SELECT COALESCE(SUM(amount),0) FROM payments").fetchone()[0]
        total_outstanding = conn.execute(
            "SELECT COALESCE(SUM(total_amount - amount_paid),0) FROM bills WHERE status NOT IN ('cancelled')"
        ).fetchone()[0]

        # --- Range-filtered figures ---
        period_revenue = conn.execute(
            "SELECT COALESCE(SUM(amount),0) FROM payments WHERE payment_date BETWEEN ? AND ?",
            (period_start, period_end),
        ).fetchone()[0]
        period_quotes = conn.execute(
            "SELECT COUNT(*) FROM quotations WHERE quote_date BETWEEN ? AND ?",
            (period_start, period_end),
        ).fetchone()[0]
        period_bills = conn.execute(
            "SELECT COUNT(*) FROM bills WHERE bill_date BETWEEN ? AND ?",
            (period_start, period_end),
        ).fetchone()[0]
        period_new_clients = conn.execute(
            "SELECT COUNT(*) FROM users WHERE substr(created_at,1,10) BETWEEN ? AND ?",
            (period_start, period_end),
        ).fetchone()[0]

        # --- Monthly revenue within the selected range (or last 12 months if 'all') ---
        monthly_rows = conn.execute(
            """SELECT strftime('%Y-%m', payment_date) AS ym, SUM(amount) AS total
               FROM payments WHERE payment_date BETWEEN ? AND ? GROUP BY ym ORDER BY ym""",
            (period_start, period_end),
        ).fetchall()
        monthly_map = {r["ym"]: r["total"] for r in monthly_rows}

        if quick == "all" and monthly_map:
            months_sorted = sorted(monthly_map.keys())
        else:
            # Always show a contiguous month axis spanning the selected range
            # (capped to the last 24 months so the chart stays readable).
            try:
                start_dt = datetime.strptime(period_start, "%Y-%m-%d").replace(day=1)
            except ValueError:
                start_dt = today.replace(day=1) - timedelta(days=365)
            try:
                end_dt = datetime.strptime(period_end, "%Y-%m-%d").replace(day=1)
            except ValueError:
                end_dt = today.replace(day=1)
            months_sorted = []
            cursor = start_dt
            guard = 0
            while cursor <= end_dt and guard < 24:
                months_sorted.append(cursor.strftime("%Y-%m"))
                cursor = (cursor.replace(day=28) + timedelta(days=4)).replace(day=1)
                guard += 1
            if len(months_sorted) > 24:
                months_sorted = months_sorted[-24:]

        month_labels = [datetime.strptime(ym, "%Y-%m").strftime("%b %y") for ym in months_sorted]
        month_values = [round(monthly_map.get(ym, 0), 2) for ym in months_sorted]
        months_with_revenue = [v for v in month_values if v > 0]
        monthly_average = round(sum(month_values) / len(month_values), 2) if month_values else 0.0

        # --- Yearly revenue (all-time, for the year-over-year picture) ---
        yearly_rows = conn.execute(
            """SELECT strftime('%Y', payment_date) AS yr, SUM(amount) AS total
               FROM payments GROUP BY yr ORDER BY yr"""
        ).fetchall()
        year_labels = [r["yr"] for r in yearly_rows]
        year_values = [round(r["total"] or 0, 2) for r in yearly_rows]

        # --- Quotation funnel ---
        quote_status_rows = conn.execute(
            "SELECT status, COUNT(*) AS c FROM quotations GROUP BY status"
        ).fetchall()
        quote_status_labels = [r["status"].capitalize() for r in quote_status_rows]
        quote_status_values = [r["c"] for r in quote_status_rows]

        # --- Bill status breakdown ---
        bill_status_rows = conn.execute(
            "SELECT status, COUNT(*) AS c FROM bills GROUP BY status"
        ).fetchall()
        bill_status_labels = [r["status"].capitalize() for r in bill_status_rows]
        bill_status_values = [r["c"] for r in bill_status_rows]

        # --- Payment method breakdown ---
        method_rows = conn.execute(
            """SELECT COALESCE(NULLIF(TRIM(method), ''), 'Unspecified') AS method, SUM(amount) AS total
               FROM payments WHERE payment_date BETWEEN ? AND ? GROUP BY method ORDER BY total DESC""",
            (period_start, period_end),
        ).fetchall()
        method_labels = [r["method"] for r in method_rows]
        method_values = [round(r["total"] or 0, 2) for r in method_rows]

        overdue_bills = conn.execute(
            """SELECT b.*, u.first_name, u.last_name FROM bills b
               JOIN users u ON b.user_id = u.user_id
               WHERE b.status = 'overdue' ORDER BY b.due_date ASC LIMIT 8"""
        ).fetchall()

        top_clients = conn.execute(
            """SELECT u.user_id, u.first_name, u.last_name, COALESCE(SUM(p.amount),0) AS revenue
               FROM users u
               JOIN bills b ON b.user_id = u.user_id
               JOIN payments p ON p.bill_id = b.bill_id
               GROUP BY u.user_id ORDER BY revenue DESC LIMIT 5"""
        ).fetchall()

        recent_quotes = conn.execute(
            "SELECT * FROM quotations ORDER BY created_at DESC LIMIT 5"
        ).fetchall()
        recent_projects = conn.execute(
            """SELECT p.*, u.first_name, u.last_name FROM projects p
               JOIN users u ON p.user_id = u.user_id ORDER BY p.updated_at DESC LIMIT 5"""
        ).fetchall()
        recent_bills = conn.execute(
            """SELECT b.*, u.first_name, u.last_name FROM bills b
               JOIN users u ON b.user_id = u.user_id ORDER BY b.created_at DESC LIMIT 5"""
        ).fetchall()

        # --- Per-project collection overview: quoted vs billed vs collected ---
        project_collections = conn.execute(
            """SELECT p.project_id, p.title, p.status, p.budget, u.first_name, u.last_name,
                      COALESCE((SELECT SUM(total_amount) FROM bills WHERE project_id=p.project_id AND status!='cancelled'),0) AS billed,
                      COALESCE((SELECT SUM(amount_paid) FROM bills WHERE project_id=p.project_id AND status!='cancelled'),0) AS collected
               FROM projects p JOIN users u ON p.user_id = u.user_id
               WHERE p.status != 'cancelled'
               ORDER BY (COALESCE((SELECT SUM(total_amount) FROM bills WHERE project_id=p.project_id AND status!='cancelled'),0)
                         - COALESCE((SELECT SUM(amount_paid) FROM bills WHERE project_id=p.project_id AND status!='cancelled'),0)) DESC
               LIMIT 10"""
        ).fetchall()

        # --- Upcoming payment reminders ---
        upcoming_reminders = conn.execute(
            """SELECT r.*, b.bill_id, u.first_name, u.last_name, u.user_id
               FROM payment_reminders r
               JOIN bills b ON r.bill_id = b.bill_id
               JOIN users u ON b.user_id = u.user_id
               WHERE r.status = 'pending'
               ORDER BY r.due_date ASC LIMIT 10"""
        ).fetchall()

    recent_quotes = [dict(r, badge=status_badge("quote", r["status"])) for r in recent_quotes]
    recent_projects = [dict(r, badge=status_badge("project", r["status"])) for r in recent_projects]
    recent_bills = [
        dict(r, badge=status_badge("bill", r["status"]), balance=(r["total_amount"] - r["amount_paid"]))
        for r in recent_bills
    ]
    overdue_bills = [dict(r, balance=(r["total_amount"] - r["amount_paid"])) for r in overdue_bills]
    project_collections = [
        dict(r, pending=(r["billed"] - r["collected"])) for r in project_collections
    ]
    today_str = today.strftime("%Y-%m-%d")
    upcoming_reminders = [dict(r, is_overdue=(r["due_date"] < today_str)) for r in upcoming_reminders]

    project_status_display = {
        "planning": "Planning", "design": "Design", "approval": "Approval Pending",
        "execution": "Execution", "on_hold": "On Hold", "completed": "Completed",
        "cancelled": "Cancelled",
    }
    project_chart_labels = [project_status_display.get(k, k) for k in project_status_counts]
    project_chart_values = list(project_status_counts.values())

    range_label = {
        "7d": "Last 7 Days", "30d": "Last 30 Days", "90d": "Last 90 Days",
        "ytd": "Year to Date", "12m": "Last 12 Months", "all": "All Time",
    }.get(quick, f"{date_from} → {date_to}")

    # --- GST panel (admin-only; same period range as the rest of the dashboard) ---
    gst_summary = None
    if current_role() == "admin":
        from utils.reports import get_financial_report_rows, summarize_report
        gst_rows = get_financial_report_rows(conn, period_start, period_end)
        gst_summary = summarize_report(gst_rows)

    return render_template(
        "dashboard.html", active_tab="dashboard",
        total_clients=total_clients, total_quotes=total_quotes,
        accepted_quotes=accepted_quotes, conversion_rate=conversion_rate,
        total_projects=total_projects, active_projects=active_projects,
        project_chart_labels=project_chart_labels, project_chart_values=project_chart_values,
        total_revenue=total_revenue, total_outstanding=total_outstanding,
        overdue_bills=overdue_bills, top_clients=top_clients,
        month_labels=month_labels, month_values=month_values, monthly_average=monthly_average,
        year_labels=year_labels, year_values=year_values,
        quote_status_labels=quote_status_labels, quote_status_values=quote_status_values,
        bill_status_labels=bill_status_labels, bill_status_values=bill_status_values,
        method_labels=method_labels, method_values=method_values,
        recent_quotes=recent_quotes, recent_projects=recent_projects, recent_bills=recent_bills,
        project_collections=project_collections, upcoming_reminders=upcoming_reminders,
        quick=quick, date_from=date_from if date_from != "2000-01-01" else "",
        date_to=date_to if date_to != "9999-12-31" else "",
        period_label=range_label,
        period_revenue=period_revenue, period_quotes=period_quotes,
        period_bills=period_bills, period_new_clients=period_new_clients,
        gst_summary=gst_summary, gst_date_from=period_start, gst_date_to=period_end,
    )
