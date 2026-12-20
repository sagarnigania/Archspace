import { Router } from "express";
import multer from "multer";
import { db, getConfigObject, nextInvoiceId, nowIso, type Bill, type Payment } from "../store.js";
import {
  addDays,
  addFlash,
  allowedImageFilename,
  amountToWordsInr,
  fmtMoney,
  getBillsExportRows,
  logActivity,
  recomputeBillStatus,
  statusBadge,
  todayStr,
  toFloat,
} from "../helpers.js";
import { adminOnly, hasModuleAccess, requireModule } from "../middleware.js";
import { buildBillPdfBuffer, buildPaymentReceiptPdfBuffer, buildPaymentReminderPdfBuffer } from "../pdf.js";
import { buildBillsExportXlsxBuffer } from "../excel.js";
import { sendEmailWithConfig, sendWhatsappWithConfig } from "../comms.js";
import { buildQueryHref, DATE_RANGE_OPTIONS, paginate, resolveDateRangeWindow } from "../pagination.js";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

router.use((req, res, next) => {
  const isReminderRoute = req.path.startsWith("/reminders/");
  const isSendPreview = req.method === "GET" && (req.path.includes("/email") || req.path.includes("/whatsapp")) && req.path.includes("/preview");
  const level = req.method !== "GET" || isSendPreview ? "write" : "read";
  if (isReminderRoute) {
    if (hasModuleAccess(req, "reminders", level) || hasModuleAccess(req, "bills", level)) {
      return next();
    }
    return requireModule("reminders", level)(req, res, next);
  }
  return requireModule("bills", level)(req, res, next);
});

function asArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((v) => String(v ?? ""));
  if (val === undefined || val === null) return [];
  return [String(val)];
}

function remainingQuotableAmount(projectId?: string, quoteId?: string): [number | null, string | null] {
  if (projectId) {
    const proj = db.projects.get(projectId);
    if (!proj) return [null, null];
    const alreadyBilled = Array.from(db.bills.values())
      .filter((b) => b.project_id === projectId && b.status !== "cancelled")
      .reduce((s, b) => s + b.total_amount, 0);
    const remaining = Math.round((Number(proj.budget || 0) - alreadyBilled) * 100) / 100;
    return [remaining > 0 ? remaining : 0, proj.quote_id || quoteId || null];
  }
  if (quoteId) {
    const q = db.quotations.get(quoteId);
    if (q) return [q.total_amount, quoteId];
  }
  return [null, quoteId || null];
}

