import { Router } from "express";
import multer from "multer";
import { db, getConfigObject } from "../store.js";
import {
  addFlash,
  allowedImageFilename,
  isEmailConfigured,
  isWhatsappConfigured,
  logActivity,
  todayStr,
} from "../helpers.js";
import { adminOnly, getSession } from "../middleware.js";
import { buildBackupZipBuffer, restoreFromZipBuffer } from "../backup.js";
import {
  DRIVE_FOLDER_NAME,
  DRIVE_SCOPES,
  DriveApiError,
  deleteDriveBackup,
  downloadDriveBackup,
  extractBearerToken,
  getDriveScheduleSettings,
  isAutoBackupDue,
  isValidDriveId,
  listDriveBackups,
  loadFirebaseWebConfig,
  pruneOldDriveBackups,
  uploadBackupZipToDrive,
} from "../gdrive.js";
import { renderEmailHtml, sendEmailWithConfig, sendWhatsappWithConfig, type EmailCategory } from "../comms.js";
import {
  buildBillPdfBuffer,
  buildPaymentReceiptPdfBuffer,
  buildPaymentReminderPdfBuffer,
  buildQuotationPdfBuffer,
} from "../pdf.js";
import type { Bill, ClientUser, Payment, PaymentReminder, Quotation } from "../store.js";
import {
  EMAIL_TEMPLATES,
  PDF_TEMPLATES,
  getBillPdfTemplate,
  getEmailTemplate,
  getQuotationPdfTemplate,
  resolveEmailTemplate,
  resolvePdfTemplate,
} from "../templates.js";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
const backupUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

const COMPANY_FIELDS = [
  "company_name", "company_address", "company_phone", "company_email", "company_gstin",
  "architect_name", "architect_reg_id", "bank_details", "bank_branch", "upi_id",
];
const POLICY_FIELDS = [
  "gst_rate", "validity_days", "bill_due_days", "terms_conditions", "bill_terms_conditions",
];
const COMM_FIELDS = [
  "smtp_host", "smtp_port", "smtp_username", "smtp_from_email", "whatsapp_phone_number_id",
];

function asArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((v) => String(v ?? ""));
  if (val === undefined || val === null) return [];
  return [String(val)];
}

function saveFields(body: Record<string, unknown>, fieldList: string[]) {
  for (const field of fieldList) {
    if (field in body) {
      db.systemConfig.set(field, String(body[field] ?? ""));
    }
  }
}

function saveCheckbox(body: Record<string, unknown>, fieldName: string) {
  const val = ["on", "1", "true"].includes(String(body[fieldName] ?? "")) ? "1" : "0";
  db.systemConfig.set(fieldName, val);
}

function saveSecretIfProvided(body: Record<string, unknown>, fieldName: string) {
  const val = String(body[fieldName] ?? "");
  if (val) db.systemConfig.set(fieldName, val);
}

function handleAssetUpload(
  files: Record<string, Express.Multer.File[]> | undefined,
  fileKey: string,
  prefix: string,
  configKey: string,
  label: string,
  req: Parameters<typeof addFlash>[0]
) {
  const file = files?.[fileKey]?.[0];
  if (!file) return;
  if (!allowedImageFilename(file.originalname)) {
    addFlash(req, "warning", `${label} was not a valid image and was not saved.`);
    return;
  }
  const ext = file.originalname.split(".").pop()?.toLowerCase() || "png";
  db.uploadedBlobs.set(`asset:${prefix}`, {
    buffer: file.buffer,
    mimetype: file.mimetype,
    originalname: file.originalname,
  });
  db.systemConfig.set(configKey, ext);
  addFlash(req, "success", `${label} updated.`);
}

router.use(adminOnly);

router.get("/", (_req, res) => res.redirect("/admin/company"));

router.get("/company", (_req, res) => {
  const config = getConfigObject();
  res.render("admin/company", {
    active_tab: "admin",
    settings_tab: "company",
    config,
    logo_exists: db.uploadedBlobs.has("asset:logo"),
    sig_exists: db.uploadedBlobs.has("asset:signature"),
    qr_exists: db.uploadedBlobs.has("asset:upi_qr"),
  });
});

