import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { Request } from "express";
import { db, nowIso } from "./store.js";

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash) return false;
  if (storedHash.startsWith("$2a$") || storedHash.startsWith("$2b$") || storedHash.startsWith("$2y$")) {
    return bcrypt.compareSync(password, storedHash);
  }
  if (storedHash.startsWith("scrypt:")) {
    const parts = storedHash.split("$");
    if (parts.length !== 3) return false;
    const [methodPart, salt, expectedHex] = parts;
    const methodPieces = methodPart.split(":");
    const N = Number(methodPieces[1] || 32768);
    const r = Number(methodPieces[2] || 8);
    const p = Number(methodPieces[3] || 1);
    try {
      const expected = Buffer.from(expectedHex, "hex");
      const derived = crypto.scryptSync(password, salt, expected.length, {
        N,
        r,
        p,
        maxmem: Math.max(32 * 1024 * 1024, 256 * N * r),
      });
      return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
  if (storedHash.startsWith("pbkdf2:")) {
    const parts = storedHash.split("$");
    if (parts.length !== 3) return false;
    const [methodPart, salt, expectedHex] = parts;
    const methodPieces = methodPart.split(":");
    const digest = methodPieces[1] || "sha256";
    const iterations = Number(methodPieces[2] || 260000);
    try {
      const expected = Buffer.from(expectedHex, "hex");
      const derived = crypto.pbkdf2Sync(password, salt, iterations, expected.length, digest);
      return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
  return false;
}

export function toFloat(value: unknown, fallback = 0.0): number {
  if (value === null || value === undefined) return fallback;
  const s = String(value).replace(/,/g, "").trim();
  if (!s) return fallback;
  const n = Number(s);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(n * 100) / 100;
}

export function fmtMoney(value: unknown): string {
  const n = Number(value);
  const safe = Number.isFinite(n) ? n : 0;
  return safe.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function todayStr(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(dateStr: string, days: number): string {
  const d = dateStr ? new Date(dateStr + "T00:00:00") : new Date();
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    now.setDate(now.getDate() + days);
    return now.toISOString().slice(0, 10);
  }
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fmtFilesize(numBytes: number): string {
  if (!Number.isFinite(numBytes)) return "-";
  const units = ["B", "KB", "MB", "GB"];
  let val = numBytes;
  for (const unit of units) {
    if (val < 1024) {
      return unit === "B" ? `${Math.round(val)} ${unit}` : `${val.toFixed(1)} ${unit}`;
    }
    val /= 1024;
  }
  return `${val.toFixed(1)} TB`;
}

export const QUOTE_STATUS_LABELS: Record<string, [string, string]> = {
  draft: ["Draft", "slate"],
  sent: ["Sent", "blue"],
  accepted: ["Accepted", "emerald"],
  rejected: ["Rejected", "red"],
  expired: ["Expired", "amber"],
};

export const PROJECT_STATUS_LABELS: Record<string, [string, string]> = {
  planning: ["Planning", "slate"],
  design: ["Design", "blue"],
  approval: ["Approval Pending", "amber"],
  execution: ["Execution", "indigo"],
  on_hold: ["On Hold", "red"],
  completed: ["Completed", "emerald"],
  cancelled: ["Cancelled", "slate"],
};

export const BILL_STATUS_LABELS: Record<string, [string, string]> = {
  unpaid: ["Unpaid", "red"],
  partial: ["Partially Paid", "amber"],
  paid: ["Paid", "emerald"],
  overdue: ["Overdue", "red"],
  cancelled: ["Cancelled", "slate"],
};

export const BADGE_COLOR_CLASSES: Record<string, string> = {
  slate: "bg-slate-100 text-slate-700 border-slate-300",
  blue: "bg-blue-100 text-blue-700 border-blue-300",
  emerald: "bg-emerald-100 text-emerald-700 border-emerald-300",
  red: "bg-red-100 text-red-700 border-red-300",
  amber: "bg-amber-100 text-amber-700 border-amber-300",
  indigo: "bg-indigo-100 text-indigo-700 border-indigo-300",
};

export function statusBadge(kind: "quote" | "project" | "bill", status: string) {
  const mapping =
    kind === "quote"
      ? QUOTE_STATUS_LABELS
      : kind === "project"
      ? PROJECT_STATUS_LABELS
      : BILL_STATUS_LABELS;
  const entry = mapping[status] || [status.charAt(0).toUpperCase() + status.slice(1), "slate"];
  return {
    label: entry[0],
    classes: BADGE_COLOR_CLASSES[entry[1]] || BADGE_COLOR_CLASSES.slate,
  };
}

export function recomputeBillStatus(
  totalAmount: number,
  amountPaid: number,
  dueDate?: string | null
): "unpaid" | "partial" | "paid" | "overdue" {
  const total = Number(totalAmount || 0);
  const paid = Number(amountPaid || 0);
  let status: "unpaid" | "partial" | "paid" = "unpaid";
  if (paid <= 0) status = "unpaid";
  else if (paid < total - 0.009) status = "partial";
  else return "paid";

  if (dueDate) {
    const due = new Date(dueDate + "T00:00:00");
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (!Number.isNaN(due.getTime()) && due < today) {
      return "overdue";
    }
  }
  return status;
}

export function computeQuotationTotals(
  itemAmountsRaw: number[],
  discountType: string,
  discountValue: number,
  gstRate: number,
  gstInclusive: boolean
) {
  const rawSum = Math.round(itemAmountsRaw.reduce((a, b) => a + b, 0) * 100) / 100;
  let discountAmount = 0;
  if (discountType === "percent") {
    discountAmount = Math.round(rawSum * (discountValue / 100) * 100) / 100;
  } else if (discountType === "amount") {
    discountAmount = Math.round(Math.min(discountValue, rawSum) * 100) / 100;
  }
  const discountedSum = Math.round((rawSum - discountAmount) * 100) / 100;

  let subtotal: number;
  let gstAmount: number;
  let totalAmount: number;

  if (gstInclusive && gstRate > 0) {
    totalAmount = discountedSum;
    subtotal = Math.round((totalAmount / (1 + gstRate / 100)) * 100) / 100;
    gstAmount = Math.round((totalAmount - subtotal) * 100) / 100;
  } else {
    subtotal = discountedSum;
    gstAmount = Math.round(((subtotal * gstRate) / 100) * 100) / 100;
    totalAmount = Math.round((subtotal + gstAmount) * 100) / 100;
  }

  return {
    raw_sum: rawSum,
    discount_amount: discountAmount,
    subtotal,
    gst_amount: gstAmount,
    total_amount: totalAmount,
  };
}

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
}

function threeDigits(n: number): string {
  if (n === 0) return "";
  if (n < 100) return twoDigits(n);
  const h = ONES[Math.floor(n / 100)] + " Hundred";
  const rem = n % 100;
  return rem ? `${h} ${twoDigits(rem)}` : h;
}

export function amountToWordsInr(amount: number): string {
  const safe = Math.max(0, Number(amount) || 0);
  const whole = Math.floor(safe);
  const paise = Math.round((safe - whole) * 100);

  if (whole === 0 && paise === 0) return "Rupees Zero Only";

  const parts: string[] = [];
  let rem = whole;
  const crore = Math.floor(rem / 10000000);
  rem %= 10000000;
  const lakh = Math.floor(rem / 100000);
  rem %= 100000;
  const thousand = Math.floor(rem / 1000);
  rem %= 1000;

  if (crore) parts.push(`${threeDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (rem) parts.push(threeDigits(rem));

  let res = `Rupees ${parts.join(" ") || "Zero"}`;
  if (paise > 0) {
    res += ` and ${twoDigits(paise)} Paise`;
  }
  return res + " Only";
}

export interface FinancialReportRow {
  payment_id: number;
  payment_date: string;
  amount_received: number;
  method: string;
  bill_id: string;
  bill_date: string;
  gst_rate: number;
  bill_gst_amount: number;
  bill_subtotal: number;
  bill_total: number;
  is_final: number;
  user_id: string;
  first_name: string;
  last_name: string;
  mobile: string;
  email: string;
  quote_id: string | null;
  discount_type: string | null;
  discount_value: number | null;
  discount_amount: number | null;
  quote_total: number | null;
  client_name: string;
  payment_gst: number;
  payment_net: number;
}

export function getFinancialReportRows(
  dateFrom?: string,
  dateTo?: string,
  userId?: string
): FinancialReportRow[] {
  const rows: FinancialReportRow[] = [];
  for (const p of db.payments.values()) {
    if (dateFrom && p.payment_date < dateFrom) continue;
    if (dateTo && p.payment_date > dateTo) continue;
    const bill = db.bills.get(p.bill_id);
    if (!bill) continue;
    const user = db.users.get(bill.user_id);
    if (!user) continue;
    if (userId && user.user_id !== userId) continue;
    const quote = bill.quote_id ? db.quotations.get(bill.quote_id) : undefined;

    const billTotal = bill.total_amount || 0;
    const billGst = bill.gst_amount || 0;
    const ratio = billTotal > 0 ? billGst / billTotal : 0;
    const paymentGst = Math.round(p.amount * ratio * 100) / 100;
    const paymentNet = Math.round((p.amount - paymentGst) * 100) / 100;

    rows.push({
      payment_id: p.payment_id,
      payment_date: p.payment_date,
      amount_received: p.amount,
      method: p.method,
      bill_id: bill.bill_id,
      bill_date: bill.bill_date,
      gst_rate: bill.gst_rate,
      bill_gst_amount: bill.gst_amount,
      bill_subtotal: bill.subtotal,
      bill_total: bill.total_amount,
      is_final: bill.is_final,
      user_id: user.user_id,
      first_name: user.first_name,
      last_name: user.last_name,
      mobile: user.mobile,
      email: user.email,
      quote_id: quote ? quote.quote_id : null,
      discount_type: quote ? quote.discount_type : null,
      discount_value: quote ? quote.discount_value : null,
      discount_amount: quote ? quote.discount_amount : null,
      quote_total: quote ? quote.total_amount : null,
      client_name: `${user.first_name} ${user.last_name}`,
      payment_gst: paymentGst,
      payment_net: paymentNet,
    });
  }
  rows.sort((a, b) =>
    b.payment_date !== a.payment_date
      ? b.payment_date.localeCompare(a.payment_date)
      : b.payment_id - a.payment_id
  );
  return rows;
}

export function summarizeReport(rows: FinancialReportRow[]) {
  const total_received = Math.round(rows.reduce((s, r) => s + r.amount_received, 0) * 100) / 100;
  const total_gst = Math.round(rows.reduce((s, r) => s + r.payment_gst, 0) * 100) / 100;
  const total_net = Math.round(rows.reduce((s, r) => s + r.payment_net, 0) * 100) / 100;
  const seenQuotes = new Map<string, number>();
  for (const r of rows) {
    if (r.quote_id) {
      seenQuotes.set(r.quote_id, r.discount_amount || 0);
    }
  }
  let discSum = 0;
  for (const v of seenQuotes.values()) discSum += v;
  const total_discount = Math.round(discSum * 100) / 100;
  return {
    total_received,
    total_gst,
    total_net,
    total_discount,
    payment_count: rows.length,
    quote_count: seenQuotes.size,
  };
}

export function getBillsExportRows(dateFrom?: string, dateTo?: string) {
  const rows: Array<Record<string, unknown>> = [];
  for (const b of db.bills.values()) {
    if (dateFrom && b.bill_date < dateFrom) continue;
    if (dateTo && b.bill_date > dateTo) continue;
    const u = db.users.get(b.user_id);
    rows.push({
      ...b,
      first_name: u?.first_name || "",
      last_name: u?.last_name || "",
      mobile: u?.mobile || "",
      email: u?.email || "",
      client_name: u ? `${u.first_name} ${u.last_name}` : "",
      balance: (b.total_amount || 0) - (b.amount_paid || 0),
    });
  }
  rows.sort((a, b) =>
    String(b.bill_date).localeCompare(String(a.bill_date)) ||
    String(b.bill_id).localeCompare(String(a.bill_id))
  );
  return rows;
}

export function logActivity(
  req: Request,
  action: string,
  entityType: string | null = null,
  entityId: string | null = null,
  description = ""
) {
  try {
    const sess = req.session as unknown as Record<string, unknown>;
    db.activityLog.unshift({
      id: db.seq.activity++,
      account_id: (sess?.account_id as string) || null,
      username: (sess?.username as string) || null,
      role: (sess?.role as string) || null,
      action,
      entity_type: entityType,
      entity_id: entityId,
      description,
      ip_address: req.ip || req.socket?.remoteAddress || null,
      created_at: nowIso(),
    });
  } catch {
    // non-fatal
  }
}

export function addFlash(req: Request, category: "success" | "error" | "warning", message: string) {
  const sess = req.session as unknown as { flashes?: Array<{ category: string; message: string }> };
  if (!sess.flashes) sess.flashes = [];
  sess.flashes.push({ category, message });
}

export function allowedImageFilename(filename: string): boolean {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  return ["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext);
}

export function allowedDrawingFilename(filename: string): boolean {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  return ["dwg", "dxf", "pdf", "png", "jpg", "jpeg", "webp", "tif", "tiff", "zip", "rvt", "skp"].includes(ext);
}

export function isEmailConfigured(config: Record<string, string>): boolean {
  return Boolean(config.smtp_host && config.smtp_username && config.smtp_password);
}

export function isWhatsappConfigured(config: Record<string, string>): boolean {
  return Boolean(config.whatsapp_phone_number_id && config.whatsapp_access_token);
}