router.get("/", (req, res) => {
  const statusFilter = String(req.query.status || "");
  const dateRangeRaw = String(req.query.date_range || "");
  const sortMode = String(req.query.sort || "newest");
  const searchQ = String(req.query.q || "").trim();
  const qLower = searchQ.toLowerCase();
  const dateWin = resolveDateRangeWindow(dateRangeRaw);

  const allBills = Array.from(db.bills.values()).map((b) => {
    const u = db.users.get(b.user_id);
    return {
      ...b,
      first_name: u?.first_name || "",
      last_name: u?.last_name || "",
      badge: statusBadge("bill", b.status),
      balance: b.total_amount - b.amount_paid,
    };
  });

  const counts = {
    all: allBills.length,
    open: allBills.filter((b) => ["unpaid", "partial", "overdue"].includes(b.status)).length,
    unpaid: allBills.filter((b) => b.status === "unpaid").length,
    partial: allBills.filter((b) => b.status === "partial").length,
    overdue: allBills.filter((b) => b.status === "overdue").length,
    paid: allBills.filter((b) => b.status === "paid").length,
    cancelled: allBills.filter((b) => b.status === "cancelled").length,
  };

  let billsList = [...allBills];
  if (statusFilter === "open") {
    billsList = billsList.filter((b) => ["unpaid", "partial", "overdue"].includes(b.status));
  } else if (statusFilter) {
    billsList = billsList.filter((b) => b.status === statusFilter);
  }
  if (dateWin.from) billsList = billsList.filter((b) => (b.bill_date || b.created_at.slice(0, 10)) >= dateWin.from);
  if (dateWin.to) billsList = billsList.filter((b) => (b.bill_date || b.created_at.slice(0, 10)) <= dateWin.to);
  if (qLower) {
    billsList = billsList.filter((b) =>
      `${b.first_name} ${b.last_name} ${b.bill_id} ${b.user_id} ${b.project_id || ""}`
        .toLowerCase()
        .includes(qLower)
    );
  }

  if (sortMode === "balance_high") billsList.sort((a, b) => b.balance - a.balance);
  else if (sortMode === "amount_high") billsList.sort((a, b) => b.total_amount - a.total_amount);
  else if (sortMode === "due_soon") {
    billsList.sort((a, b) => String(a.due_date || "9999-12-31").localeCompare(String(b.due_date || "9999-12-31")));
  } else if (sortMode === "oldest") {
    billsList.sort((a, b) => a.created_at.localeCompare(b.created_at));
  } else {
    billsList.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  const totalBalanceShown = billsList
    .filter((b) => b.status !== "cancelled")
    .reduce((s, b) => s + Math.max(0, b.balance), 0);

  const pagination = paginate(billsList, req.query.page, req.query.per_page, 12);
  const queryParams = {
    q: searchQ,
    status: statusFilter,
    date_range: dateWin.key,
    sort: sortMode !== "newest" ? sortMode : "",
    per_page: pagination.per_page,
  };

  res.render("bills/list", {
    active_tab: "bills",
    bills_list: pagination.items,
    pagination,
    counts,
    total_balance_shown: totalBalanceShown,
    date_range_options: DATE_RANGE_OPTIONS,
    date_range: dateWin.key,
    sort_mode: sortMode,
    status_filter: statusFilter,
    search_q: searchQ,
    page_href: (overrides: Record<string, string | number | null | undefined>) =>
      buildQueryHref("/bills", queryParams, overrides),
  });
});

router.get("/export.xlsx", adminOnly, async (req, res) => {
  const dateFrom = String(req.query.date_from || "").trim();
  const dateTo = String(req.query.date_to || "").trim();
  const rows = getBillsExportRows(dateFrom || undefined, dateTo || undefined);
  const buf = await buildBillsExportXlsxBuffer(rows, dateFrom, dateTo);
  logActivity(
    req,
    "export",
    "bills",
    null,
    "Exported bills" + (dateFrom || dateTo ? ` (${dateFrom || "…"} to ${dateTo || "…"})` : " (all time)") + "."
  );
  const fnameRange = dateFrom || dateTo ? `_${dateFrom || "start"}_to_${dateTo || "now"}` : "_all_time";
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="bills_export${fnameRange}.xlsx"`);
  return res.send(buf);
});

router.get("/new", (req, res) => {
  let userId = String(req.query.user_id || "");
  const projectId = String(req.query.project_id || "");
  let quoteId = String(req.query.quote_id || "");

  const config = getConfigObject();
  const recentUsers = Array.from(db.users.values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 20);
  const projectsList = Array.from(db.projects.values()).sort((a, b) =>
    b.created_at.localeCompare(a.created_at)
  );

  let prefillItems: Array<[string, string]> = [];
  let prefillDesc = "";
  let quote = null;
  let quoteLinked = false;

  if (projectId) {
    const proj = db.projects.get(projectId);
    if (proj) {
      quoteId = quoteId || proj.quote_id || "";
      if (!userId) userId = proj.user_id;
      const [remaining, resolvedQid] = remainingQuotableAmount(projectId);
      quoteId = resolvedQid || quoteId;
      const label = quoteId
        ? `Project Contract Amount (balance as per Quotation ${quoteId})`
        : "Project Contract Amount (balance)";
      prefillItems = [[label, Number(remaining || 0).toFixed(2)]];
      prefillDesc = `Billing for project ${projectId}`;
      quoteLinked = true;
    }
  } else if (quoteId) {
    const q = db.quotations.get(quoteId);
    if (q) {
      prefillItems = [[`Project Contract Amount (as per Quotation ${quoteId})`, q.total_amount.toFixed(2)]];
      prefillDesc = `Billing against quotation ${quoteId}`;
      quoteLinked = true;
      if (!userId) userId = q.user_id || "";
    }
  }

  if (quoteId) {
    quote = db.quotations.get(quoteId) || null;
  }

  const recentUsersJson = recentUsers.map((u) => ({
    user_id: u.user_id,
    label: `${u.first_name} ${u.last_name}`,
    sublabel: `${u.user_id} · ${u.mobile || ""}`,
  }));

  res.render("bills/form", {
    active_tab: "bills",
    config,
    recent_users_json: recentUsersJson,
    projects_list: projectsList,
    prefill_user: userId,
    prefill_project: projectId,
    prefill_quote: quoteId,
    prefill_items: prefillItems,
    prefill_desc: prefillDesc,
    prefill_gst: config.gst_rate || "0",
    quote,
    quote_linked: quoteLinked,
    items_locked: false,
    today_date: todayStr(),
  });
});

router.post("/create", (req, res) => {
  const userId = String(req.body.user_id || "");
  if (!userId) {
    addFlash(req, "error", "Please select a client for this bill.");
    return res.redirect("/bills/new");
  }
  const client = db.users.get(userId);
  if (!client) {
    addFlash(req, "error", "Selected client not found.");
    return res.redirect("/bills/new");
  }

  const projectId = req.body.project_id ? String(req.body.project_id) : null;
  let quoteId = req.body.quote_id ? String(req.body.quote_id) : null;

  const itemDescs = asArray(req.body["item_desc[]"] ?? req.body.item_desc);
  const itemAmounts = asArray(req.body["item_amount[]"] ?? req.body.item_amount);
  const items: Array<[string, number]> = [];
  for (let i = 0; i < itemDescs.length; i++) {
    const d = (itemDescs[i] || "").trim();
    if (!d) continue;
    items.push([d, toFloat(itemAmounts[i])]);
  }
  if (!items.length) {
    addFlash(req, "error", "Add at least one billing line item.");
    return res.redirect("/bills/new");
  }

  const itemsTotal = Math.round(items.reduce((s, [, a]) => s + a, 0) * 100) / 100;
  let subtotal = itemsTotal;
  let gstRate = 0;
  let gstAmount = 0;
  let totalAmount = itemsTotal;

  if (quoteId || projectId) {
    if (projectId && !quoteId) {
      const proj = db.projects.get(projectId);
      quoteId = proj?.quote_id || null;
    }
  } else {
    gstRate = toFloat(req.body.gst_rate, 0);
    gstAmount = Math.round(((subtotal * gstRate) / 100) * 100) / 100;
    totalAmount = Math.round((subtotal + gstAmount) * 100) / 100;
  }

  const showQuoteBreakdown =
    quoteId && items.length === 1 && items[0][0].includes("Project Contract Amount") ? 1 : 0;

  const now = nowIso();
  const billDueDays = Number(db.systemConfig.get("bill_due_days") || "15") || 15;
  const billDate = String(req.body.bill_date || "") || todayStr();
  const dueDate = addDays(billDate, billDueDays);
  const billId = nextInvoiceId();

  const bill: Bill = {
    bill_id: billId,
    project_id: projectId,
    quote_id: quoteId,
    user_id: userId,
    bill_date: billDate,
    due_date: dueDate,
    description: String(req.body.description || ""),
    subtotal,
    gst_rate: gstRate,
    gst_amount: gstAmount,
    total_amount: totalAmount,
    amount_paid: 0,
    status: "unpaid",
    is_final: 0,
    show_quote_breakdown: showQuoteBreakdown,
    pdf_path: `bill_pdf:${billId}`,
    created_at: now,
    updated_at: now,
  };
  db.bills.set(billId, bill);

  items.forEach(([description, amount], i) => {
    db.billItems.push({ id: db.seq.bItem++, bill_id: billId, description, amount, sort_order: i });
  });

  logActivity(req, "create", "bill", billId, "Created new bill.");
  addFlash(req, "success", `Bill ${billId} generated successfully.`);
  return res.redirect(`/bills/${billId}`);
});

router.post("/payments/:pid/delete", adminOnly, (req, res) => {
  const pid = Number(req.params.pid);
  const payment = db.payments.get(pid);
  if (!payment) {
    addFlash(req, "error", "Payment not found.");
    return res.redirect("/bills");
  }
  const bid = payment.bill_id;
  const bill = db.bills.get(bid);
  if (!bill) {
    addFlash(req, "error", "The bill this payment belongs to no longer exists.");
    return res.redirect("/bills");
  }

  const newPaid = Math.round(Math.max(0, bill.amount_paid - payment.amount) * 100) / 100;
  let newStatus: Bill["status"] = recomputeBillStatus(bill.total_amount, newPaid, bill.due_date);
  if (bill.status === "cancelled") newStatus = "cancelled";
  bill.amount_paid = newPaid;
  bill.status = newStatus;
  bill.updated_at = nowIso();

  if (payment.screenshot_path) db.uploadedBlobs.delete(payment.screenshot_path);
  db.payments.delete(pid);

  logActivity(
    req,
    "delete",
    "payment",
    String(pid),
    `Deleted a payment of ${payment.amount} on bill ${bid} (dashboard revenue/outstanding totals updated accordingly).`
  );
  addFlash(req, "success", `Payment of ₹${fmtMoney(payment.amount)} deleted. Dashboard and report totals now reflect this.`);
  return res.redirect(req.get("Referrer") || `/bills/${bid}`);
});

router.get("/payments/:pid/receipt", (req, res) => {
  const payment = db.payments.get(Number(req.params.pid));
  const blob = payment?.screenshot_path ? db.uploadedBlobs.get(payment.screenshot_path) : undefined;
  if (!payment || !blob) {
    addFlash(req, "error", "No receipt screenshot was uploaded for this payment.");
    return res.redirect("/bills");
  }
  res.setHeader("Content-Type", blob.mimetype);
  return res.send(blob.buffer);
});

router.get("/payments/:pid/receipt-pdf", async (req, res) => {
  const pid = Number(req.params.pid);
  const payment = db.payments.get(pid);
  if (!payment) {
    addFlash(req, "error", "No receipt PDF was generated for this payment.");
    return res.redirect("/bills");
  }
  const bill = db.bills.get(payment.bill_id);
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!bill || !client) {
    addFlash(req, "error", "Bill or client not found.");
    return res.redirect("/bills");
  }

  const config = getConfigObject();
  const balanceDue = Math.max(0, Math.round((bill.total_amount - bill.amount_paid) * 100) / 100);
  const buf = await buildPaymentReceiptPdfBuffer(config, bill, client, payment, bill.amount_paid, balanceDue);
  const disp = req.query.download === "1" ? "attachment" : "inline";
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `${disp}; filename="receipt_${bill.bill_id}_${pid}.pdf"`);
  return res.send(buf);
});

router.get("/payments/:pid/whatsapp-receipt/preview", (req, res) => {
  const payment = db.payments.get(Number(req.params.pid));
  if (!payment) return res.status(404).json({ error: "Payment not found." });
  const bill = db.bills.get(payment.bill_id);
  const client = bill ? db.users.get(bill.user_id) : undefined;
  return res.json({
    to: client?.mobile || "",
    message: `Thank you ${client ? `${client.first_name} ${client.last_name}` : ""}, payment of INR ${fmtMoney(payment.amount)} received against Bill ${payment.bill_id}.`,
    attachment_note: "The receipt PDF will be sent as a WhatsApp document.",
  });
});

router.post("/payments/:pid/whatsapp-receipt", async (req, res) => {
  const pid = Number(req.params.pid);
  const payment = db.payments.get(pid);
  const bill = payment ? db.bills.get(payment.bill_id) : undefined;
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!payment || !bill || !client) {
    addFlash(req, "error", "Payment, bill, or client not found.");
    return req.session.save(() => res.redirect(req.get("Referrer") || "/bills"));
  }
  const config = getConfigObject();
  const balanceDue = Math.max(0, Math.round((bill.total_amount - bill.amount_paid) * 100) / 100);
  const pdfBuf = await buildPaymentReceiptPdfBuffer(config, bill, client, payment, bill.amount_paid, balanceDue);
  const to = String(req.body.number || client.mobile || "").trim();
  const message =
    String(req.body.message || "").trim() ||
    `Thank you ${client.first_name} ${client.last_name}, payment of INR ${fmtMoney(payment.amount)} received against Bill ${payment.bill_id}.`;
  try {
    await sendWhatsappWithConfig({
      to,
      message,
      attachment: { filename: `receipt_${bill.bill_id}_${pid}.pdf`, content: pdfBuf, mimeType: "application/pdf" },
    });
    logActivity(req, "whatsapp", "payment", String(pid), `Sent receipt PDF for bill ${bill.bill_id} via WhatsApp to ${to}.`);
    addFlash(req, "success", `Payment receipt sent on WhatsApp to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `WhatsApp send failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect(req.get("Referrer") || `/bills/${payment.bill_id}`));
});

router.get("/payments/:pid/email-receipt/preview", (req, res) => {
  const payment = db.payments.get(Number(req.params.pid));
  if (!payment) return res.status(404).json({ error: "Payment not found." });
  const bill = db.bills.get(payment.bill_id);
  const client = bill ? db.users.get(bill.user_id) : undefined;
  const config = getConfigObject();
  return res.json({
    to: client?.email || "",
    cc: config.company_email || "",
    subject: `Payment Receipt for Bill ${payment.bill_id}`,
    message: `Dear ${client ? `${client.first_name} ${client.last_name}` : "Client"},\n\nThank you for your payment of INR ${fmtMoney(payment.amount)} received on ${payment.payment_date}.`,
    attachment_note: "The receipt PDF will be attached automatically.",
  });
});

router.post("/payments/:pid/email-receipt", async (req, res) => {
  const pid = Number(req.params.pid);
  const payment = db.payments.get(pid);
  const bill = payment ? db.bills.get(payment.bill_id) : undefined;
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!payment || !bill || !client) {
    addFlash(req, "error", "Payment, bill, or client not found.");
    return req.session.save(() => res.redirect(req.get("Referrer") || "/bills"));
  }
  const config = getConfigObject();
  const balanceDue = Math.max(0, Math.round((bill.total_amount - bill.amount_paid) * 100) / 100);
  const pdfBuf = await buildPaymentReceiptPdfBuffer(config, bill, client, payment, bill.amount_paid, balanceDue);
  const to = String(req.body.email || client.email || "").trim();
  const cc = String(req.body.cc || "").trim();
  const subject = String(req.body.subject || "").trim() || `Payment Receipt for Bill ${payment.bill_id}`;
  const message =
    String(req.body.message || "").trim() ||
    `Dear ${client.first_name} ${client.last_name},\n\nThank you for your payment of INR ${fmtMoney(payment.amount)} received on ${payment.payment_date}.`;
  try {
    await sendEmailWithConfig({
      to,
      cc: cc || undefined,
      subject,
      message,
      category: "receipt",
      refId: `RCP-${bill.bill_id}-${pid}`,
      clientName: `${client.first_name} ${client.last_name}`.trim(),
      dueDate: payment.payment_date,
      amountLabel: "Amount Received",
      amountValue: `INR ${fmtMoney(payment.amount)}`,
      attachments: [
        { filename: `receipt_${bill.bill_id}_${pid}.pdf`, content: pdfBuf, contentType: "application/pdf" },
      ],
    });
    logActivity(req, "email", "payment", String(pid), `Emailed receipt PDF for bill ${bill.bill_id} to ${to}.`);
    addFlash(req, "success", `Payment receipt emailed to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `Email failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect(req.get("Referrer") || `/bills/${payment.bill_id}`));
});

router.post("/reminders/:rid/update", (req, res) => {
  const rid = Number(req.params.rid);
  const r = db.paymentReminders.get(rid);
  if (!r) {
    addFlash(req, "error", "Reminder not found.");
    return res.redirect("/");
  }
  if (req.body.due_date) r.due_date = String(req.body.due_date);
  if (req.body.amount) r.amount = toFloat(req.body.amount, r.amount);
  r.updated_at = nowIso();
  addFlash(req, "success", "Reminder updated.");
  return res.redirect(req.get("Referrer") || `/bills/${r.bill_id}`);
});

router.post("/reminders/:rid/status", (req, res) => {
  const rid = Number(req.params.rid);
  const newStatus = String(req.body.status || "");
  if (!["pending", "received", "cancelled"].includes(newStatus)) {
    addFlash(req, "error", "Invalid reminder status.");
    return res.redirect("/");
  }
  const r = db.paymentReminders.get(rid);
  if (!r) {
    addFlash(req, "error", "Reminder not found.");
    return res.redirect("/");
  }
  r.status = newStatus as "pending" | "received" | "cancelled";
  r.updated_at = nowIso();
  addFlash(req, "success", "Reminder updated.");
  return res.redirect(req.get("Referrer") || `/bills/${r.bill_id}`);
});

router.get("/reminders/:rid/pdf", async (req, res) => {
  const rid = Number(req.params.rid);
  const r = db.paymentReminders.get(rid);
  const bill = r ? db.bills.get(r.bill_id) : undefined;
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!r || !bill || !client) {
    addFlash(req, "error", "Reminder, bill, or client not found.");
    return res.redirect("/bills");
  }
  const buf = await buildPaymentReminderPdfBuffer(getConfigObject(), bill, client, r);
  const disp = req.query.download === "1" ? "attachment" : "inline";
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `${disp}; filename="reminder_${bill.bill_id}_${rid}.pdf"`);
  return res.send(buf);
});

router.get("/reminders/:rid/email/preview", (req, res) => {
  const r = db.paymentReminders.get(Number(req.params.rid));
  const bill = r ? db.bills.get(r.bill_id) : undefined;
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!r || !bill || !client) return res.status(404).json({ error: "Reminder or bill not found." });
  const config = getConfigObject();
  return res.json({
    to: client.email || "",
    cc: config.company_email || "",
    subject: `Payment Reminder for Bill ${bill.bill_id}`,
    message: `Dear ${client.first_name} ${client.last_name},\n\nThis is a friendly reminder regarding the installment of INR ${fmtMoney(r.amount)} due on ${r.due_date} against Bill ${bill.bill_id}.`,
    attachment_note: "The payment reminder PDF will be attached automatically.",
  });
});

router.post("/reminders/:rid/email", async (req, res) => {
  const rid = Number(req.params.rid);
  const r = db.paymentReminders.get(rid);
  const bill = r ? db.bills.get(r.bill_id) : undefined;
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!r || !bill || !client) {
    addFlash(req, "error", "Reminder, bill, or client not found.");
    return req.session.save(() => res.redirect(req.get("Referrer") || "/bills"));
  }
  const pdfBuf = await buildPaymentReminderPdfBuffer(getConfigObject(), bill, client, r);
  const to = String(req.body.email || client.email || "").trim();
  const cc = String(req.body.cc || "").trim();
  const subject = String(req.body.subject || "").trim() || `Payment Reminder for Bill ${bill.bill_id}`;
  const message =
    String(req.body.message || "").trim() ||
    `Dear ${client.first_name} ${client.last_name},\n\nThis is a friendly reminder regarding the installment of INR ${fmtMoney(r.amount)} due on ${r.due_date} against Bill ${bill.bill_id}.`;
  try {
    await sendEmailWithConfig({
      to,
      cc: cc || undefined,
      subject,
      message,
      category: "reminder",
      refId: bill.bill_id,
      clientName: `${client.first_name} ${client.last_name}`.trim(),
      dueDate: r.due_date,
      amountLabel: "Installment Due",
      amountValue: `INR ${fmtMoney(r.amount)}`,
      attachments: [
        { filename: `reminder_${bill.bill_id}_${rid}.pdf`, content: pdfBuf, contentType: "application/pdf" },
      ],
    });
    logActivity(req, "email", "reminder", String(rid), `Emailed payment reminder for bill ${bill.bill_id} to ${to}.`);
    addFlash(req, "success", `Payment reminder emailed to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `Email failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect(req.get("Referrer") || `/bills/${r.bill_id}`));
});

router.get("/reminders/:rid/whatsapp/preview", (req, res) => {
  const r = db.paymentReminders.get(Number(req.params.rid));
  const bill = r ? db.bills.get(r.bill_id) : undefined;
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!r || !bill || !client) return res.status(404).json({ error: "Reminder or bill not found." });
  return res.json({
    to: client.mobile || "",
    message: `Hello ${client.first_name} ${client.last_name}, reminder for installment of INR ${fmtMoney(r.amount)} due on ${r.due_date} (Bill ${bill.bill_id}).`,
    attachment_note: "The payment reminder PDF will be sent as a WhatsApp document.",
  });
});

router.post("/reminders/:rid/whatsapp", async (req, res) => {
  const rid = Number(req.params.rid);
  const r = db.paymentReminders.get(rid);
  const bill = r ? db.bills.get(r.bill_id) : undefined;
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!r || !bill || !client) {
    addFlash(req, "error", "Reminder, bill, or client not found.");
    return req.session.save(() => res.redirect(req.get("Referrer") || "/bills"));
  }
  const pdfBuf = await buildPaymentReminderPdfBuffer(getConfigObject(), bill, client, r);
  const to = String(req.body.number || client.mobile || "").trim();
  const message =
    String(req.body.message || "").trim() ||
    `Hello ${client.first_name} ${client.last_name}, reminder for installment of INR ${fmtMoney(r.amount)} due on ${r.due_date} (Bill ${bill.bill_id}).`;
  try {
    await sendWhatsappWithConfig({
      to,
      message,
      attachment: { filename: `reminder_${bill.bill_id}_${rid}.pdf`, content: pdfBuf, mimeType: "application/pdf" },
    });
    logActivity(req, "whatsapp", "reminder", String(rid), `Sent payment reminder for bill ${bill.bill_id} via WhatsApp to ${to}.`);
    addFlash(req, "success", `Payment reminder sent on WhatsApp to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `WhatsApp send failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect(req.get("Referrer") || `/bills/${r.bill_id}`));
});

async function generateBillPdfForId(bid: string) {
  const bill = db.bills.get(bid);
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!bill || !client) return null;

  const config = getConfigObject();
  const items = db.billItems
    .filter((i) => i.bill_id === bid)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((i): [string, string] => [i.description, fmtMoney(i.amount)]);

  let payments: Payment[];
  if (bill.is_final && bill.project_id) {
    const projBillIds = new Set(
      Array.from(db.bills.values())
        .filter((b) => b.project_id === bill.project_id && b.status !== "cancelled")
        .map((b) => b.bill_id)
    );
    payments = Array.from(db.payments.values())
      .filter((p) => projBillIds.has(p.bill_id))
      .sort((a, b) => a.payment_date.localeCompare(b.payment_date) || a.payment_id - b.payment_id);
  } else {
    payments = Array.from(db.payments.values())
      .filter((p) => p.bill_id === bid)
      .sort((a, b) => a.payment_date.localeCompare(b.payment_date));
  }

  let quote = null;
  let quotePricingItems: Array<[string, string]> | null = null;
  if ((bill.is_final || bill.show_quote_breakdown) && bill.quote_id) {
    quote = db.quotations.get(bill.quote_id) || null;
    quotePricingItems = db.quotationItems
      .filter((qi) => qi.quote_id === bill.quote_id)
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((qi): [string, string] => [qi.description, fmtMoney(qi.amount)]);
  }

  const buffer = await buildBillPdfBuffer(config, bill, client, items, payments, {
    is_final: Boolean(bill.is_final),
    quote,
    quote_pricing_items: quotePricingItems,
    show_quote_breakdown: Boolean(bill.show_quote_breakdown),
  });
  return { bill, client, buffer };
}

router.get("/:bid/download", async (req, res) => {
  const bid = req.params.bid;
  const built = await generateBillPdfForId(bid);
  if (!built) {
    addFlash(req, "error", "Bill PDF not found.");
    return res.redirect("/bills");
  }
  const disp = req.query.download === "1" ? "attachment" : "inline";
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `${disp}; filename="${bid}.pdf"`);
  return res.send(built.buffer);
});

router.get("/:bid/email/preview", (req, res) => {
  const bill = db.bills.get(req.params.bid);
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!bill || !client) return res.status(404).json({ error: "Bill not found." });
  const config = getConfigObject();
  const kind = bill.is_final ? "invoice" : "bill";
  return res.json({
    to: client.email || "",
    cc: config.company_email || "",
    subject: `${bill.is_final ? "Final GST Invoice" : "Bill"} ${bill.bill_id} from ${config.company_name || "ArchSpace"}`,
    message: `Dear ${client.first_name} ${client.last_name},\n\nPlease find attached ${kind} ${bill.bill_id} for INR ${fmtMoney(bill.total_amount)}.`,
    attachment_note: `The ${kind} PDF (${bill.bill_id}.pdf) will be attached automatically.`,
  });
});

router.post("/:bid/email", async (req, res) => {
  const bid = String(req.params.bid);
  const built = await generateBillPdfForId(bid);
  if (!built) {
    addFlash(req, "error", "Bill not found.");
    return req.session.save(() => res.redirect("/bills"));
  }
  const { bill, client, buffer } = built;
  const config = getConfigObject();
  const kind = bill.is_final ? "invoice" : "bill";
  const to = String(req.body.email || client.email || "").trim();
  const cc = String(req.body.cc || "").trim();
  const subject =
    String(req.body.subject || "").trim() ||
    `${bill.is_final ? "Final GST Invoice" : "Bill"} ${bill.bill_id} from ${config.company_name || "ArchSpace"}`;
  const message =
    String(req.body.message || "").trim() ||
    `Dear ${client.first_name} ${client.last_name},\n\nPlease find attached ${kind} ${bill.bill_id} for INR ${fmtMoney(bill.total_amount)}.`;
  try {
    await sendEmailWithConfig({
      to,
      cc: cc || undefined,
      subject,
      message,
      category: "bill",
      refId: bill.bill_id,
      clientName: `${client.first_name} ${client.last_name}`.trim(),
      dueDate: bill.bill_date,
      amountLabel: bill.is_final ? "Invoice Total" : "Bill Total",
      amountValue: `INR ${fmtMoney(bill.total_amount)}`,
      attachments: [{ filename: `${bid}.pdf`, content: buffer, contentType: "application/pdf" }],
    });
    logActivity(req, "email", "bill", bid, `Emailed ${kind} ${bid} to ${to}.`);
    addFlash(req, "success", `${bill.is_final ? "Invoice" : "Bill"} ${bid} emailed to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `Email failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect(req.get("Referrer") || `/bills/${bid}`));
});

router.get("/:bid/whatsapp/preview", (req, res) => {
  const bill = db.bills.get(req.params.bid);
  const client = bill ? db.users.get(bill.user_id) : undefined;
  if (!bill || !client) return res.status(404).json({ error: "Bill not found." });
  const kind = bill.is_final ? "invoice" : "bill";
  return res.json({
    to: client.mobile || "",
    message: `Hello ${client.first_name} ${client.last_name}, please find your ${kind} ${bill.bill_id} (Total: INR ${fmtMoney(bill.total_amount)}).`,
    attachment_note: `The ${kind} PDF (${bill.bill_id}.pdf) will be sent as a WhatsApp document.`,
  });
});

router.post("/:bid/whatsapp", async (req, res) => {
  const bid = String(req.params.bid);
  const built = await generateBillPdfForId(bid);
  if (!built) {
    addFlash(req, "error", "Bill not found.");
    return req.session.save(() => res.redirect("/bills"));
  }
  const { bill, client, buffer } = built;
  const kind = bill.is_final ? "invoice" : "bill";
  const to = String(req.body.number || client.mobile || "").trim();
  const message =
    String(req.body.message || "").trim() ||
    `Hello ${client.first_name} ${client.last_name}, please find your ${kind} ${bill.bill_id} (Total: INR ${fmtMoney(bill.total_amount)}).`;
  try {
    await sendWhatsappWithConfig({
      to,
      message,
      attachment: { filename: `${bid}.pdf`, content: buffer, mimeType: "application/pdf" },
    });
    logActivity(req, "whatsapp", "bill", bid, `Sent ${kind} ${bid} via WhatsApp to ${to}.`);
    addFlash(req, "success", `${bill.is_final ? "Invoice" : "Bill"} ${bid} sent on WhatsApp to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `WhatsApp send failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect(req.get("Referrer") || `/bills/${bid}`));
});

router.post("/:bid/payments/add", upload.single("screenshot"), (req, res) => {
  const bid = String(req.params.bid);
  const bill = db.bills.get(bid);
  if (!bill) {
    addFlash(req, "error", "Bill not found.");
    return res.redirect("/bills");
  }

  let amount = toFloat(req.body.amount, 0);
  const paymentDate = String(req.body.payment_date || "") || todayStr();
  const method = String(req.body.method || "").trim();
  const referenceNote = String(req.body.reference_note || "").trim();

  if (amount <= 0) {
    addFlash(req, "error", "Payment amount must be greater than zero.");
    return res.redirect(`/bills/${bid}`);
  }

  const remaining = bill.total_amount - bill.amount_paid;
  if (amount - remaining > 0.009) {
    addFlash(
      req,
      "warning",
      `Payment exceeds the balance due (${fmtMoney(remaining)}). Recorded partial amount capped at balance.`
    );
    amount = Math.round(remaining * 100) / 100;
  }
  if (amount <= 0) {
    addFlash(req, "error", "This bill is already fully paid.");
    return res.redirect(`/bills/${bid}`);
  }

  const paymentId = db.seq.payment++;
  let screenshotPath: string | null = null;
  if (req.file) {
    if (allowedImageFilename(req.file.originalname)) {
      const key = `payment_screenshot:${paymentId}`;
      db.uploadedBlobs.set(key, {
        buffer: req.file.buffer,
        mimetype: req.file.mimetype,
        originalname: req.file.originalname,
      });
      screenshotPath = key;
    } else {
      addFlash(req, "warning", "Payment screenshot wasn't a valid image and was not saved.");
    }
  }

  const payment: Payment = {
    payment_id: paymentId,
    bill_id: bid,
    amount,
    payment_date: paymentDate,
    method,
    reference_note: referenceNote,
    screenshot_path: screenshotPath,
    receipt_path: `payment_receipt:${paymentId}`,
    created_at: nowIso(),
  };
  db.payments.set(paymentId, payment);

  const newPaid = Math.round((bill.amount_paid + amount) * 100) / 100;
  bill.amount_paid = newPaid;
  bill.status = recomputeBillStatus(bill.total_amount, newPaid, bill.due_date);
  bill.updated_at = nowIso();

  for (const r of db.paymentReminders.values()) {
    if (r.bill_id === bid && r.status === "pending" && r.due_date <= paymentDate && r.amount <= amount) {
      r.status = "received";
      r.updated_at = nowIso();
    }
  }

  logActivity(req, "create", "payment", bid, `Recorded payment of ${amount} on bill ${bid}.`);
  addFlash(req, "success", "Payment recorded.");
  return res.redirect(`/bills/${bid}`);
});

router.post("/:bid/cancel", (req, res) => {
  const bid = req.params.bid;
  const bill = db.bills.get(bid);
  if (!bill) {
    addFlash(req, "error", "Bill not found.");
    return res.redirect("/bills");
  }
  const deletePayments = req.body.delete_payments === "1";
  let removedAmount = 0;

  if (deletePayments) {
    for (const [pid, p] of db.payments.entries()) {
      if (p.bill_id === bid) {
        removedAmount += p.amount;
        if (p.screenshot_path) db.uploadedBlobs.delete(p.screenshot_path);
        db.payments.delete(pid);
      }
    }
    removedAmount = Math.round(removedAmount * 100) / 100;
    bill.amount_paid = 0;
  }
  bill.status = "cancelled";
  bill.updated_at = nowIso();

  if (deletePayments && removedAmount > 0) {
    logActivity(req, "cancel", "bill", bid, `Cancelled bill and deleted its recorded payments (₹${fmtMoney(removedAmount)}).`);
    addFlash(req, "success", `Bill cancelled and its ₹${fmtMoney(removedAmount)} in recorded payments were deleted.`);
  } else {
    logActivity(req, "cancel", "bill", bid, "Cancelled bill.");
    addFlash(req, "success", "Bill cancelled. Any recorded payments were kept as-is.");
  }
  return res.redirect(`/bills/${bid}`);
});

router.post("/:bid/delete", (req, res) => {
  const bid = req.params.bid;
  const hasPayments = Array.from(db.payments.values()).some((p) => p.bill_id === bid);
  if (hasPayments) {
    addFlash(req, "error", "Cannot delete a bill with recorded payments. Cancel it instead.");
    return res.redirect(`/bills/${bid}`);
  }
  db.bills.delete(bid);
  db.billItems = db.billItems.filter((i) => i.bill_id !== bid);
  logActivity(req, "delete", "bill", bid, "Deleted bill.");
  addFlash(req, "success", "Bill deleted.");
  return res.redirect("/bills");
});

router.post("/:bid/reminders/add", (req, res) => {
  const bid = req.params.bid;
  const amount = toFloat(req.body.amount, 0);
  const dueDate = String(req.body.due_date || "");
  const note = String(req.body.note || "").trim();
  if (amount <= 0 || !dueDate) {
    addFlash(req, "error", "A reminder needs a valid amount and due date.");
    return res.redirect(`/bills/${bid}`);
  }
  const now = nowIso();
  const id = db.seq.reminder++;
  db.paymentReminders.set(id, {
    id,
    bill_id: bid,
    amount,
    due_date: dueDate,
    note,
    status: "pending",
    created_at: now,
    updated_at: now,
  });
  addFlash(req, "success", "Payment reminder scheduled.");
  return res.redirect(`/bills/${bid}`);
});

router.get("/:bid", (req, res) => {
  const bid = req.params.bid;
  const bill = db.bills.get(bid);
  if (!bill) {
    addFlash(req, "error", "Bill not found.");
    return res.redirect("/bills");
  }
  const user = db.users.get(bill.user_id);
  const enrichedBill = {
    ...bill,
    first_name: user?.first_name || "",
    last_name: user?.last_name || "",
    mobile: user?.mobile || "",
    email: user?.email || "",
  };
  const items = db.billItems.filter((i) => i.bill_id === bid).sort((a, b) => a.sort_order - b.sort_order);

  const quote = bill.quote_id ? db.quotations.get(bill.quote_id) || null : null;
  const quoteItems =
    quote && (bill.is_final || bill.show_quote_breakdown)
      ? db.quotationItems.filter((qi) => qi.quote_id === bill.quote_id).sort((a, b) => a.sort_order - b.sort_order)
      : [];

  let payments: Payment[];
  if (bill.is_final && bill.project_id) {
    const projBillIds = new Set(
      Array.from(db.bills.values())
        .filter((b) => b.project_id === bill.project_id && b.status !== "cancelled")
        .map((b) => b.bill_id)
    );
    payments = Array.from(db.payments.values())
      .filter((p) => projBillIds.has(p.bill_id))
      .sort((a, b) => a.payment_date.localeCompare(b.payment_date) || a.payment_id - b.payment_id);
  } else {
    payments = Array.from(db.payments.values())
      .filter((p) => p.bill_id === bid)
      .sort((a, b) => b.payment_date.localeCompare(a.payment_date) || b.payment_id - a.payment_id);
  }

  const reminders = Array.from(db.paymentReminders.values())
    .filter((r) => r.bill_id === bid)
    .sort((a, b) => a.due_date.localeCompare(b.due_date));

  const project = bill.project_id ? db.projects.get(bill.project_id) || null : null;
  const balance = bill.total_amount - bill.amount_paid;
  const totalPaidToDate = bill.is_final ? payments.reduce((s, p) => s + p.amount, 0) : bill.amount_paid;
  const amountWords = amountToWordsInr(bill.is_final && quote ? quote.total_amount : bill.total_amount);

  return res.render("bills/detail", {
    active_tab: "bills",
    bill: enrichedBill,
    badge: statusBadge("bill", bill.status),
    items,
    payments,
    reminders,
    quote,
    quote_items: quoteItems,
    project,
    balance,
    total_paid_to_date: totalPaidToDate,
    amount_words: amountWords,
    today_date: todayStr(),
  });
});

export default router;