router.post(
  "/company",
  upload.fields([
    { name: "logo_file", maxCount: 1 },
    { name: "signature_file", maxCount: 1 },
    { name: "qr_file", maxCount: 1 },
  ]),
  (req, res) => {
    saveFields(req.body, COMPANY_FIELDS);
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    handleAssetUpload(files, "logo_file", "logo", "logo_ext", "Company logo", req);
    handleAssetUpload(files, "signature_file", "signature", "signature_ext", "Authorized signature", req);
    handleAssetUpload(files, "qr_file", "upi_qr", "upi_qr_ext", "UPI QR code", req);
    logActivity(req, "update", "settings", null, "Updated company profile settings.");
    addFlash(req, "success", "Company profile saved.");
    return res.redirect("/admin/company");
  }
);

router.post("/company/logo/delete", (req, res) => {
  db.uploadedBlobs.delete("asset:logo");
  db.systemConfig.set("logo_ext", "");
  if (req.get("X-Requested-With") === "fetch") return res.json({ ok: true });
  addFlash(req, "success", "Logo removed.");
  return res.redirect("/admin/company");
});

router.post("/company/signature/delete", (req, res) => {
  db.uploadedBlobs.delete("asset:signature");
  db.systemConfig.set("signature_ext", "");
  if (req.get("X-Requested-With") === "fetch") return res.json({ ok: true });
  addFlash(req, "success", "Signature removed.");
  return res.redirect("/admin/company");
});

router.post("/company/qr/delete", (req, res) => {
  db.uploadedBlobs.delete("asset:upi_qr");
  db.systemConfig.set("upi_qr_ext", "");
  if (req.get("X-Requested-With") === "fetch") return res.json({ ok: true });
  addFlash(req, "success", "UPI QR code removed.");
  return res.redirect("/admin/company");
});

router.get("/policies", (_req, res) => {
  const config = getConfigObject();
  res.render("admin/policies", {
    active_tab: "admin",
    settings_tab: "policies",
    config,
    specs_list: db.defaultSpecs.map((s) => [s.label, s.value]),
    pricing_list: db.defaultPricing.map((p) => [p.description, p.amount]),
  });
});

router.post("/policies", (req, res) => {
  saveFields(req.body, POLICY_FIELDS);
  const specLabels = asArray(req.body["spec_label[]"] ?? req.body.spec_label);
  const specValues = asArray(req.body["spec_value[]"] ?? req.body.spec_value);
  db.defaultSpecs = [];
  for (let i = 0; i < specLabels.length; i++) {
    const l = (specLabels[i] || "").trim();
    if (l) db.defaultSpecs.push({ label: l, value: (specValues[i] || "").trim() });
  }

  const priceDescs = asArray(req.body["price_desc[]"] ?? req.body.price_desc);
  const priceAmounts = asArray(req.body["price_amount[]"] ?? req.body.price_amount);
  db.defaultPricing = [];
  for (let i = 0; i < priceDescs.length; i++) {
    const d = (priceDescs[i] || "").trim();
    if (d) db.defaultPricing.push({ description: d, amount: (priceAmounts[i] || "").trim() });
  }

  logActivity(req, "update", "settings", null, "Updated policies & specifications settings.");
  addFlash(req, "success", "Policies & specifications saved.");
  return res.redirect("/admin/policies");
});

router.get("/communications", (_req, res) => {
  const config = getConfigObject();
  res.render("admin/communications", {
    active_tab: "admin",
    settings_tab: "communications",
    config,
    email_configured: isEmailConfigured(config),
    whatsapp_configured: isWhatsappConfigured(config),
    email_logo_exists: db.uploadedBlobs.has("asset:email_logo"),
  });
});

router.post("/communications", upload.fields([{ name: "email_logo_file", maxCount: 1 }]), (req, res) => {
  saveFields(req.body, COMM_FIELDS);
  saveCheckbox(req.body, "smtp_use_tls");
  saveSecretIfProvided(req.body, "smtp_password");
  saveSecretIfProvided(req.body, "whatsapp_access_token");
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  handleAssetUpload(files, "email_logo_file", "email_logo", "email_logo_ext", "Email logo", req);
  logActivity(req, "update", "settings", null, "Updated email & WhatsApp settings.");
  addFlash(req, "success", "Email & WhatsApp settings saved.");
  return req.session.save(() => res.redirect("/admin/communications"));
});

