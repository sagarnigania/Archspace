import { Router } from "express";
import { db, getConfigObject, nextProjectId, nextQuoteId, nowIso, type Quotation } from "../store.js";
import {
  addDays,
  addFlash,
  computeQuotationTotals,
  fmtMoney,
  logActivity,
  statusBadge,
  todayStr,
  toFloat,
} from "../helpers.js";
import { adminOnly, currentRole, currentUsername, hasModuleAccess, requireModule } from "../middleware.js";
import { buildQuotationPdfBuffer } from "../pdf.js";
import { sendEmailWithConfig, sendWhatsappWithConfig } from "../comms.js";
import { buildQueryHref, DATE_RANGE_OPTIONS, paginate, resolveDateRangeWindow } from "../pagination.js";
import { buildClientSitePdfSpecs } from "../client_meta.js";

const router = Router();

function asArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((v) => String(v ?? ""));
  if (val === undefined || val === null) return [];
  return [String(val)];
}

function assertEditable(quote: Quotation | undefined): string | null {
  if (!quote) return "Quotation not found.";
  if (quote.converted_to_project) {
    return "This quotation has already been converted into a project and can no longer be edited.";
  }
  if (quote.status !== "draft") {
    return `This quotation is no longer a draft (status: ${quote.status}) and can no longer be edited.`;
  }
  return null;
}

router.get("/", requireModule("quotations", "read"), (req, res) => {
  const statusFilter = String(req.query.status || "");
  const dateRangeRaw = String(req.query.date_range || "");
  const sortMode = String(req.query.sort || "newest");
  const searchQ = String(req.query.q || "").trim();
  const qLower = searchQ.toLowerCase();
  const dateWin = resolveDateRangeWindow(dateRangeRaw);

  const allRows = Array.from(db.quotations.values());
  const counts = {
    all: allRows.length,
    open: allRows.filter((r) => r.status === "draft" || r.status === "sent").length,
    draft: allRows.filter((r) => r.status === "draft").length,
    sent: allRows.filter((r) => r.status === "sent").length,
    accepted: allRows.filter((r) => r.status === "accepted").length,
    rejected: allRows.filter((r) => r.status === "rejected").length,
    expired: allRows.filter((r) => r.status === "expired").length,
    pending_approval: allRows.filter((r) => r.approval_status === "pending").length,
  };

  let rows = [...allRows];
  if (statusFilter === "open") {
    rows = rows.filter((r) => r.status === "draft" || r.status === "sent");
  } else if (statusFilter === "pending_approval") {
    rows = rows.filter((r) => r.approval_status === "pending");
  } else if (statusFilter) {
    rows = rows.filter((r) => r.status === statusFilter);
  }
  if (dateWin.from) rows = rows.filter((r) => (r.quote_date || r.created_at.slice(0, 10)) >= dateWin.from);
  if (dateWin.to) rows = rows.filter((r) => (r.quote_date || r.created_at.slice(0, 10)) <= dateWin.to);
  if (qLower) {
    rows = rows.filter((r) =>
      `${r.client_name} ${r.quote_id} ${r.user_id || ""} ${r.client_phone || ""}`.toLowerCase().includes(qLower)
    );
  }

  const canSeeTotals =
    currentRole(req) === "admin" ||
    hasModuleAccess(req, "bills", "read") ||
    hasModuleAccess(req, "reports", "read");
  const effectiveSort =
    !canSeeTotals && (sortMode === "amount_high" || sortMode === "amount_low")
      ? "newest"
      : sortMode;

  if (effectiveSort === "amount_high") rows.sort((a, b) => b.total_amount - a.total_amount);
  else if (effectiveSort === "amount_low") rows.sort((a, b) => a.total_amount - b.total_amount);
  else if (effectiveSort === "oldest") rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
  else rows.sort((a, b) => b.created_at.localeCompare(a.created_at));

  const pagination = paginate(rows, req.query.page, req.query.per_page, 12);
  const queryParams = {
    q: searchQ,
    status: statusFilter,
    date_range: dateWin.key,
    sort: sortMode !== "newest" ? sortMode : "",
    per_page: pagination.per_page,
  };

  const quotesList = pagination.items.map((r) => ({ ...r, badge: statusBadge("quote", r.status) }));
  res.render("quotations/list", {
    active_tab: "quotations",
    quotes_list: quotesList,
    pagination,
    counts,
    date_range_options: DATE_RANGE_OPTIONS,
    date_range: dateWin.key,
    sort_mode: effectiveSort,
    status_filter: statusFilter,
    search_q: searchQ,
    show_totals: canSeeTotals,
    page_href: (overrides: Record<string, string | number | null | undefined>) =>
      buildQueryHref("/quotations", queryParams, overrides),
  });
});

