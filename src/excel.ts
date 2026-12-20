import ExcelJS from "exceljs";
import type { FinancialReportRow } from "./helpers.js";

export async function buildUsersXlsxBuffer(
  rows: Array<{
    user_id: string;
    first_name: string;
    last_name: string;
    mobile: string;
    alt_mobile: string;
    email: string;
    address: string;
    project_type: string;
    site_location: string;
    site_area: string;
    site_direction: string;
    notes: string;
    quote_count: number;
    project_count: number;
    total_billed: number;
    total_paid: number;
    created_at: string;
  }>
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Clients");

  const headers = [
    "Client ID", "First Name", "Last Name", "Mobile", "Alt Mobile", "Email", "Address",
    "Project Type", "Site Location", "Site Area", "Site Direction", "Notes",
    "Quotations", "Projects", "Total Billed", "Total Received", "Outstanding",
    "Client Since (Created At)",
  ];
  const headerRow = ws.addRow(headers);
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1A365D" } };
    cell.alignment = { horizontal: "center" };
  });

  for (const r of rows) {
    const outstanding = Number(r.total_billed || 0) - Number(r.total_paid || 0);
    ws.addRow([
      r.user_id,
      r.first_name,
      r.last_name,
      r.mobile,
      r.alt_mobile || "",
      r.email || "",
      r.address || "",
      r.project_type || "",
      r.site_location || "",
      r.site_area || "",
      r.site_direction || "",
      r.notes || "",
      r.quote_count,
      r.project_count,
      Math.round(Number(r.total_billed || 0) * 100) / 100,
      Math.round(Number(r.total_paid || 0) * 100) / 100,
      Math.round(outstanding * 100) / 100,
      r.created_at,
    ]);
  }

  const widths = [16, 14, 14, 14, 14, 24, 28, 18, 20, 12, 14, 24, 10, 10, 14, 14, 14, 18];
  widths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

export async function buildFinancialReportXlsxBuffer(
  rows: FinancialReportRow[],
  summary: {
    total_received: number;
    total_gst: number;
    total_net: number;
    total_discount: number;
    payment_count: number;
  },
  dateFrom = "",
  dateTo = ""
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Financial Report");

  const label = !dateFrom && !dateTo ? " (all time)" : ` (${dateFrom || "…"} to ${dateTo || "…"})`;
  ws.mergeCells("A1:F1");
  ws.getCell("A1").value = `Financial / GST Report${label}`;
  ws.getCell("A1").font = { bold: true, size: 14, color: { argb: "FF1E3A8A" } };
  ws.addRow([]);

  for (const [k, v] of [
    ["Total Amount Received", summary.total_received],
    ["Total GST Collected", summary.total_gst],
    ["Net Amount (excl. GST)", summary.total_net],
    ["Total Discount Given (across quotations in range)", summary.total_discount],
    ["Number of Payments", summary.payment_count],
  ]) {
    const row = ws.addRow([k, v]);
    row.getCell(1).font = { bold: true };
  }
  ws.addRow([]);

  const headers = [
    "Payment Date", "Client Name", "Mobile", "Email", "Bill ID", "Bill Date",
    "Payment Method", "Amount Received", "GST Rate %", "GST Amount",
    "Net Amount (excl GST)", "Quotation ID", "Discount on Quotation", "Quotation Total",
  ];
  const headerRow = ws.addRow(headers);
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A8A" } };
    cell.alignment = { horizontal: "center" };
  });

  for (const r of rows) {
    ws.addRow([
      r.payment_date,
      r.client_name,
      r.mobile || "",
      r.email || "",
      r.bill_id,
      r.bill_date,
      r.method || "",
      r.amount_received,
      r.gst_rate || 0,
      r.payment_gst,
      r.payment_net,
      r.quote_id || "",
      r.discount_amount || 0,
      r.quote_total || 0,
    ]);
  }

  const widths = [13, 22, 14, 24, 16, 12, 14, 16, 11, 13, 18, 16, 18, 15];
  widths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

export async function buildBillsExportXlsxBuffer(
  rows: Array<Record<string, unknown>>,
  dateFrom = "",
  dateTo = ""
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Bills");

  const label = !dateFrom && !dateTo ? " (all time)" : ` (${dateFrom || "…"} to ${dateTo || "…"})`;
  ws.mergeCells("A1:F1");
  ws.getCell("A1").value = `Bills Export${label}`;
  ws.getCell("A1").font = { bold: true, size: 14, color: { argb: "FF1E3A8A" } };

  const totalBilled = Math.round(rows.reduce((s, r) => s + Number(r.total_amount || 0), 0) * 100) / 100;
  const totalPaid = Math.round(rows.reduce((s, r) => s + Number(r.amount_paid || 0), 0) * 100) / 100;
  const totalBalance = Math.round(rows.reduce((s, r) => s + Number(r.balance || 0), 0) * 100) / 100;

  ws.addRow([]);
  for (const [k, v] of [
    ["Total Billed", totalBilled],
    ["Total Paid", totalPaid],
    ["Total Outstanding", totalBalance],
    ["Number of Bills", rows.length],
  ]) {
    const row = ws.addRow([k, v]);
    row.getCell(1).font = { bold: true };
  }
  ws.addRow([]);

  const headers = [
    "Bill ID", "Type", "Client", "Mobile", "Email", "Bill Date", "Due Date", "Status",
    "Subtotal", "GST Rate %", "GST Amount", "Total Amount", "Amount Paid", "Balance",
  ];
  const headerRow = ws.addRow(headers);
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A8A" } };
    cell.alignment = { horizontal: "center" };
  });

  for (const r of rows) {
    ws.addRow([
      r.bill_id,
      r.is_final ? "Final GST Invoice" : "Bill",
      r.client_name,
      r.mobile || "",
      r.email || "",
      r.bill_date,
      r.due_date || "",
      String(r.status || "").charAt(0).toUpperCase() + String(r.status || "").slice(1),
      r.subtotal || 0,
      r.gst_rate || 0,
      r.gst_amount || 0,
      r.total_amount || 0,
      r.amount_paid || 0,
      r.balance,
    ]);
  }

  const widths = [16, 16, 22, 14, 24, 12, 12, 12, 13, 11, 13, 14, 13, 13];
  widths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}