router.post("/communications/email-logo/delete", (req, res) => {
  db.uploadedBlobs.delete("asset:email_logo");
  db.systemConfig.set("email_logo_ext", "");
  if (req.get("X-Requested-With") === "fetch") return res.json({ ok: true });
  addFlash(req, "success", "Email logo removed.");
  return res.redirect("/admin/communications");
});

router.post("/test-email", async (req, res) => {
  const to = String(req.body.test_email || "").trim();
  const config = getConfigObject();
  const firmName = config.company_name || "ArchSpace";
  try {
    await sendEmailWithConfig({
      to,
      subject: `Test Email from ${firmName}`,
      message: `Hello,\n\nThis is a test email from ${firmName} confirming your SMTP settings are working correctly.`,
      category: "test",
      refId: "SMTP-TEST",
    });
    logActivity(req, "test_email", "settings", null, `Sent test email to ${to}.`);
    addFlash(req, "success", `Test email sent to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `Failed to send test email: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect("/admin/communications"));
});

router.post("/test-whatsapp", async (req, res) => {
  const to = String(req.body.test_number || "").trim();
  const config = getConfigObject();
  const firmName = config.company_name || "ArchSpace";
  try {
    await sendWhatsappWithConfig({
      to,
      message: `Hello from ${firmName}! Your WhatsApp Cloud API settings are working correctly.`,
    });
    logActivity(req, "test_whatsapp", "settings", null, `Sent test WhatsApp message to ${to}.`);
    addFlash(req, "success", `Test WhatsApp message sent to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `Failed to send WhatsApp message: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect("/admin/communications"));
});

function handleDriveRouteError(res: import("express").Response, err: unknown) {
  if (err instanceof DriveApiError) {
    return res.status(err.status === 401 ? 401 : err.status >= 400 && err.status < 600 ? err.status : 502).json({
      ok: false,
      error: err.status === 401 ? "Google Drive session expired. Please reconnect Google Drive." : err.message,
      needsAuth: err.status === 401,
    });
  }
  return res.status(500).json({ ok: false, error: (err as Error)?.message || "Unexpected Google Drive error." });
}

function buildDriveBackupFilename(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `archspace_backup_${stamp}.zip`;
}

router.get("/backup", (req, res) => {
  const sess = getSession(req);
  const lastRestore = sess.lastRestoreSummary || null;
  const config = getConfigObject();
  const driveSettings = getDriveScheduleSettings(config);
  const firebaseWebConfig = loadFirebaseWebConfig();
  res.render("admin/backup", {
    active_tab: "admin",
    settings_tab: "backup",
    last_restore: lastRestore,
    drive_settings: driveSettings,
    drive_folder_name: DRIVE_FOLDER_NAME,
    drive_scopes: DRIVE_SCOPES,
    drive_auto_due: isAutoBackupDue(config),
    firebase_web_config: firebaseWebConfig,
  });
});

router.post("/backup/drive/settings", (req, res) => {
  const isFetch = req.get("X-Requested-With") === "fetch";
  const rawEnabled = String(req.body.drive_auto_backup_enabled ?? "");
  const enabled = ["on", "1", "true"].includes(rawEnabled) ? "1" : "0";
  const rawInterval = String(req.body.drive_auto_backup_interval || "daily").toLowerCase();
  const interval = rawInterval === "weekly" || rawInterval === "monthly" ? rawInterval : "daily";
  const rawKeep = Number.parseInt(String(req.body.drive_backup_keep_count || "0"), 10);
  const keepCount = [0, 5, 10, 20, 30].includes(rawKeep) ? rawKeep : 0;

  db.systemConfig.set("drive_auto_backup_enabled", enabled);
  db.systemConfig.set("drive_auto_backup_interval", interval);
  db.systemConfig.set("drive_backup_keep_count", String(keepCount));

  logActivity(
    req,
    "update",
    "backup",
    null,
    `Updated Google Drive auto-backup settings (${enabled === "1" ? `ON, ${interval}` : "OFF"}, keep: ${keepCount || "all"}).`
  );

  if (isFetch) {
    const config = getConfigObject();
    return res.json({
      ok: true,
      drive_settings: getDriveScheduleSettings(config),
      drive_auto_due: isAutoBackupDue(config),
    });
  }
  addFlash(req, "success", "Google Drive auto-backup schedule saved.");
  return req.session.save(() => res.redirect("/admin/backup"));
});

router.get("/backup/drive/files", async (req, res) => {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ ok: false, error: "Connect Google Drive first.", needsAuth: true });
  }
  try {
    const result = await listDriveBackups(token);
    return res.json({ ok: true, folder: result.folder, files: result.files });
  } catch (err) {
    return handleDriveRouteError(res, err);
  }
});