router.get("/new", requireModule("quotations", "write"), (_req, res) => {
  const config = getConfigObject();
  const recentUsers = Array.from(db.users.values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 20);

  const specsList = db.defaultSpecs.map((s) => [s.label, s.value]);
  const pricingList = db.defaultPricing.map((p) => [p.description, p.amount]);
  const recentUsersJson = recentUsers.map((u) => ({
    user_id: u.user_id,
    label: `${u.first_name} ${u.last_name}`,
    sublabel: `${u.user_id} · ${u.mobile || ""}${u.project_type ? ` · ${u.project_type}` : ""}`,
  }));

  const today = todayStr();
  const validDays = Number(config.validity_days || "7") || 7;

  res.render("quotations/form", {
    active_tab: "quotations",
    config,
    recent_users_json: recentUsersJson,
    specs_list: specsList,
    pricing_list: pricingList,
    prefill: {
      client_name: "",
      client_address: "",
      client_phone: "",
      client_email: "",
      client_site: "",
    },
    today_date: today,
    valid_date: addDays(today, validDays),
    edit_mode: false,
    form_action: "/quotations/create",
  });
});

router.post("/create", requireModule("quotations", "write"), (req, res) => {
  const crmUserId = req.body.crm_user_id ? String(req.body.crm_user_id).trim() : null;
  const clientName = String(req.body.client_name || "").trim();
  if (!clientName) {
    addFlash(req, "error", "Client name is required.");
    return res.redirect("/quotations/new");
  }

  const specLabels = asArray(req.body["spec_label[]"] ?? req.body.spec_label);
  const specValues = asArray(req.body["spec_value[]"] ?? req.body.spec_value);
  const itemDescs = asArray(req.body["item_desc[]"] ?? req.body.item_desc);
  const itemAmounts = asArray(req.body["item_amount[]"] ?? req.body.item_amount);

  const specsList: Array<[string, string]> = [];
  for (let i = 0; i < specLabels.length; i++) {
    const l = (specLabels[i] || "").trim();
    const v = (specValues[i] || "").trim();
    if (l) specsList.push([l, v]);
  }

  const rawItems: Array<[string, number]> = [];
  for (let i = 0; i < itemDescs.length; i++) {
    const d = (itemDescs[i] || "").trim();
    if (!d) continue;
    rawItems.push([d, toFloat(itemAmounts[i])]);
  }

  const gstRate = toFloat(req.body.gst_rate, 0);
  const gstInclusive = ["on", "1", "true"].includes(String(req.body.gst_inclusive || "")) ? 1 : 0;
  let discountType = String(req.body.discount_type || "none") as "none" | "percent" | "amount";
  if (!["none", "percent", "amount"].includes(discountType)) discountType = "none";
  const discountValue = discountType !== "none" ? toFloat(req.body.discount_value, 0) : 0;

  const totals = computeQuotationTotals(
    rawItems.map(([, amt]) => amt),
    discountType,
    discountValue,
    gstRate,
    Boolean(gstInclusive)
  );

  const now = nowIso();
  const qid = nextQuoteId();
  const quote: Quotation = {
    quote_id: qid,
    user_id: crmUserId || null,
    client_name: clientName,
    client_address: String(req.body.client_address || ""),
    client_phone: String(req.body.client_phone || ""),
    client_email: String(req.body.client_email || ""),
    client_site: String(req.body.client_site || ""),
    quote_date: String(req.body.quote_date || "") || todayStr(),
    valid_until: String(req.body.valid_until || ""),
    version: "1",
    subtotal: totals.subtotal,
    discount_type: discountType,
    discount_value: discountValue,
    discount_amount: totals.discount_amount,
    gst_inclusive: gstInclusive,
    gst_rate: gstRate,
    gst_amount: totals.gst_amount,
    total_amount: totals.total_amount,
    status: "draft",
    pdf_path: `quote_pdf:${qid}`,
    converted_to_project: 0,
    approval_status: "none",
    sent_requested_by: null,
    sent_reviewed_by: null,
    sent_reviewed_at: null,
    sent_review_note: null,
    created_at: now,
    updated_at: now,
  };
  db.quotations.set(qid, quote);

  specsList.forEach(([label, value], i) => {
    db.quotationSpecs.push({ id: db.seq.spec++, quote_id: qid, label, value, sort_order: i });
  });
  rawItems.forEach(([description, amount], i) => {
    db.quotationItems.push({ id: db.seq.qItem++, quote_id: qid, description, amount, sort_order: i });
  });

  logActivity(req, "create", "quotation", qid, `Created quotation for ${clientName}.`);
  addFlash(req, "success", `Quotation ${qid} generated successfully.`);
  return res.redirect(`/quotations/${qid}`);
});

