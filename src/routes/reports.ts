import { Router } from "express";
import { requireModule } from "../middleware.js";
import { getFinancialReportRows, logActivity, summarizeReport } from "../helpers.js";
import { buildFinancialReportXlsxBuffer } from "../excel.js";

const router = Router();

router.get("/financial", requireModule("reports", "read"), (req, res) => {
  const dateFrom = String(req.query.date_from || "").trim();
  const dateTo = String(req.query.date_to || "").trim();
  const rows = getFinancialReportRows(dateFrom || undefined, dateTo || undefined);
  const summary = summarizeReport(rows);
  res.render("reports/financial", {
    active_tab: "reports",
    rows,
    summary,
    date_from: dateFrom,
    date_to: dateTo,
  });
});

router.get("/financial/export.xlsx", requireModule("reports", "read"), async (req, res) => {
  const dateFrom = String(req.query.date_from || "").trim();
  const dateTo = String(req.query.date_to || "").trim();
  const rows = getFinancialReportRows(dateFrom || undefined, dateTo || undefined);
  const summary = summarizeReport(rows);
  const buf = await buildFinancialReportXlsxBuffer(rows, summary, dateFrom, dateTo);

  logActivity(
    req,
    "export",
    "report",
    null,
    "Exported financial/GST report" +
      (dateFrom || dateTo ? ` (${dateFrom || "…"} to ${dateTo || "…"})` : " (all time)") +
      "."
  );

  const fnameRange = dateFrom || dateTo ? `_${dateFrom || "start"}_to_${dateTo || "now"}` : "_all_time";
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="financial_gst_report${fnameRange}.xlsx"`);
  res.send(buf);
});

export default router;