router.post("/backup/drive/upload", async (req, res) => {
  if (req.get("X-Requested-With") !== "fetch") {
    return res.status(403).json({ ok: false, error: "Invalid request origin header." });
  }
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ ok: false, error: "Connect Google Drive first.", needsAuth: true });
  }
  const mode = String(req.body?.mode || "manual") === "auto" ? "auto" : "manual";
  try {
    const zipBuf = buildBackupZipBuffer();
    const fileName = buildDriveBackupFilename();
    const { folder, file } = await uploadBackupZipToDrive(token, zipBuf, fileName);
    const nowIso = new Date().toISOString();

    db.systemConfig.set("drive_backup_folder_id", folder.id);
    db.systemConfig.set("drive_last_backup_at", nowIso);
    db.systemConfig.set("drive_last_backup_file_id", file.id);
    db.systemConfig.set("drive_last_backup_file_name", file.name);
    db.systemConfig.set("drive_last_backup_size", String(file.size || zipBuf.length));
    db.systemConfig.set("drive_last_backup_mode", mode);

    const settings = getDriveScheduleSettings(getConfigObject());
    let pruned = 0;
    if (settings.keepCount > 0) {
      pruned = await pruneOldDriveBackups(token, settings.keepCount);
    }

    logActivity(
      req,
      "export",
      "backup",
      null,
      `${mode === "auto" ? "Auto-" : ""}backed up workspace to Google Drive (${file.name}, ${Math.max(1, Math.round(zipBuf.length / 1024))} KB${pruned ? `, pruned ${pruned} old` : ""}).`
    );

    return res.json({
      ok: true,
      folder,
      file,
      mode,
      pruned,
      last_backup_at: nowIso,
    });
  } catch (err) {
    return handleDriveRouteError(res, err);
  }
});

router.post("/backup/drive/restore", async (req, res) => {
  if (req.get("X-Requested-With") !== "fetch") {
    return res.status(403).json({ ok: false, error: "Invalid request origin header." });
  }
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ ok: false, error: "Connect Google Drive first.", needsAuth: true });
  }
  if (String(req.body?.confirm_restore || "") !== "yes") {
    return res.status(400).json({ ok: false, error: "Explicit restore confirmation is required." });
  }
  const fileId = String(req.body?.fileId || "").trim();
  if (!isValidDriveId(fileId)) {
    return res.status(400).json({ ok: false, error: "Invalid Google Drive file ID." });
  }
  try {
    const { buffer, name } = await downloadDriveBackup(token, fileId);
    const summary = await restoreFromZipBuffer(buffer);
    const sess = getSession(req);
    const restoredAccounts = Array.from(db.accounts.values());
    const matched =
      restoredAccounts.find((a) => a.username === sess.username && a.status === "active") ||
      restoredAccounts.find((a) => a.role === "admin" && a.status === "active") ||
      restoredAccounts[0];
    if (matched) {
      sess.logged_in = true;
      sess.account_id = matched.account_id;
      sess.username = matched.username;
      sess.full_name = matched.full_name;
      sess.role = matched.role;
    }
    sess.lastRestoreSummary = summary;
    logActivity(
      req,
      "restore",
      "backup",
      null,
      `Restored ${summary.format.toUpperCase()} backup from Google Drive: ${name} (${summary.users} clients, ${summary.quotations} quotations, ${summary.projects} projects, ${summary.bills} bills, ${summary.payments} payments, ${summary.files} files).`
    );
    await new Promise<void>((resolve) => req.session.save(() => resolve()));
    return res.json({ ok: true, fileName: name, summary });
  } catch (err) {
    return handleDriveRouteError(res, err);
  }
});