router.get("/:qid/edit", requireModule("quotations", "write"), (req, res) => {
  const qid = String(req.params.qid);
  const quote = db.quotations.get(qid);
  const err = assertEditable(quote);
  if (err || !quote) {
    addFlash(req, "error", err || "Quotation not found.");
    return res.redirect(`/quotations/${qid}`);
  }

  const config = getConfigObject();
  const recentUsers = Array.from(db.users.values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 20);
  const specsList = db.quotationSpecs
    .filter((s) => s.quote_id === qid)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((s) => [s.label, s.value]);
  const pricingList = db.quotationItems
    .filter((i) => i.quote_id === qid)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((i) => [i.description, i.amount]);

  let clientLabel = null;
  if (quote.user_id) {
    const u = db.users.get(quote.user_id);
    if (u) clientLabel = `${u.first_name} ${u.last_name} (${u.user_id})`;
  }

  const recentUsersJson = recentUsers.map((u) => ({
    user_id: u.user_id,
    label: `${u.first_name} ${u.last_name}`,
    sublabel: `${u.user_id} · ${u.mobile || ""}${u.project_type ? ` · ${u.project_type}` : ""}`,
  }));

  return res.render("quotations/form", {
    active_tab: "quotations",
    config,
    recent_users_json: recentUsersJson,
    specs_list: specsList,
    pricing_list: pricingList,
    prefill: {
      quote_id: quote.quote_id,
      client_name: quote.client_name,
      client_address: quote.client_address,
      client_phone: quote.client_phone,
      client_email: quote.client_email,
      client_site: quote.client_site,
      crm_user_id: quote.user_id || "",
      client_search_label: clientLabel,
      quote_date: quote.quote_date,
      valid_until: quote.valid_until,
      gst_rate: quote.gst_rate,
      gst_inclusive: Boolean(quote.gst_inclusive),
      discount_type: quote.discount_type,
      discount_value: quote.discount_value,
    },
    today_date: quote.quote_date,
    valid_date: quote.valid_until,
    edit_mode: true,
    form_action: `/quotations/${qid}/edit`,
  });
});

