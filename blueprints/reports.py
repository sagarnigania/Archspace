from flask import Blueprint, render_template, request, send_file

from db import get_db_connection
from utils.rbac import admin_only, log_activity
from utils.reports import get_financial_report_rows, summarize_report, build_financial_report_xlsx

reports_bp = Blueprint("reports", __name__)


def _date_args():
    date_from = request.args.get("date_from", "").strip()
    date_to = request.args.get("date_to", "").strip()
    return date_from, date_to


@reports_bp.route("/financial")
@admin_only
def financial_report():
    date_from, date_to = _date_args()
    with get_db_connection() as conn:
        rows = get_financial_report_rows(conn, date_from or None, date_to or None)
    summary = summarize_report(rows)
    return render_template(
        "reports/financial.html", active_tab="reports",
        rows=rows, summary=summary, date_from=date_from, date_to=date_to,
    )


@reports_bp.route("/financial/export.xlsx")
@admin_only
def financial_report_export():
    date_from, date_to = _date_args()
    with get_db_connection() as conn:
        rows = get_financial_report_rows(conn, date_from or None, date_to or None)
    summary = summarize_report(rows)
    buf = build_financial_report_xlsx(rows, summary, date_from, date_to)

    log_activity("export", entity_type="report", description=(
        f"Exported financial/GST report" + (f" ({date_from or '…'} to {date_to or '…'})" if (date_from or date_to) else " (all time)") + "."
    ))

    fname_range = f"_{date_from or 'start'}_to_{date_to or 'now'}" if (date_from or date_to) else "_all_time"
    return send_file(
        buf, as_attachment=True,
        download_name=f"financial_gst_report{fname_range}.xlsx",
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