router.delete("/backup/drive/files/:fileId", async (req, res) => {
  if (req.get("X-Requested-With") !== "fetch") {
    return res.status(403).json({ ok: false, error: "Invalid request origin header." });
  }
  if (req.get("X-Confirm-Delete") !== "yes") {
    return res.status(400).json({ ok: false, error: "Explicit delete confirmation is required." });
  }
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ ok: false, error: "Connect Google Drive first.", needsAuth: true });
  }
  const fileId = String(req.params.fileId || "").trim();
  if (!isValidDriveId(fileId)) {
    return res.status(400).json({ ok: false, error: "Invalid Google Drive file ID." });
  }
  try {
    await deleteDriveBackup(token, fileId);
    logActivity(req, "delete", "backup", null, `Deleted backup file from Google Drive (${fileId}).`);
    return res.json({ ok: true });
  } catch (err) {
    return handleDriveRouteError(res, err);
  }
});

router.get("/backup/download", (req, res) => {
  try {
    const zipBuf = buildBackupZipBuffer();
    logActivity(req, "export", "backup", null, "Downloaded full workspace backup (.zip).");
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="archspace_backup_${todayStr()}.zip"`);
    return res.send(zipBuf);
  } catch (err) {
    addFlash(req, "error", `Failed to build backup: ${(err as Error).message}`);
    return req.session.save(() => res.redirect("/admin/backup"));
  }
});

router.post("/backup/restore", backupUpload.single("backup_file"), async (req, res) => {
  if (String(req.body.confirm_restore || "") !== "yes") {
    addFlash(req, "error", "Please tick the confirmation checkbox before restoring.");
    return req.session.save(() => res.redirect("/admin/backup"));
  }
  if (!req.file || !req.file.buffer?.length) {
    addFlash(req, "error", "Please choose a .zip backup file to restore.");
    return req.session.save(() => res.redirect("/admin/backup"));
  }
  try {
    const summary = await restoreFromZipBuffer(req.file.buffer);
    const sess = getSession(req);
    const restoredAccounts = Array.from(db.accounts.values());
    const matched =
      restoredAccounts.find((a) => a.username === sess.username && a.status === "active") ||
      restoredAccounts.find((a) => a.role === "admin" && a.status === "active") ||
      restoredAccounts[0];
    if (matched) {
      sess.logged_in = true;
      sess.account_id = matched.account_id;
      sess.username = matched.username;
      sess.full_name = matched.full_name;
      sess.role = matched.role;
    }
    sess.lastRestoreSummary = summary;
    logActivity(
      req,
      "restore",
      "backup",
      null,
      `Restored ${summary.format.toUpperCase()} backup (${summary.users} clients, ${summary.quotations} quotations, ${summary.projects} projects, ${summary.bills} bills, ${summary.payments} payments, ${summary.files} files).`
    );
    addFlash(
      req,
      "success",
      `Backup restored (${summary.users} clients, ${summary.quotations} quotations, ${summary.projects} projects, ${summary.bills} bills, ${summary.payments} payments, ${summary.files} files${summary.milestones ? `, ${summary.milestones} stages` : ""}).`
    );
  } catch (err) {
    addFlash(req, "error", `Backup restore failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect("/admin/backup"));
});

router.get("/account", (_req, res) => {
  res.render("admin/account", {
    active_tab: "admin",
    settings_tab: "account",
    config: getConfigObject(),
  });
});

router.post("/account", (req, res) => {
  saveFields(req.body, ["theme_default"]);
  saveCheckbox(req.body, "hide_financials_default");
  logActivity(req, "update", "settings", null, "Updated dashboard default settings.");
  addFlash(req, "success", "Dashboard defaults saved.");
  return res.redirect("/admin/account");
});