router.post("/:qid/edit", requireModule("quotations", "write"), (req, res) => {
  const qid = String(req.params.qid);
  const quote = db.quotations.get(qid);
  const err = assertEditable(quote);
  if (err || !quote) {
    addFlash(req, "error", err || "Quotation not found.");
    return res.redirect(`/quotations/${qid}`);
  }

  const crmUserId = req.body.crm_user_id ? String(req.body.crm_user_id).trim() : null;
  const clientName = String(req.body.client_name || "").trim();
  if (!clientName) {
    addFlash(req, "error", "Client name is required.");
    return res.redirect(`/quotations/${qid}/edit`);
  }

  const specLabels = asArray(req.body["spec_label[]"] ?? req.body.spec_label);
  const specValues = asArray(req.body["spec_value[]"] ?? req.body.spec_value);
  const itemDescs = asArray(req.body["item_desc[]"] ?? req.body.item_desc);
  const itemAmounts = asArray(req.body["item_amount[]"] ?? req.body.item_amount);

  const specsList: Array<[string, string]> = [];
  for (let i = 0; i < specLabels.length; i++) {
    const l = (specLabels[i] || "").trim();
    const v = (specValues[i] || "").trim();
    if (l) specsList.push([l, v]);
  }
  const rawItems: Array<[string, number]> = [];
  for (let i = 0; i < itemDescs.length; i++) {
    const d = (itemDescs[i] || "").trim();
    if (!d) continue;
    rawItems.push([d, toFloat(itemAmounts[i])]);
  }

  const gstRate = toFloat(req.body.gst_rate, 0);
  const gstInclusive = ["on", "1", "true"].includes(String(req.body.gst_inclusive || "")) ? 1 : 0;
  let discountType = String(req.body.discount_type || "none") as "none" | "percent" | "amount";
  if (!["none", "percent", "amount"].includes(discountType)) discountType = "none";
  const discountValue = discountType !== "none" ? toFloat(req.body.discount_value, 0) : 0;

  const totals = computeQuotationTotals(
    rawItems.map(([, amt]) => amt),
    discountType,
    discountValue,
    gstRate,
    Boolean(gstInclusive)
  );

  Object.assign(quote, {
    user_id: crmUserId || null,
    client_name: clientName,
    client_address: String(req.body.client_address || ""),
    client_phone: String(req.body.client_phone || ""),
    client_email: String(req.body.client_email || ""),
    client_site: String(req.body.client_site || ""),
    quote_date: String(req.body.quote_date || "") || todayStr(),
    valid_until: String(req.body.valid_until || ""),
    subtotal: totals.subtotal,
    discount_type: discountType,
    discount_value: discountValue,
    discount_amount: totals.discount_amount,
    gst_inclusive: gstInclusive,
    gst_rate: gstRate,
    gst_amount: totals.gst_amount,
    total_amount: totals.total_amount,
    updated_at: nowIso(),
  });

  db.quotationSpecs = db.quotationSpecs.filter((s) => s.quote_id !== qid);
  db.quotationItems = db.quotationItems.filter((i) => i.quote_id !== qid);
  specsList.forEach(([label, value], i) => {
    db.quotationSpecs.push({ id: db.seq.spec++, quote_id: qid, label, value, sort_order: i });
  });
  rawItems.forEach(([description, amount], i) => {
    db.quotationItems.push({ id: db.seq.qItem++, quote_id: qid, description, amount, sort_order: i });
  });

  logActivity(req, "update", "quotation", qid, `Edited quotation for ${clientName}.`);
  addFlash(req, "success", `Quotation ${qid} updated.`);
  return res.redirect(`/quotations/${qid}`);
});

async function generateQuotationPdf(qid: string): Promise<{ quote: Quotation; buffer: Buffer } | null> {
  const quote = db.quotations.get(qid);
  if (!quote) return null;
  const config = getConfigObject();
  const manualSpecs = db.quotationSpecs
    .filter((s) => s.quote_id === qid)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((s): [string, string] => [s.label, s.value]);
  const clientSiteSpecs = buildClientSitePdfSpecs(
    quote.user_id,
    manualSpecs.map(([label]) => label)
  );
  const specs = [...manualSpecs, ...clientSiteSpecs];
  const pricing = db.quotationItems
    .filter((i) => i.quote_id === qid)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((i): [string, string] => [i.description, fmtMoney(i.amount)]);
  const buffer = await buildQuotationPdfBuffer(config, quote, specs, pricing);
  return { quote, buffer };
}

router.get("/:qid/download", requireModule("quotations", "read"), async (req, res) => {
  const qid = String(req.params.qid);
  const built = await generateQuotationPdf(qid);
  if (!built) {
    addFlash(req, "error", "Quotation PDF not found.");
    return res.redirect("/quotations");
  }
  const disp = req.query.download === "1" ? "attachment" : "inline";
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `${disp}; filename="${qid}.pdf"`);
  return res.send(built.buffer);
});

router.get("/:qid/email/preview", requireModule("quotations", "write"), (req, res) => {
  const quote = db.quotations.get(String(req.params.qid));
  if (!quote) return res.status(404).json({ error: "Quotation not found." });
  const config = getConfigObject();
  return res.json({
    to: quote.client_email || "",
    cc: config.company_email || "",
    subject: `Quotation ${quote.quote_id} from ${config.company_name || "ArchSpace"}`,
    message: `Dear ${quote.client_name},\n\nPlease find attached quotation ${quote.quote_id} dated ${quote.quote_date} for INR ${fmtMoney(quote.total_amount)}.\n\nWarm regards,\n${config.architect_name || config.company_name || "ArchSpace"}`,
    attachment_note: `The quotation PDF (${quote.quote_id}.pdf) will be attached automatically.`,
  });
});

router.post("/:qid/email", requireModule("quotations", "write"), async (req, res) => {
  const qid = String(req.params.qid);
  const built = await generateQuotationPdf(qid);
  if (!built) {
    addFlash(req, "error", "Quotation not found.");
    return req.session.save(() => res.redirect("/quotations"));
  }
  const { quote, buffer } = built;
  const config = getConfigObject();
  const to = String(req.body.email || quote.client_email || "").trim();
  const cc = String(req.body.cc || "").trim();
  const subject = String(req.body.subject || "").trim() || `Quotation ${quote.quote_id} from ${config.company_name || "ArchSpace"}`;
  const message =
    String(req.body.message || "").trim() ||
    `Dear ${quote.client_name},\n\nPlease find attached quotation ${quote.quote_id} dated ${quote.quote_date} for INR ${fmtMoney(quote.total_amount)}.`;
  try {
    await sendEmailWithConfig({
      to,
      cc: cc || undefined,
      subject,
      message,
      category: "quotation",
      refId: quote.quote_id,
      clientName: quote.client_name,
      dueDate: quote.valid_until || quote.quote_date,
      amountLabel: "Total Estimate",
      amountValue: `INR ${fmtMoney(quote.total_amount)}`,
      attachments: [{ filename: `${qid}.pdf`, content: buffer, contentType: "application/pdf" }],
    });
    logActivity(req, "email", "quotation", qid, `Emailed quotation ${qid} to ${to}.`);
    addFlash(req, "success", `Quotation ${qid} emailed to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `Email failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect(req.get("Referrer") || `/quotations/${qid}`));
});

router.get("/:qid/whatsapp/preview", requireModule("quotations", "write"), (req, res) => {
  const quote = db.quotations.get(String(req.params.qid));
  if (!quote) return res.status(404).json({ error: "Quotation not found." });
  const config = getConfigObject();
  return res.json({
    to: quote.client_phone || "",
    message: `Hello ${quote.client_name}, here is your quotation ${quote.quote_id} from ${config.company_name || "ArchSpace"} (Total: INR ${fmtMoney(quote.total_amount)}).`,
    attachment_note: `The quotation PDF (${quote.quote_id}.pdf) will be sent as a WhatsApp document.`,
  });
});

router.post("/:qid/whatsapp", requireModule("quotations", "write"), async (req, res) => {
  const qid = String(req.params.qid);
  const built = await generateQuotationPdf(qid);
  if (!built) {
    addFlash(req, "error", "Quotation not found.");
    return req.session.save(() => res.redirect("/quotations"));
  }
  const { quote, buffer } = built;
  const to = String(req.body.number || quote.client_phone || "").trim();
  const message =
    String(req.body.message || "").trim() ||
    `Hello ${quote.client_name}, here is your quotation ${quote.quote_id} (Total: INR ${fmtMoney(quote.total_amount)}).`;
  try {
    await sendWhatsappWithConfig({
      to,
      message,
      attachment: { filename: `${qid}.pdf`, content: buffer, mimeType: "application/pdf" },
    });
    logActivity(req, "whatsapp", "quotation", qid, `Sent quotation ${qid} via WhatsApp to ${to}.`);
    addFlash(req, "success", `Quotation ${qid} sent on WhatsApp to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `WhatsApp send failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect(req.get("Referrer") || `/quotations/${qid}`));
});

router.post("/:qid/status", requireModule("quotations", "write"), (req, res) => {
  const qid = String(req.params.qid);
  const newStatus = String(req.body.status || "") as Quotation["status"];
  if (!["draft", "sent", "accepted", "rejected", "expired"].includes(newStatus)) {
    addFlash(req, "error", "Invalid status.");
    return res.redirect("/quotations");
  }

  const quote = db.quotations.get(qid);
  if (!quote) {
    addFlash(req, "error", "Quotation not found.");
    return res.redirect("/quotations");
  }

  const role = currentRole(req);
  if (role !== "admin") {
    if (newStatus !== "sent") {
      addFlash(req, "error", "Only an administrator can set that status.");
      return res.redirect(req.get("Referrer") || "/quotations");
    }
    if (quote.status !== "draft") {
      addFlash(req, "error", "Only draft quotations can be submitted for sending.");
      return res.redirect(req.get("Referrer") || "/quotations");
    }
    quote.approval_status = "pending";
    quote.sent_requested_by = currentUsername(req);
    quote.sent_reviewed_by = null;
    quote.sent_reviewed_at = null;
    quote.sent_review_note = null;
    quote.updated_at = nowIso();
    logActivity(req, "request_approval", "quotation", qid, "Requested admin approval to mark quotation as sent.");
    addFlash(req, "success", `Quotation ${qid} submitted to the admin for approval before it's marked sent.`);
    return res.redirect(req.get("Referrer") || "/quotations");
  }

  quote.status = newStatus;
  quote.updated_at = nowIso();
  if (newStatus === "sent") {
    quote.approval_status = "none";
    quote.sent_reviewed_by = currentUsername(req);
    quote.sent_reviewed_at = nowIso();
  }
  logActivity(req, "status_change", "quotation", qid, `Marked quotation as ${newStatus}.`);
  addFlash(req, "success", `Quotation ${qid} marked as ${newStatus}.`);
  return res.redirect(req.get("Referrer") || "/quotations");
});

router.post("/:qid/approve-send", adminOnly, (req, res) => {
  const qid = String(req.params.qid);
  const quote = db.quotations.get(qid);
  if (!quote || quote.approval_status !== "pending") {
    addFlash(req, "error", "There is no pending send-approval request for this quotation.");
    return res.redirect(req.get("Referrer") || "/quotations");
  }
  const reqBy = quote.sent_requested_by;
  quote.status = "sent";
  quote.approval_status = "none";
  quote.sent_reviewed_by = currentUsername(req);
  quote.sent_reviewed_at = nowIso();
  quote.sent_review_note = null;
  quote.updated_at = nowIso();
  logActivity(req, "approve", "quotation", qid, `Approved sending quotation (requested by ${reqBy}).`);
  addFlash(req, "success", `Quotation ${qid} approved and marked as sent.`);
  return res.redirect(req.get("Referrer") || "/quotations");
});

router.post("/:qid/reject-send", adminOnly, (req, res) => {
  const qid = String(req.params.qid);
  const note = String(req.body.note || "").trim();
  const quote = db.quotations.get(qid);
  if (!quote || quote.approval_status !== "pending") {
    addFlash(req, "error", "There is no pending send-approval request for this quotation.");
    return res.redirect(req.get("Referrer") || "/quotations");
  }
  const reqBy = quote.sent_requested_by;
  quote.approval_status = "rejected";
  quote.sent_reviewed_by = currentUsername(req);
  quote.sent_reviewed_at = nowIso();
  quote.sent_review_note = note || "Rejected by admin.";
  quote.updated_at = nowIso();
  logActivity(req, "reject", "quotation", qid, `Rejected sending quotation (requested by ${reqBy}).`);
  addFlash(req, "success", `Send request for ${qid} was rejected.`);
  return res.redirect(req.get("Referrer") || "/quotations");
});

router.post("/:qid/convert", requireModule("quotations", "write"), (req, res) => {
  if (!hasModuleAccess(req, "projects", "write")) {
    addFlash(req, "error", "You don't have permission to convert quotations into projects.");
    return res.redirect(req.get("Referrer") || "/quotations");
  }
  const qid = String(req.params.qid);
  const quote = db.quotations.get(qid);
  if (!quote) {
    addFlash(req, "error", "Quotation not found.");
    return res.redirect("/quotations");
  }
  if (quote.status !== "accepted") {
    addFlash(req, "error", "Only accepted quotations can be converted into a project.");
    return res.redirect("/quotations");
  }
  if (quote.converted_to_project) {
    addFlash(req, "error", "This quotation has already been converted to a project.");
    return res.redirect("/quotations");
  }
  if (!quote.user_id) {
    addFlash(req, "error", "This quotation isn't linked to a CRM client, so it can't be tracked as a project. Link a client first.");
    return res.redirect("/quotations");
  }

  const now = nowIso();
  const pid = nextProjectId();
  const title = `${quote.client_name} - ${quote.client_site || "Project"}`;
  db.projects.set(pid, {
    project_id: pid,
    quote_id: qid,
    user_id: quote.user_id,
    title,
    project_type: null,
    status: "planning",
    progress_percent: 0,
    budget: quote.total_amount,
    start_date: todayStr(),
    expected_end_date: null,
    actual_end_date: null,
    site_location: quote.client_site || null,
    notes: "",
    created_at: now,
    updated_at: now,
  });

  ["Concept Design", "Design Approval", "Working Drawings", "Execution", "Handover"].forEach((m, i) => {
    db.projectMilestones.push({
      id: db.seq.milestone++,
      project_id: pid,
      title: m,
      status: "pending",
      due_date: null,
      completed_date: null,
      sort_order: i,
    });
  });

  quote.converted_to_project = 1;
  quote.updated_at = now;

  logActivity(req, "convert", "quotation", qid, `Converted quotation to project ${pid}.`);
  addFlash(req, "success", `Quotation ${qid} converted to project ${pid}.`);
  return res.redirect(`/projects/${pid}`);
});

router.post("/:qid/delete", adminOnly, (req, res) => {
  const qid = String(req.params.qid);
  const quote = db.quotations.get(qid);
  if (quote && quote.converted_to_project) {
    addFlash(req, "error", "Cannot delete a quotation that has already been converted to a project.");
    return res.redirect("/quotations");
  }
  db.quotations.delete(qid);
  db.quotationSpecs = db.quotationSpecs.filter((s) => s.quote_id !== qid);
  db.quotationItems = db.quotationItems.filter((i) => i.quote_id !== qid);
  logActivity(req, "delete", "quotation", qid, "Deleted quotation.");
  addFlash(req, "success", "Quotation deleted. Its PDF file was left on disk in case you need it back.");
  return res.redirect("/quotations");
});

router.get("/:qid", requireModule("quotations", "read"), (req, res) => {
  const qid = String(req.params.qid);
  const quote = db.quotations.get(qid);
  if (!quote) {
    addFlash(req, "error", "Quotation not found.");
    return res.redirect("/quotations");
  }
  const specs = db.quotationSpecs.filter((s) => s.quote_id === qid).sort((a, b) => a.sort_order - b.sort_order);
  const clientSiteSpecs = buildClientSitePdfSpecs(
    quote.user_id,
    specs.map((s) => s.label)
  );
  const items = db.quotationItems.filter((i) => i.quote_id === qid).sort((a, b) => a.sort_order - b.sort_order);
  const project = Array.from(db.projects.values()).find((p) => p.quote_id === qid) || null;

  return res.render("quotations/detail", {
    active_tab: "quotations",
    quote,
    badge: statusBadge("quote", quote.status),
    specs,
    client_site_specs: clientSiteSpecs,
    items,
    project,
  });
});

export default router;