/* ----------------------------------------------------------------------------
 * PDF & EMAIL DESIGN TEMPLATES
 * ---------------------------------------------------------------------------- */

router.get("/templates", (_req, res) => {
  const config = getConfigObject();
  res.render("admin/templates", {
    active_tab: "admin",
    settings_tab: "templates",
    config,
    pdf_templates: PDF_TEMPLATES,
    email_templates: EMAIL_TEMPLATES,
    selected_quotation_pdf: getQuotationPdfTemplate(config),
    selected_bill_pdf: getBillPdfTemplate(config),
    selected_email_template: getEmailTemplate(config),
  });
});

router.post("/templates", (req, res) => {
  const qTpl = resolvePdfTemplate(req.body.quotation_pdf_template);
  const bTpl = resolvePdfTemplate(req.body.bill_pdf_template);
  const eTpl = resolveEmailTemplate(req.body.email_template);
  db.systemConfig.set("quotation_pdf_template", qTpl);
  db.systemConfig.set("bill_pdf_template", bTpl);
  db.systemConfig.set("email_template", eTpl);
  logActivity(
    req,
    "update",
    "settings",
    null,
    `Updated templates (Quotation PDF: ${qTpl}, Billing PDF: ${bTpl}, Email: ${eTpl}).`
  );
  addFlash(req, "success", "PDF and email design templates saved.");
  return req.session.save(() => res.redirect("/admin/templates"));
});

function buildSampleQuotation(config: Record<string, string>): Quotation {
  const gstRate = Number(config.gst_rate || 18) || 18;
  const subtotal = 245000;
  const discount = 15000;
  const taxable = subtotal - discount;
  const gstAmount = Math.round((taxable * gstRate) / 100);
  const today = todayStr();
  return {
    quote_id: "QTN-2026-0042",
    user_id: "USR-SAMPLE",
    client_name: "Ananya & Vikram Mehta",
    client_address: "Plot 14, Sector 18, DLF Phase 2, Gurugram",
    client_phone: "+91-9810012345",
    client_email: "mehta.residence@example.com",
    client_site: "Bungalow Renovation & Interiors",
    quote_date: today,
    valid_until: today,
    version: "v1",
    subtotal,
    discount_type: "amount",
    discount_value: discount,
    discount_amount: discount,
    gst_inclusive: 0,
    gst_rate: gstRate,
    gst_amount: gstAmount,
    total_amount: taxable + gstAmount,
    status: "sent",
    pdf_path: null,
    converted_to_project: 0,
    approval_status: "none",
    sent_requested_by: null,
    sent_reviewed_by: null,
    sent_reviewed_at: null,
    sent_review_note: null,
    created_at: today,
    updated_at: today,
  };
}

function buildSampleBillData(config: Record<string, string>): {
  bill: Bill;
  client: ClientUser;
  payments: Payment[];
  reminder: PaymentReminder;
} {
  const gstRate = Number(config.gst_rate || 18) || 18;
  const subtotal = 180000;
  const gstAmount = Math.round((subtotal * gstRate) / 100);
  const total = subtotal + gstAmount;
  const paid = 75000;
  const today = todayStr();
  const client: ClientUser = {
    user_id: "USR-SAMPLE",
    first_name: "Ananya",
    last_name: "Mehta",
    email: "mehta.residence@example.com",
    mobile: "+91-9810012345",
    alt_mobile: "",
    address: "Plot 14, Sector 18, DLF Phase 2, Gurugram",
    project_type: "Residential Villa",
    site_location: "DLF Phase 2, Gurugram",
    site_area: "2850 sq.ft.",
    site_photo_path: null,
    site_direction: "East",
    notes: "",
    created_at: today,
    updated_at: today,
  };
  const bill: Bill = {
    bill_id: "INV-2026-0018",
    project_id: "PRJ-2026-0009",
    quote_id: "QTN-2026-0042",
    user_id: client.user_id,
    bill_date: today,
    due_date: today,
    description: "Stage 2 — Working Drawings & 3D Visualization",
    subtotal,
    gst_rate: gstRate,
    gst_amount: gstAmount,
    total_amount: total,
    amount_paid: paid,
    status: "partial",
    is_final: 0,
    show_quote_breakdown: 0,
    pdf_path: null,
    created_at: today,
    updated_at: today,
  };
  const payments: Payment[] = [
    {
      payment_id: 101,
      bill_id: bill.bill_id,
      amount: paid,
      payment_date: today,
      method: "UPI / NEFT",
      reference_note: "UTR8291044312",
      screenshot_path: null,
      receipt_path: null,
      created_at: today,
    },
  ];
  const reminder: PaymentReminder = {
    id: 1,
    bill_id: bill.bill_id,
    amount: Math.max(0, total - paid),
    due_date: today,
    note: "Balance installment upon completion of working drawings",
    status: "pending",
    created_at: today,
    updated_at: today,
  };
  return { bill, client, payments, reminder };
}

router.get("/templates/preview/quotation/:tpl", async (req, res) => {
  const tpl = resolvePdfTemplate(req.params.tpl);
  const config = getConfigObject();
  const quote = buildSampleQuotation(config);
  const specs: Array<[string, string]> = [
    ["Project Type", "Residential Villa (G+1)"],
    ["Built-up Area", "2,850 sq.ft."],
    ["Scope", "Architecture, Structural & Interior Design"],
    ["Deliverables", "Concept, Working Drawings, 3D Views & Site Visits"],
  ];
  const pricing: Array<[string, string]> = [
    ["Architectural Concept & Floor Plans", "85,000.00"],
    ["3D Elevation & Interior Renders (6 views)", "60,000.00"],
    ["Structural & MEP Working Drawings", "70,000.00"],
    ["Site Supervision (4 Milestone Visits)", "30,000.00"],
  ];
  try {
    const buf = await buildQuotationPdfBuffer(config, quote, specs, pricing, tpl);
    const disp = req.query.download === "1" ? "attachment" : "inline";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${disp}; filename="sample_quotation_${tpl}.pdf"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(buf);
  } catch (err) {
    return res.status(500).send(`Preview error: ${(err as Error).message}`);
  }
});

router.get("/templates/preview/bill/:tpl", async (req, res) => {
  const tpl = resolvePdfTemplate(req.params.tpl);
  const docKind = String(req.query.doc || "bill").toLowerCase();
  const config = getConfigObject();
  const { bill, client, payments, reminder } = buildSampleBillData(config);
  const items: Array<[string, string]> = [
    ["Stage 2: Working Drawings & GFC Package", "1,20,000.00"],
    ["3D Interior Visualization — Living & Kitchen", "60,000.00"],
  ];
  try {
    let buf: Buffer;
    if (docKind === "receipt") {
      buf = await buildPaymentReceiptPdfBuffer(
        config,
        bill,
        client,
        payments[0],
        bill.amount_paid,
        Math.max(0, bill.total_amount - bill.amount_paid),
        tpl
      );
    } else if (docKind === "reminder") {
      buf = await buildPaymentReminderPdfBuffer(config, bill, client, reminder, tpl);
    } else {
      buf = await buildBillPdfBuffer(config, bill, client, items, payments, {
        is_final: docKind === "final",
        template: tpl,
      });
    }
    const disp = req.query.download === "1" ? "attachment" : "inline";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${disp}; filename="sample_${docKind}_${tpl}.pdf"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(buf);
  } catch (err) {
    return res.status(500).send(`Preview error: ${(err as Error).message}`);
  }
});

router.get("/templates/preview/email/:tpl", (req, res) => {
  const tpl = resolveEmailTemplate(req.params.tpl);
  const rawCat = String(req.query.category || "quotation").toLowerCase();
  const allowedCats: EmailCategory[] = ["quotation", "bill", "receipt", "reminder", "project_file", "test"];
  const category: EmailCategory = allowedCats.includes(rawCat as EmailCategory) ? (rawCat as EmailCategory) : "quotation";
  const config = getConfigObject();
  const firmName = config.company_name || "ArchSpace";
  const signOff = config.architect_name || firmName;
  const logoBlob = db.uploadedBlobs.get("asset:email_logo") || db.uploadedBlobs.get("asset:logo");
  const logoSrc = logoBlob
    ? `data:${logoBlob.mimetype || "image/png"};base64,${logoBlob.buffer.toString("base64")}`
    : undefined;
  const today = todayStr();

  const samples: Record<EmailCategory, { subject: string; message: string; refId: string; amountLabel?: string; amountValue?: string; dueDate?: string; attachmentNames?: string[] }> = {
    quotation: {
      subject: `Quotation QTN-2026-0042 from ${firmName}`,
      message: `Dear Ananya & Vikram Mehta,\n\nThank you for discussing your residence renovation with us. Please find attached quotation QTN-2026-0042 covering architectural concept plans, working drawings, and 3D renders.\n\nWe would be happy to walk through the scope at your convenience.\n\nWarm regards,\n${signOff}`,
      refId: "QTN-2026-0042",
      amountLabel: "Total Estimate",
      amountValue: "INR 2,71,400.00",
      dueDate: today,
      attachmentNames: ["QTN-2026-0042.pdf"],
    },
    bill: {
      subject: `Invoice INV-2026-0018 from ${firmName}`,
      message: `Dear Ananya Mehta,\n\nPlease find attached Invoice INV-2026-0018 for Stage 2 — Working Drawings & 3D Visualization.\n\nKindly share the transaction reference once processed.\n\nWarm regards,\n${signOff}`,
      refId: "INV-2026-0018",
      amountLabel: "Invoice Total",
      amountValue: "INR 2,12,400.00",
      dueDate: today,
      attachmentNames: ["INV-2026-0018.pdf"],
    },
    receipt: {
      subject: `Payment Receipt for Bill INV-2026-0018`,
      message: `Dear Ananya Mehta,\n\nThank you for your payment of INR 75,000.00 received on ${today}. Your official payment receipt is attached for your records.\n\nWarm regards,\n${signOff}`,
      refId: "RCP-INV-2026-0018-101",
      amountLabel: "Amount Received",
      amountValue: "INR 75,000.00",
      dueDate: today,
      attachmentNames: ["receipt_INV-2026-0018_101.pdf"],
    },
    reminder: {
      subject: `Payment Reminder for Bill INV-2026-0018`,
      message: `Dear Ananya Mehta,\n\nThis is a friendly reminder regarding the scheduled balance installment against Bill INV-2026-0018. The reminder PDF with bank and UPI details is attached.\n\nPlease let us know if you have any questions.\n\nWarm regards,\n${signOff}`,
      refId: "INV-2026-0018",
      amountLabel: "Installment Due",
      amountValue: "INR 1,37,400.00",
      dueDate: today,
      attachmentNames: ["reminder_INV-2026-0018_1.pdf"],
    },
    project_file: {
      subject: `Living_Room_Elevation_R3.pdf — Project PRJ-2026-0009`,
      message: `Dear Ananya Mehta,\n\nPlease find attached the revised living room elevation drawing for your review and sign-off.\n\nWarm regards,\n${signOff}`,
      refId: "PRJ-2026-0009",
      attachmentNames: ["Living_Room_Elevation_R3.pdf"],
    },
    test: {
      subject: `Test Email from ${firmName}`,
      message: `Hello,\n\nThis is a test email from ${firmName} confirming your SMTP settings are working correctly.`,
      refId: "SMTP-TEST",
    },
    general: {
      subject: `Message from ${firmName}`,
      message: `Hello,\n\nThank you for connecting with ${firmName}.`,
      refId: "MSG-01",
    },
  };

  const s = samples[category];
  const html = renderEmailHtml({
    config,
    template: tpl,
    category,
    logoSrc,
    subject: s.subject,
    message: s.message,
    refId: s.refId,
    clientName: "Ananya & Vikram Mehta",
    amountLabel: s.amountLabel,
    amountValue: s.amountValue,
    dueDate: s.dueDate,
    attachmentNames: s.attachmentNames,
  });

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  return res.send(html);
});

export default router;
