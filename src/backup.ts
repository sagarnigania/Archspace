import path from "node:path";
import AdmZip from "adm-zip";
import initSqlJs, { type Database as SqlJsDatabase } from "sql.js";
import bcrypt from "bcryptjs";
import { resolveEmailTemplate, resolvePdfTemplate } from "./templates.js";
import {
  db,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
  nowIso,
  type Account,
  type AccountRole,
  type ActivityLogEntry,
  type Bill,
  type BillItem,
  type ClientUser,
  type Payment,
  type PaymentReminder,
  type Project,
  type ProjectFile,
  type ProjectMilestone,
  type Quotation,
  type QuotationItem,
  type QuotationSpec,
  type UploadedBlob,
} from "./store.js";

interface BlobIndexEntry {
  key: string;
  zipPath: string;
  mimetype: string;
  originalname: string;
}

interface JsonBackupPayload {
  version: number;
  exported_at: string;
  systemConfig: Record<string, string>;
  accounts: Account[];
  activityLog: ActivityLogEntry[];
  defaultSpecs: Array<{ label: string; value: string }>;
  defaultPricing: Array<{ description: string; amount: string }>;
  users: ClientUser[];
  quotations: Quotation[];
  quotationSpecs: QuotationSpec[];
  quotationItems: QuotationItem[];
  projects: Project[];
  projectMilestones: ProjectMilestone[];
  projectFiles: ProjectFile[];
  bills: Bill[];
  billItems: BillItem[];
  payments: Payment[];
  paymentReminders: PaymentReminder[];
  seq: typeof db.seq;
  blobIndex: BlobIndexEntry[];
}

export interface CsvFileReport {
  file: string;
  rows: number;
  imported: number;
  columns: string[];
}

export interface RestoreSummary {
  format: "json" | "sqlite" | "csv";
  users: number;
  quotations: number;
  projects: number;
  bills: number;
  payments: number;
  files: number;
  accounts: number;
  milestones?: number;
  sites?: number;
  details?: CsvFileReport[];
}

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  dwg: "application/acad",
  dxf: "application/dxf",
  zip: "application/zip",
  tif: "image/tiff",
  tiff: "image/tiff",
  rvt: "application/octet-stream",
  skp: "application/octet-stream",
};

function guessMime(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

function sanitizeZipFilename(name: string): string {
  return (name || "file").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
}

export function buildBackupZipBuffer(): Buffer {
  const zip = new AdmZip();
  const blobIndex: BlobIndexEntry[] = [];
  let idx = 0;

  for (const [key, blob] of db.uploadedBlobs.entries()) {
    idx += 1;
    const safeName = sanitizeZipFilename(blob.originalname || `blob_${idx}`);
    const zipPath = `blobs/${idx}_${safeName}`;
    zip.addFile(zipPath, blob.buffer);
    blobIndex.push({
      key,
      zipPath,
      mimetype: blob.mimetype || guessMime(safeName),
      originalname: blob.originalname || safeName,
    });
  }

  // Also include friendly assets/* copies for compatibility
  const assetMappings: Array<[string, string, string]> = [
    ["asset:logo", "logo", db.systemConfig.get("logo_ext") || "png"],
    ["asset:signature", "signature", db.systemConfig.get("signature_ext") || "png"],
    ["asset:upi_qr", "upi_qr", db.systemConfig.get("upi_qr_ext") || "png"],
    ["asset:email_logo", "email_logo", db.systemConfig.get("email_logo_ext") || "png"],
  ];
  for (const [blobKey, baseName, ext] of assetMappings) {
    const blob = db.uploadedBlobs.get(blobKey);
    if (blob) {
      zip.addFile(`assets/${baseName}.${ext || "png"}`, blob.buffer);
    }
  }

  const payload: JsonBackupPayload = {
    version: 2,
    exported_at: nowIso(),
    systemConfig: Object.fromEntries(db.systemConfig.entries()),
    accounts: Array.from(db.accounts.values()),
    activityLog: db.activityLog,
    defaultSpecs: db.defaultSpecs,
    defaultPricing: db.defaultPricing,
    users: Array.from(db.users.values()),
    quotations: Array.from(db.quotations.values()),
    quotationSpecs: db.quotationSpecs,
    quotationItems: db.quotationItems,
    projects: Array.from(db.projects.values()),
    projectMilestones: db.projectMilestones,
    projectFiles: db.projectFiles,
    bills: Array.from(db.bills.values()),
    billItems: db.billItems,
    payments: Array.from(db.payments.values()),
    paymentReminders: Array.from(db.paymentReminders.values()),
    seq: { ...db.seq },
    blobIndex,
  };

  zip.addFile("backup.json", Buffer.from(JSON.stringify(payload, null, 2), "utf8"));
  return zip.toBuffer();
}

function ensureAdminAccountExists() {
  const hasActiveAdmin = Array.from(db.accounts.values()).some(
    (a) => a.role === "admin" && a.status === "active"
  );
  if (hasActiveAdmin) return;
  if (db.accounts.size === 0) {
    const ts = nowIso();
    db.accounts.set("ACC00001", {
      account_id: "ACC00001",
      full_name: "Administrator",
      username: DEFAULT_ADMIN_USERNAME,
      email: "",
      password_hash: bcrypt.hashSync(DEFAULT_ADMIN_PASSWORD, 10),
      role: "admin",
      status: "active",
      created_by: null,
      last_login_at: null,
      created_at: ts,
      updated_at: ts,
    });
  }
}

function clearDatabase() {
  db.accounts.clear();
  db.activityLog = [];
  db.defaultSpecs = [];
  db.defaultPricing = [];
  db.users.clear();
  db.quotations.clear();
  db.quotationSpecs = [];
  db.quotationItems = [];
  db.projects.clear();
  db.projectMilestones = [];
  db.projectFiles = [];
  db.bills.clear();
  db.billItems = [];
  db.payments.clear();
  db.paymentReminders.clear();
  db.uploadedBlobs.clear();
}

function recomputeSequences() {
  const maxOf = (nums: number[]) => nums.reduce((m, n) => (Number.isFinite(n) && n > m ? n : m), 0) + 1;
  db.seq.activity = maxOf(db.activityLog.map((x) => Number(x.id)));
  db.seq.spec = maxOf(db.quotationSpecs.map((x) => Number(x.id)));
  db.seq.qItem = maxOf(db.quotationItems.map((x) => Number(x.id)));
  db.seq.milestone = maxOf(db.projectMilestones.map((x) => Number(x.id)));
  db.seq.file = maxOf(db.projectFiles.map((x) => Number(x.id)));
  db.seq.bItem = maxOf(db.billItems.map((x) => Number(x.id)));
  db.seq.payment = maxOf(Array.from(db.payments.keys()).map((x) => Number(x)));
  db.seq.reminder = maxOf(Array.from(db.paymentReminders.keys()).map((x) => Number(x)));
}

function normalizeEntryName(name: string): string {
  return name.replace(/\\/g, "/").replace(/^\/+/, "");
}

function restoreFromJsonPayload(zip: AdmZip, payload: JsonBackupPayload): RestoreSummary {
  clearDatabase();

  if (payload.systemConfig && typeof payload.systemConfig === "object") {
    const incoming = payload.systemConfig as Record<string, unknown>;
    for (const [k, v] of Object.entries(incoming)) {
      db.systemConfig.set(k, String(v ?? ""));
    }
    db.systemConfig.set("quotation_pdf_template", "quotation_pdf_template" in incoming ? resolvePdfTemplate(incoming.quotation_pdf_template) : "classic");
    db.systemConfig.set("bill_pdf_template", "bill_pdf_template" in incoming ? resolvePdfTemplate(incoming.bill_pdf_template) : "classic");
    db.systemConfig.set("email_template", "email_template" in incoming ? resolveEmailTemplate(incoming.email_template) : "classic");
  } else {
    db.systemConfig.set("quotation_pdf_template", "classic");
    db.systemConfig.set("bill_pdf_template", "classic");
    db.systemConfig.set("email_template", "classic");
  }

  for (const a of payload.accounts || []) {
    if (a?.account_id) db.accounts.set(a.account_id, a);
  }
  db.activityLog = Array.isArray(payload.activityLog) ? payload.activityLog : [];
  db.defaultSpecs = Array.isArray(payload.defaultSpecs) ? payload.defaultSpecs : [];
  db.defaultPricing = Array.isArray(payload.defaultPricing) ? payload.defaultPricing : [];

  for (const u of payload.users || []) {
    if (u?.user_id) db.users.set(u.user_id, u);
  }
  for (const q of payload.quotations || []) {
    if (q?.quote_id) db.quotations.set(q.quote_id, q);
  }
  db.quotationSpecs = Array.isArray(payload.quotationSpecs) ? payload.quotationSpecs : [];
  db.quotationItems = Array.isArray(payload.quotationItems) ? payload.quotationItems : [];

  for (const p of payload.projects || []) {
    if (p?.project_id) db.projects.set(p.project_id, p);
  }
  db.projectMilestones = Array.isArray(payload.projectMilestones) ? payload.projectMilestones : [];
  db.projectFiles = Array.isArray(payload.projectFiles) ? payload.projectFiles : [];

  for (const b of payload.bills || []) {
    if (b?.bill_id) db.bills.set(b.bill_id, b);
  }
  db.billItems = Array.isArray(payload.billItems) ? payload.billItems : [];

  for (const pay of payload.payments || []) {
    if (pay && typeof pay.payment_id === "number") db.payments.set(pay.payment_id, pay);
  }
  for (const rem of payload.paymentReminders || []) {
    if (rem && typeof rem.id === "number") db.paymentReminders.set(rem.id, rem);
  }

  let filesRestored = 0;
  for (const item of payload.blobIndex || []) {
    const entry = zip.getEntry(item.zipPath);
    if (entry && !entry.isDirectory) {
      db.uploadedBlobs.set(item.key, {
        buffer: entry.getData(),
        mimetype: item.mimetype || guessMime(item.originalname),
        originalname: item.originalname || path.basename(item.zipPath),
      });
      filesRestored += 1;
    }
  }

  if (payload.seq && typeof payload.seq === "object") {
    db.seq = { ...db.seq, ...payload.seq };
  }
  recomputeSequences();
  ensureAdminAccountExists();

  return {
    format: "json",
    users: db.users.size,
    quotations: db.quotations.size,
    projects: db.projects.size,
    bills: db.bills.size,
    payments: db.payments.size,
    files: filesRestored,
    accounts: db.accounts.size,
  };
}

type TableRow = Record<string, unknown>;
type TableReader = (tableName: string) => TableRow[];

function readSqliteTable(sqldb: SqlJsDatabase, tableName: string): TableRow[] {
  const check = sqldb.exec(
    `SELECT name FROM sqlite_master WHERE type='table' AND name='${tableName.replace(/'/g, "''")}'`
  );
  if (!check.length || !check[0].values.length) return [];
  const res = sqldb.exec(`SELECT * FROM "${tableName}"`);
  if (!res.length) return [];
  const { columns, values } = res[0];
  return values.map((row) => {
    const obj: TableRow = {};
    columns.forEach((col, i) => {
      obj[col] = row[i];
    });
    return obj;
  });
}

function str(v: unknown, fallback = ""): string {
  if (v === null || v === undefined) return fallback;
  return String(v);
}

function nullableStr(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  return String(v);
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function findZipEntryForStoredPath(
  entriesByNormPath: Map<string, AdmZip.IZipEntry>,
  allEntries: AdmZip.IZipEntry[],
  storedPath: string | null,
  hintDirs: string[] = []
): AdmZip.IZipEntry | null {
  if (!storedPath) return null;
  const norm = normalizeEntryName(storedPath).replace(/^\.\//, "");
  if (entriesByNormPath.has(norm)) return entriesByNormPath.get(norm)!;

  for (const marker of ["client_data/", "assets/", "files/", "uploads/"]) {
    const idx = norm.indexOf(marker);
    if (idx >= 0) {
      const sub = norm.slice(idx);
      if (entriesByNormPath.has(sub)) return entriesByNormPath.get(sub)!;
      for (const e of allEntries) {
        const en = normalizeEntryName(e.entryName);
        if (!e.isDirectory && (en === sub || en.endsWith("/" + sub))) return e;
      }
    }
  }

  const base = path.posix.basename(norm);
  if (!base) return null;
  let fallbackMatch: AdmZip.IZipEntry | null = null;
  for (const e of allEntries) {
    if (e.isDirectory) continue;
    const en = normalizeEntryName(e.entryName);
    if (en.endsWith("/" + base) || en === base) {
      if (!hintDirs.length || hintDirs.some((h) => h && en.includes(h))) return e;
      if (!fallbackMatch) fallbackMatch = e;
    }
  }
  return fallbackMatch;
}

function restoreFromTableReader(
  zip: AdmZip,
  readTable: TableReader,
  format: "json" | "sqlite"
): RestoreSummary {
  clearDatabase();

  const allEntries = zip.getEntries().filter((e) => !e.isDirectory && !e.entryName.startsWith("__MACOSX/"));
  const entriesByNormPath = new Map<string, AdmZip.IZipEntry>();
  for (const e of allEntries) {
    entriesByNormPath.set(normalizeEntryName(e.entryName), e);
  }

  // 1. system_config
  const restoredCfgKeys = new Set<string>();
  for (const row of readTable("system_config")) {
    const k = str(row.key);
    if (k) {
      db.systemConfig.set(k, str(row.value));
      restoredCfgKeys.add(k);
    }
  }
  db.systemConfig.set("quotation_pdf_template", restoredCfgKeys.has("quotation_pdf_template") ? resolvePdfTemplate(db.systemConfig.get("quotation_pdf_template")) : "classic");
  db.systemConfig.set("bill_pdf_template", restoredCfgKeys.has("bill_pdf_template") ? resolvePdfTemplate(db.systemConfig.get("bill_pdf_template")) : "classic");
  db.systemConfig.set("email_template", restoredCfgKeys.has("email_template") ? resolveEmailTemplate(db.systemConfig.get("email_template")) : "classic");

  // 2. accounts
  for (const row of readTable("accounts")) {
    const id = str(row.account_id);
    if (!id) continue;
    const rawRole = str(row.role, "viewer");
    const role: AccountRole =
      rawRole === "admin" || rawRole === "editor" || rawRole === "viewer" ? rawRole : "viewer";
    db.accounts.set(id, {
      account_id: id,
      full_name: str(row.full_name, "User"),
      username: str(row.username),
      email: str(row.email),
      password_hash: str(row.password_hash),
      role,
      status: str(row.status) === "disabled" ? "disabled" : "active",
      created_by: nullableStr(row.created_by),
      last_login_at: nullableStr(row.last_login_at),
      created_at: str(row.created_at, nowIso()),
      updated_at: str(row.updated_at, nowIso()),
    });
  }

  // 3. activity_log
  db.activityLog = readTable("activity_log")
    .map((row) => ({
      id: num(row.id),
      account_id: nullableStr(row.account_id),
      username: nullableStr(row.username),
      role: nullableStr(row.role),
      action: str(row.action),
      entity_type: nullableStr(row.entity_type),
      entity_id: nullableStr(row.entity_id),
      description: str(row.description),
      ip_address: nullableStr(row.ip_address),
      created_at: str(row.created_at, nowIso()),
    }))
    .sort((a, b) => b.id - a.id);

  // 4. default_specs & default_pricing
  db.defaultSpecs = readTable("default_specs")
    .sort((a, b) => num(a.sort_order) - num(b.sort_order) || num(a.id) - num(b.id))
    .map((row) => ({ label: str(row.label), value: str(row.value) }))
    .filter((r) => r.label);

  db.defaultPricing = readTable("default_pricing")
    .sort((a, b) => num(a.sort_order) - num(b.sort_order) || num(a.id) - num(b.id))
    .map((row) => ({ description: str(row.description), amount: str(row.amount, "0") }))
    .filter((r) => r.description);

  let filesRestored = 0;

  // 5. users (clients)
  for (const row of readTable("users")) {
    const uid = str(row.user_id);
    if (!uid) continue;
    const rawPhoto = nullableStr(row.site_photo_path);
    let photoKey: string | null = null;
    const photoEntry = findZipEntryForStoredPath(entriesByNormPath, allEntries, rawPhoto, [uid, "client_data"]);
    if (photoEntry) {
      photoKey = `user_photo:${uid}`;
      const orig = path.posix.basename(normalizeEntryName(photoEntry.entryName));
      db.uploadedBlobs.set(photoKey, {
        buffer: photoEntry.getData(),
        mimetype: guessMime(orig),
        originalname: orig,
      });
      filesRestored += 1;
    }
    db.users.set(uid, {
      user_id: uid,
      first_name: str(row.first_name),
      last_name: str(row.last_name),
      email: str(row.email),
      mobile: str(row.mobile),
      alt_mobile: str(row.alt_mobile),
      address: str(row.address),
      project_type: str(row.project_type),
      site_location: str(row.site_location),
      site_area: str(row.site_area),
      site_photo_path: photoKey,
      site_direction: str(row.site_direction),
      notes: str(row.notes),
      created_at: str(row.created_at, nowIso()),
      updated_at: str(row.updated_at, nowIso()),
    });
  }

  // 6. quotations, specs, items
  for (const row of readTable("quotations")) {
    const qid = str(row.quote_id);
    if (!qid) continue;
    const rawDisc = str(row.discount_type, "none");
    const discountType: Quotation["discount_type"] =
      rawDisc === "percent" || rawDisc === "amount" ? rawDisc : "none";
    const rawStatus = str(row.status, "draft");
    const status: Quotation["status"] =
      rawStatus === "sent" || rawStatus === "accepted" || rawStatus === "rejected" || rawStatus === "expired"
        ? rawStatus
        : "draft";
    const rawApproval = str(row.approval_status, "none");
    const approvalStatus: Quotation["approval_status"] =
      rawApproval === "pending" || rawApproval === "rejected" ? rawApproval : "none";

    db.quotations.set(qid, {
      quote_id: qid,
      user_id: nullableStr(row.user_id),
      client_name: str(row.client_name),
      client_address: str(row.client_address),
      client_phone: str(row.client_phone),
      client_email: str(row.client_email),
      client_site: str(row.client_site),
      quote_date: str(row.quote_date),
      valid_until: str(row.valid_until),
      version: str(row.version, "1"),
      subtotal: num(row.subtotal),
      discount_type: discountType,
      discount_value: num(row.discount_value),
      discount_amount: num(row.discount_amount),
      gst_inclusive: num(row.gst_inclusive),
      gst_rate: num(row.gst_rate),
      gst_amount: num(row.gst_amount),
      total_amount: num(row.total_amount),
      status,
      pdf_path: `quote_pdf:${qid}`,
      converted_to_project: num(row.converted_to_project),
      approval_status: approvalStatus,
      sent_requested_by: nullableStr(row.sent_requested_by),
      sent_reviewed_by: nullableStr(row.sent_reviewed_by),
      sent_reviewed_at: nullableStr(row.sent_reviewed_at),
      sent_review_note: nullableStr(row.sent_review_note),
      created_at: str(row.created_at, nowIso()),
      updated_at: str(row.updated_at, nowIso()),
    });
  }

  db.quotationSpecs = readTable("quotation_specs").map((row) => ({
    id: num(row.id),
    quote_id: str(row.quote_id),
    label: str(row.label),
    value: str(row.value),
    sort_order: num(row.sort_order),
  }));

  db.quotationItems = readTable("quotation_items").map((row) => ({
    id: num(row.id),
    quote_id: str(row.quote_id),
    description: str(row.description),
    amount: num(row.amount),
    sort_order: num(row.sort_order),
  }));

  // 7. projects, milestones, files
  for (const row of readTable("projects")) {
    const pid = str(row.project_id);
    if (!pid) continue;
    db.projects.set(pid, {
      project_id: pid,
      quote_id: nullableStr(row.quote_id),
      user_id: str(row.user_id),
      title: str(row.title),
      project_type: nullableStr(row.project_type),
      status: str(row.status, "planning"),
      progress_percent: num(row.progress_percent),
      budget: num(row.budget),
      start_date: nullableStr(row.start_date),
      expected_end_date: nullableStr(row.expected_end_date),
      actual_end_date: nullableStr(row.actual_end_date),
      site_location: nullableStr(row.site_location),
      notes: str(row.notes),
      created_at: str(row.created_at, nowIso()),
      updated_at: str(row.updated_at, nowIso()),
    });
  }

  db.projectMilestones = readTable("project_milestones").map((row) => ({
    id: num(row.id),
    project_id: str(row.project_id),
    title: str(row.title),
    status: str(row.status) === "done" ? "done" : "pending",
    due_date: nullableStr(row.due_date),
    completed_date: nullableStr(row.completed_date),
    sort_order: num(row.sort_order),
  }));

  for (const row of readTable("project_files")) {
    const fid = num(row.id);
    const pid = str(row.project_id);
    const rawPath = nullableStr(row.file_path);
    const blobKey = `project_file:${fid}`;
    const fileEntry = findZipEntryForStoredPath(entriesByNormPath, allEntries, rawPath, [pid, "Drawings"]);
    if (fileEntry) {
      const orig = str(row.original_filename) || path.posix.basename(normalizeEntryName(fileEntry.entryName));
      db.uploadedBlobs.set(blobKey, {
        buffer: fileEntry.getData(),
        mimetype: guessMime(orig),
        originalname: orig,
      });
      filesRestored += 1;
    }
    db.projectFiles.push({
      id: fid,
      project_id: pid,
      category: str(row.category, "General"),
      original_filename: str(row.original_filename, rawPath ? path.posix.basename(rawPath) : `file_${fid}`),
      file_path: blobKey,
      file_size: num(row.file_size, fileEntry ? fileEntry.getData().length : 0),
      uploaded_at: str(row.uploaded_at, nowIso()),
    });
  }

  // 8. bills, bill_items, payments, payment_reminders
  for (const row of readTable("bills")) {
    const bid = str(row.bill_id);
    if (!bid) continue;
    const rawStatus = str(row.status, "unpaid");
    const status: Bill["status"] =
      rawStatus === "partial" || rawStatus === "paid" || rawStatus === "overdue" || rawStatus === "cancelled"
        ? rawStatus
        : "unpaid";
    db.bills.set(bid, {
      bill_id: bid,
      project_id: nullableStr(row.project_id),
      quote_id: nullableStr(row.quote_id),
      user_id: str(row.user_id),
      bill_date: str(row.bill_date),
      due_date: nullableStr(row.due_date),
      description: str(row.description),
      subtotal: num(row.subtotal),
      gst_rate: num(row.gst_rate),
      gst_amount: num(row.gst_amount),
      total_amount: num(row.total_amount),
      amount_paid: num(row.amount_paid),
      status,
      is_final: num(row.is_final),
      show_quote_breakdown: num(row.show_quote_breakdown),
      pdf_path: `bill_pdf:${bid}`,
      created_at: str(row.created_at, nowIso()),
      updated_at: str(row.updated_at, nowIso()),
    });
  }

  db.billItems = readTable("bill_items").map((row) => ({
    id: num(row.id),
    bill_id: str(row.bill_id),
    description: str(row.description),
    amount: num(row.amount),
    sort_order: num(row.sort_order),
  }));

  for (const row of readTable("payments")) {
    const pid = num(row.payment_id);
    const rawShot = nullableStr(row.screenshot_path);
    let shotKey: string | null = null;
    const shotEntry = findZipEntryForStoredPath(entriesByNormPath, allEntries, rawShot, ["Bills", "client_data"]);
    if (shotEntry) {
      shotKey = `payment_screenshot:${pid}`;
      const orig = path.posix.basename(normalizeEntryName(shotEntry.entryName));
      db.uploadedBlobs.set(shotKey, {
        buffer: shotEntry.getData(),
        mimetype: guessMime(orig),
        originalname: orig,
      });
      filesRestored += 1;
    }
    db.payments.set(pid, {
      payment_id: pid,
      bill_id: str(row.bill_id),
      amount: num(row.amount),
      payment_date: str(row.payment_date),
      method: str(row.method, "UPI"),
      reference_note: str(row.reference_note),
      screenshot_path: shotKey,
      receipt_path: `receipt_pdf:${pid}`,
      created_at: str(row.created_at, nowIso()),
    });
  }

  for (const row of readTable("payment_reminders")) {
    const rid = num(row.id);
    const rawStatus = str(row.status, "pending");
    const status: PaymentReminder["status"] =
      rawStatus === "received" || rawStatus === "cancelled" ? rawStatus : "pending";
    db.paymentReminders.set(rid, {
      id: rid,
      bill_id: str(row.bill_id),
      amount: num(row.amount),
      due_date: str(row.due_date),
      note: str(row.note),
      status,
      created_at: str(row.created_at, nowIso()),
      updated_at: str(row.updated_at, nowIso()),
    });
  }

  // 9. Branding assets inside assets/
  const brandingTargets: Array<[string, string, string]> = [
    ["logo", "asset:logo", "logo_ext"],
    ["signature", "asset:signature", "signature_ext"],
    ["upi_qr", "asset:upi_qr", "upi_qr_ext"],
    ["email_logo", "asset:email_logo", "email_logo_ext"],
  ];
  for (const e of allEntries) {
    const norm = normalizeEntryName(e.entryName);
    if (!norm.includes("assets/") && !norm.startsWith("assets/")) continue;
    if (norm.includes("/fonts/")) continue;
    const base = path.posix.basename(norm);
    const dot = base.lastIndexOf(".");
    if (dot <= 0) continue;
    const stem = base.slice(0, dot).toLowerCase();
    const ext = base.slice(dot + 1).toLowerCase();
    const target = brandingTargets.find(([s]) => s === stem);
    if (target) {
      const [, blobKey, cfgKey] = target;
      const blob: UploadedBlob = {
        buffer: e.getData(),
        mimetype: guessMime(base),
        originalname: base,
      };
      db.uploadedBlobs.set(blobKey, blob);
      db.systemConfig.set(cfgKey, ext);
      filesRestored += 1;
    }
  }

  recomputeSequences();
  ensureAdminAccountExists();

  return {
    format,
    users: db.users.size,
    quotations: db.quotations.size,
    projects: db.projects.size,
    bills: db.bills.size,
    payments: db.payments.size,
    files: filesRestored,
    accounts: db.accounts.size,
  };
}

async function restoreFromSqliteBytes(zip: AdmZip, bytes: Buffer): Promise<RestoreSummary> {
  const SQL = await initSqlJs({
    locateFile: (file) => path.resolve(process.cwd(), "node_modules/sql.js/dist", file),
  });
  const sqldb = new SQL.Database(new Uint8Array(bytes));
  try {
    return restoreFromTableReader(zip, (t) => readSqliteTable(sqldb, t), "sqlite");
  } finally {
    sqldb.close();
  }
}

async function restoreFromSqlDump(zip: AdmZip, sqlText: string): Promise<RestoreSummary> {
  const SQL = await initSqlJs({
    locateFile: (file) => path.resolve(process.cwd(), "node_modules/sql.js/dist", file),
  });
  const sqldb = new SQL.Database();
  try {
    try {
      sqldb.exec(sqlText);
    } catch {
      const cleaned = sqlText
        .split(/\r?\n/)
        .filter((line) => !/^\s*PRAGMA\s+/i.test(line))
        .join("\n");
      sqldb.exec(cleaned);
    }
    return restoreFromTableReader(zip, (t) => readSqliteTable(sqldb, t), "sqlite");
  } finally {
    sqldb.close();
  }
}

function isSqliteHeader(buf: Buffer): boolean {
  return buf.length >= 16 && buf.subarray(0, 16).toString("ascii") === "SQLite format 3\0";
}

const KNOWN_TABLE_KEYS = [
  "system_config",
  "accounts",
  "activity_log",
  "default_specs",
  "default_pricing",
  "users",
  "quotations",
  "quotation_specs",
  "quotation_items",
  "projects",
  "project_milestones",
  "project_files",
  "bills",
  "bill_items",
  "payments",
  "payment_reminders",
];

function extractSnakeCaseTables(obj: unknown): Record<string, TableRow[]> | null {
  if (!obj || typeof obj !== "object") return null;
  const rec = obj as Record<string, unknown>;
  const candidates = [rec, rec.tables, rec.data, rec.database, rec.db];
  for (const cand of candidates) {
    if (!cand || typeof cand !== "object" || Array.isArray(cand)) continue;
    const c = cand as Record<string, unknown>;
    const hits = KNOWN_TABLE_KEYS.filter((k) => k in c);
    if (hits.length >= 2) {
      const out: Record<string, TableRow[]> = {};
      for (const k of KNOWN_TABLE_KEYS) {
        const val = c[k];
        if (Array.isArray(val)) {
          out[k] = val as TableRow[];
        } else if (k === "system_config" && val && typeof val === "object") {
          out[k] = Object.entries(val as Record<string, unknown>).map(([key, value]) => ({
            key,
            value: String(value ?? ""),
          }));
        }
      }
      return out;
    }
  }
  return null;
}

function decodeTextBuffer(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString("utf16le");
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString("utf16le");
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString("utf8");
  }
  return buf.toString("utf8");
}

function detectCsvDelimiter(firstLine: string): string {
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  let inQ = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') inQ = !inQ;
    else if (!inQ) {
      if (ch === ",") commas++;
      else if (ch === ";") semis++;
      else if (ch === "\t") tabs++;
    }
  }
  if (tabs > commas && tabs > semis) return "\t";
  if (semis > commas && semis > tabs) return ";";
  return ",";
}

interface ParsedCsv {
  headers: string[];
  rows: Array<Record<string, string>>;
}

function parseCsv(text: string): ParsedCsv {
  const clean = text.replace(/^\uFEFF/, "");
  const firstNewline = clean.search(/\r|\n/);
  const headerLine = firstNewline >= 0 ? clean.slice(0, firstNewline) : clean;
  const delim = detectCsvDelimiter(headerLine);

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === "\\" && clean[i + 1] === '"') {
        const after = clean[i + 2];
        if (after !== delim && after !== "\r" && after !== "\n" && after !== undefined) {
          field += '"';
          i += 1;
          continue;
        }
      }
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (clean[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  if (rows.length === 0) return { headers: [], rows: [] };
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const out: Array<Record<string, string>> = [];
  for (let r = 1; r < rows.length; r++) {
    const vals = rows[r];
    if (vals.length === 1 && vals[0].trim() === "") continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) obj[headers[c]] = (vals[c] ?? "").trim();
    }
    out.push(obj);
  }
  return { headers: headers.filter(Boolean), rows: out };
}

function pick(row: Record<string, string>, ...keys: string[]): string {
  for (const k of keys) {
    const v = row[k];
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      return String(v).trim();
    }
  }
  return "";
}

function ensureUniqueMapKey<T>(map: Map<string, T>, base: string): string {
  if (!map.has(base)) return base;
  let n = 2;
  while (map.has(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
}

function splitFullName(full: string): [string, string] {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return ["Client", ""];
  if (parts.length === 1) return [parts[0], ""];
  return [parts[0], parts.slice(1).join(" ")];
}

function normalizeQuoteStatus(raw: string): Quotation["status"] {
  const s = raw.trim().toLowerCase();
  if (s === "accepted" || s === "approved" || s === "won") return "accepted";
  if (s === "sent" || s === "submitted") return "sent";
  if (s === "rejected" || s === "declined" || s === "lost") return "rejected";
  if (s === "expired") return "expired";
  return "draft";
}

function normalizeProjectStatus(raw: string): string {
  const s = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (["planning", "design", "approval", "execution", "on_hold", "completed", "cancelled"].includes(s)) {
    return s;
  }
  if (s === "active" || s === "in_progress" || s === "ongoing") return "execution";
  if (s === "done" || s === "finished") return "completed";
  if (s === "hold" || s === "paused") return "on_hold";
  if (s === "pending") return "planning";
  return "planning";
}

function normalizeBillStatus(raw: string, total: number, paid: number): Bill["status"] {
  const s = raw.trim().toLowerCase();
  if (s === "cancelled" || s === "void") return "cancelled";
  if (s === "paid" || (total > 0 && paid >= total - 0.01)) return "paid";
  if (s === "partial" || s === "partially_paid" || (paid > 0 && paid < total - 0.01)) return "partial";
  if (s === "overdue") return "overdue";
  return "unpaid";
}

function restoreFromCsvEntries(zip: AdmZip, entries: AdmZip.IZipEntry[]): RestoreSummary {
  clearDatabase();

  const entriesByNormPath = new Map<string, AdmZip.IZipEntry>();
  const csvByStem = new Map<string, { file: string; parsed: ParsedCsv }>();
  for (const e of entries) {
    const norm = normalizeEntryName(e.entryName);
    entriesByNormPath.set(norm, e);
    if (norm.toLowerCase().endsWith(".csv")) {
      const stem = path.posix.basename(norm, ".csv").toLowerCase();
      const parsed = parseCsv(decodeTextBuffer(e.getData()));
      const existing = csvByStem.get(stem);
      if (!existing || norm.startsWith("data/")) {
        csvByStem.set(stem, { file: norm, parsed });
      }
    }
  }

  const importedCounts = new Map<string, number>();
  const getCsv = (...stems: string[]): { stem: string; rows: Array<Record<string, string>> } => {
    for (const s of stems) {
      const item = csvByStem.get(s);
      if (item) return { stem: s, rows: item.parsed.rows };
    }
    return { stem: stems[0], rows: [] };
  };
  const markImported = (stem: string, count: number) => {
    importedCounts.set(stem, (importedCounts.get(stem) || 0) + count);
  };

  // Optional settings / accounts CSVs
  const sysRes = getCsv("system_config", "settings", "config");
  const csvCfgKeys = new Set<string>();
  let sysImported = 0;
  for (const row of sysRes.rows) {
    const k = pick(row, "key", "name", "setting");
    if (k) {
      db.systemConfig.set(k, pick(row, "value", "val"));
      csvCfgKeys.add(k);
      sysImported++;
    }
  }
  db.systemConfig.set("quotation_pdf_template", csvCfgKeys.has("quotation_pdf_template") ? resolvePdfTemplate(db.systemConfig.get("quotation_pdf_template")) : "classic");
  db.systemConfig.set("bill_pdf_template", csvCfgKeys.has("bill_pdf_template") ? resolvePdfTemplate(db.systemConfig.get("bill_pdf_template")) : "classic");
  db.systemConfig.set("email_template", csvCfgKeys.has("email_template") ? resolveEmailTemplate(db.systemConfig.get("email_template")) : "classic");
  markImported(sysRes.stem, sysImported);

  const accRes = getCsv("accounts", "staff", "team");
  let accImported = 0;
  for (const row of accRes.rows) {
    const id = pick(row, "account_id", "id");
    const username = pick(row, "username", "email");
    if (!id || !username) continue;
    const rawRole = pick(row, "role").toLowerCase();
    const role: AccountRole = rawRole === "admin" || rawRole === "editor" || rawRole === "viewer" ? rawRole : "viewer";
    db.accounts.set(id, {
      account_id: id,
      full_name: pick(row, "full_name", "name") || username,
      username,
      email: pick(row, "email"),
      password_hash: pick(row, "password_hash") || bcrypt.hashSync(DEFAULT_ADMIN_PASSWORD, 10),
      role,
      status: pick(row, "status").toLowerCase() === "disabled" ? "disabled" : "active",
      created_by: nullableStr(pick(row, "created_by")),
      last_login_at: nullableStr(pick(row, "last_login_at")),
      created_at: pick(row, "created_at") || nowIso(),
      updated_at: pick(row, "updated_at") || nowIso(),
    });
    accImported++;
  }
  markImported(accRes.stem, accImported);

  let filesRestored = 0;
  let sitesCount = 0;
  const clientIdMap = new Map<string, string>();
  const siteToClientMap = new Map<string, string>();

  // 1. clients.csv -> db.users
  let clientSeq = 1;
  const clientsRes = getCsv("clients", "users");
  for (const row of clientsRes.rows) {
    const rawId = pick(row, "user_id", "client_id", "uid", "client_uid", "code", "id");
    const candidate = rawId || `CL${String(clientSeq++).padStart(4, "0")}`;
    const uid = ensureUniqueMapKey(db.users, candidate);
    if (rawId && !clientIdMap.has(rawId)) clientIdMap.set(rawId, uid);
    clientIdMap.set(uid, uid);

    let firstName = pick(row, "first_name");
    let lastName = pick(row, "last_name");
    if (!firstName) {
      const [fn, ln] = splitFullName(pick(row, "name", "client_name", "full_name", "company_name"));
      firstName = fn;
      lastName = lastName || ln;
    }

    const rawPhoto = nullableStr(pick(row, "site_photo_path", "photo_path", "photo"));
    let photoKey: string | null = null;
    const photoEntry = findZipEntryForStoredPath(entriesByNormPath, entries, rawPhoto, [uid, "client"]);
    if (photoEntry) {
      photoKey = `user_photo:${uid}`;
      const orig = path.posix.basename(normalizeEntryName(photoEntry.entryName));
      db.uploadedBlobs.set(photoKey, {
        buffer: photoEntry.getData(),
        mimetype: guessMime(orig),
        originalname: orig,
      });
      filesRestored += 1;
    }

    db.users.set(uid, {
      user_id: uid,
      first_name: firstName,
      last_name: lastName,
      email: pick(row, "email", "client_email"),
      mobile: pick(row, "mobile", "phone", "contact", "phone_number", "mobile_number"),
      alt_mobile: pick(row, "alt_mobile", "alternate_phone", "alt_phone"),
      address: pick(row, "address", "billing_address", "client_address", "location"),
      project_type: pick(row, "project_type", "type", "category"),
      site_location: pick(row, "site_location", "site_address", "city"),
      site_area: pick(row, "site_area", "area", "plot_area"),
      site_photo_path: photoKey,
      site_direction: pick(row, "site_direction", "direction", "facing"),
      notes: pick(row, "notes", "remarks", "company_name"),
      created_at: pick(row, "created_at", "created_on") || nowIso(),
      updated_at: pick(row, "updated_at") || pick(row, "created_at") || nowIso(),
    });
  }
  markImported(clientsRes.stem, db.users.size);

  // 2. client_sites.csv -> enrich db.users + map site_id -> client_id
  const sitesRes = getCsv("client_sites", "sites");
  for (const row of sitesRes.rows) {
    const siteId = pick(row, "site_id", "id", "uid");
    const rawCid = pick(row, "client_id", "user_id", "client_uid");
    const uid = clientIdMap.get(rawCid) || rawCid;
    if (siteId && uid) siteToClientMap.set(siteId, uid);
    sitesCount++;
    const user = db.users.get(uid);
    if (user) {
      const loc = pick(row, "site_location", "location", "address", "site_name", "name");
      const area = pick(row, "site_area", "area", "plot_area", "built_up_area");
      const dir = pick(row, "site_direction", "direction", "facing");
      const ptype = pick(row, "project_type", "site_type", "type");
      if (loc && !user.site_location) user.site_location = loc;
      if (area && !user.site_area) user.site_area = area;
      if (dir && !user.site_direction) user.site_direction = dir;
      if (ptype && !user.project_type) user.project_type = ptype;
    }
  }
  markImported(sitesRes.stem, sitesCount);

  // 3. proposals.csv / quotations.csv -> db.quotations
  const quoteIdMap = new Map<string, string>();
  let quoteSeq = 1;
  const quotesRes = getCsv("proposals", "quotations");
  for (const row of quotesRes.rows) {
    const rawQid = pick(row, "quote_id", "proposal_id", "proposal_uid", "proposal_no", "quote_no", "uid", "code", "id");
    const candidate = rawQid || `QT${String(quoteSeq++).padStart(4, "0")}`;
    const qid = ensureUniqueMapKey(db.quotations, candidate);
    if (rawQid && !quoteIdMap.has(rawQid)) quoteIdMap.set(rawQid, qid);
    quoteIdMap.set(qid, qid);

    const rawCid = pick(row, "user_id", "client_id", "client_uid");
    const siteId = pick(row, "site_id", "client_site_id");
    const uid = clientIdMap.get(rawCid) || siteToClientMap.get(siteId) || (db.users.has(rawCid) ? rawCid : null);
    const client = uid ? db.users.get(uid) : undefined;

    const total = num(pick(row, "total_amount", "total", "amount", "grand_total", "proposed_amount"));
    const subtotal = num(pick(row, "subtotal", "sub_total", "base_amount"), total);
    const gstRate = num(pick(row, "gst_rate", "tax_rate"));
    const gstAmount = num(pick(row, "gst_amount", "tax_amount"));
    const discAmount = num(pick(row, "discount_amount", "discount"));
    const discValue = num(pick(row, "discount_value"), discAmount);
    const rawDiscType = pick(row, "discount_type").toLowerCase();
    const discountType: Quotation["discount_type"] =
      rawDiscType === "percent" || rawDiscType === "amount"
        ? rawDiscType
        : discAmount > 0
        ? "amount"
        : "none";

    const clientName =
      pick(row, "client_name") ||
      (client ? `${client.first_name} ${client.last_name}`.trim() : "") ||
      "Client";

    db.quotations.set(qid, {
      quote_id: qid,
      user_id: uid,
      client_name: clientName,
      client_address: pick(row, "client_address", "address") || client?.address || "",
      client_phone: pick(row, "client_phone", "phone", "mobile") || client?.mobile || "",
      client_email: pick(row, "client_email", "email") || client?.email || "",
      client_site: pick(row, "client_site", "site_location", "location") || client?.site_location || "",
      quote_date: (pick(row, "quote_date", "proposal_date", "date", "created_at") || nowIso()).slice(0, 10),
      valid_until: pick(row, "valid_until", "expiry_date", "valid_till").slice(0, 10),
      version: pick(row, "version") || "1",
      subtotal,
      discount_type: discountType,
      discount_value: discValue,
      discount_amount: discAmount,
      gst_inclusive: num(pick(row, "gst_inclusive")),
      gst_rate: gstRate,
      gst_amount: gstAmount,
      total_amount: total || subtotal,
      status: normalizeQuoteStatus(pick(row, "status")),
      pdf_path: `quote_pdf:${qid}`,
      converted_to_project: num(pick(row, "converted_to_project")),
      approval_status: "none",
      sent_requested_by: null,
      sent_reviewed_by: null,
      sent_reviewed_at: null,
      sent_review_note: null,
      created_at: pick(row, "created_at") || nowIso(),
      updated_at: pick(row, "updated_at") || pick(row, "created_at") || nowIso(),
    });

    const itemDesc = pick(row, "title", "subject", "scope", "description", "notes") || "Proposal Scope";
    if (subtotal > 0 || total > 0) {
      db.quotationItems.push({
        id: db.seq.qItem++,
        quote_id: qid,
        description: itemDesc,
        amount: subtotal || total,
        sort_order: 1,
      });
    }
  }
  markImported(quotesRes.stem, db.quotations.size);

  // Optional quotation_items / proposal_items CSV
  const extraQItemsRes = getCsv("quotation_items", "proposal_items");
  if (extraQItemsRes.rows.length > 0) {
    db.quotationItems = [];
    let order = 1;
    for (const row of extraQItemsRes.rows) {
      const rawQid = pick(row, "quote_id", "proposal_id");
      const qid = quoteIdMap.get(rawQid) || rawQid;
      const desc = pick(row, "description", "title", "item", "name");
      if (!qid || !desc) continue;
      db.quotationItems.push({
        id: db.seq.qItem++,
        quote_id: qid,
        description: desc,
        amount: num(pick(row, "amount", "total", "price")),
        sort_order: num(pick(row, "sort_order"), order++),
      });
    }
    markImported(extraQItemsRes.stem, db.quotationItems.length);
  }

  // 4. projects.csv -> db.projects
  const projectIdMap = new Map<string, string>();
  const firstProjectByClient = new Map<string, string>();
  let projSeq = 1;
  const projectsRes = getCsv("projects");
  for (const row of projectsRes.rows) {
    const rawPid = pick(row, "project_id", "project_uid", "project_no", "uid", "code", "id");
    const candidate = rawPid || `PRJ${String(projSeq++).padStart(4, "0")}`;
    const pid = ensureUniqueMapKey(db.projects, candidate);
    if (rawPid && !projectIdMap.has(rawPid)) projectIdMap.set(rawPid, pid);
    projectIdMap.set(pid, pid);

    const rawCid = pick(row, "user_id", "client_id", "client_uid");
    const siteId = pick(row, "site_id", "client_site_id");
    const uid = clientIdMap.get(rawCid) || siteToClientMap.get(siteId) || rawCid;
    const rawQid = pick(row, "quote_id", "proposal_id");
    const qid = rawQid ? quoteIdMap.get(rawQid) || rawQid : null;
    if (qid && db.quotations.has(qid)) {
      db.quotations.get(qid)!.converted_to_project = 1;
    }

    const client = db.users.get(uid);
    if (uid && !firstProjectByClient.has(uid)) firstProjectByClient.set(uid, pid);

    db.projects.set(pid, {
      project_id: pid,
      quote_id: qid,
      user_id: uid,
      title: pick(row, "title", "name", "project_name") || `Project ${pid}`,
      project_type: nullableStr(pick(row, "project_type", "type", "category")) || client?.project_type || null,
      status: normalizeProjectStatus(pick(row, "status")),
      progress_percent: num(pick(row, "progress_percent", "progress", "completion")),
      budget:
        num(pick(row, "budget", "estimated_cost", "total_budget", "amount")) ||
        (qid ? db.quotations.get(qid)?.total_amount || 0 : 0),
      start_date: nullableStr(pick(row, "start_date").slice(0, 10)),
      expected_end_date: nullableStr(pick(row, "expected_end_date", "end_date", "target_date").slice(0, 10)),
      actual_end_date: nullableStr(pick(row, "actual_end_date", "completed_at").slice(0, 10)),
      site_location: nullableStr(pick(row, "site_location", "location")) || client?.site_location || null,
      notes: pick(row, "notes", "description", "remarks"),
      created_at: pick(row, "created_at") || nowIso(),
      updated_at: pick(row, "updated_at") || pick(row, "created_at") || nowIso(),
    });
  }
  markImported(projectsRes.stem, db.projects.size);

  // 5. project_stages.csv / project_milestones.csv -> db.projectMilestones
  let stageOrder = 1;
  let stagesImported = 0;
  const stagesRes = getCsv("project_stages", "project_milestones", "stages", "milestones");
  for (const row of stagesRes.rows) {
    const rawPid = pick(row, "project_id", "project_uid");
    const pid = projectIdMap.get(rawPid) || rawPid;
    const title = pick(row, "title", "stage_name", "name", "stage");
    if (!pid || !title) continue;
    const rawStatus = pick(row, "status", "is_completed", "completed").toLowerCase();
    const isDone = ["done", "completed", "finished", "1", "true", "yes"].includes(rawStatus);
    db.projectMilestones.push({
      id: num(pick(row, "id", "stage_id")) || db.seq.milestone++,
      project_id: pid,
      title,
      status: isDone ? "done" : "pending",
      due_date: nullableStr(pick(row, "due_date", "target_date").slice(0, 10)),
      completed_date: nullableStr(pick(row, "completed_date", "completed_at").slice(0, 10)),
      sort_order: num(pick(row, "sort_order", "order", "sequence"), stageOrder++),
    });
    stagesImported++;
  }
  markImported(stagesRes.stem, stagesImported);

  for (const proj of db.projects.values()) {
    if (!proj.progress_percent) {
      const ms = db.projectMilestones.filter((m) => m.project_id === proj.project_id);
      if (ms.length > 0) {
        const doneCount = ms.filter((m) => m.status === "done").length;
        proj.progress_percent = Math.round((doneCount / ms.length) * 100);
      }
    }
  }

  // 6. client_site_files.csv / project_files.csv -> db.projectFiles + user site photos
  let siteFilesImported = 0;
  const siteFilesRes = getCsv("client_site_files", "project_files", "site_files", "files");
  for (const row of siteFilesRes.rows) {
    const rawPath = pick(
      row,
      "file_path",
      "path",
      "stored_path",
      "storage_path",
      "filepath",
      "relative_path",
      "doc_path",
      "document_path",
      "filename",
      "file_name",
      "name",
      "url",
      "file_url"
    );
    const origName =
      pick(row, "original_filename", "filename", "file_name", "title", "name") ||
      (rawPath ? path.posix.basename(rawPath) : "");
    const rawPid = pick(row, "project_id", "project_uid");
    const siteId = pick(row, "site_id", "client_site_id");
    const rawCid = pick(row, "client_id", "user_id", "client_uid");
    const uid = clientIdMap.get(rawCid) || siteToClientMap.get(siteId) || "";
    const pid = (rawPid && (projectIdMap.get(rawPid) || rawPid)) || (uid ? firstProjectByClient.get(uid) || "" : "");

    const matchedEntry = findZipEntryForStoredPath(entriesByNormPath, entries, rawPath || origName, [
      pid,
      uid,
      siteId,
    ]);

    if (matchedEntry && uid && db.users.has(uid) && !db.users.get(uid)!.site_photo_path) {
      const ext = (origName.split(".").pop() || "").toLowerCase();
      if (["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext)) {
        const photoKey = `user_photo:${uid}`;
        db.uploadedBlobs.set(photoKey, {
          buffer: matchedEntry.getData(),
          mimetype: guessMime(origName),
          originalname: origName,
        });
        db.users.get(uid)!.site_photo_path = photoKey;
        filesRestored += 1;
      }
    }

    if (pid) {
      const fid = num(pick(row, "id", "file_id")) || db.seq.file++;
      const blobKey = `project_file:${fid}`;
      if (matchedEntry) {
        db.uploadedBlobs.set(blobKey, {
          buffer: matchedEntry.getData(),
          mimetype: guessMime(origName || matchedEntry.entryName),
          originalname: origName || path.posix.basename(matchedEntry.entryName),
        });
        filesRestored += 1;
      }
      db.projectFiles.push({
        id: fid,
        project_id: pid,
        category: pick(row, "category", "file_type", "type") || "General",
        original_filename: origName || `file_${fid}`,
        file_path: blobKey,
        file_size: num(pick(row, "file_size", "size"), matchedEntry ? matchedEntry.getData().length : 0),
        uploaded_at: pick(row, "uploaded_at", "created_at") || nowIso(),
      });
      siteFilesImported++;
    }
  }
  markImported(siteFilesRes.stem, siteFilesImported);

  // 7. bills.csv -> db.bills
  const billIdMap = new Map<string, string>();
  let billSeq = 1;
  const billsRes = getCsv("bills", "invoices");
  for (const row of billsRes.rows) {
    const rawBid = pick(row, "bill_id", "invoice_id", "bill_uid", "bill_no", "invoice_no", "uid", "code", "id");
    const candidate = rawBid || `INV-${String(billSeq++).padStart(3, "0")}`;
    const bid = ensureUniqueMapKey(db.bills, candidate);
    if (rawBid && !billIdMap.has(rawBid)) billIdMap.set(rawBid, bid);
    billIdMap.set(bid, bid);

    const rawPid = pick(row, "project_id", "project_uid");
    const pid = rawPid ? projectIdMap.get(rawPid) || rawPid : null;
    const rawQid = pick(row, "quote_id", "proposal_id");
    const qid = rawQid ? quoteIdMap.get(rawQid) || rawQid : pid ? db.projects.get(pid)?.quote_id || null : null;
    const rawCid = pick(row, "user_id", "client_id", "client_uid");
    const uid =
      clientIdMap.get(rawCid) ||
      (pid ? db.projects.get(pid)?.user_id || "" : "") ||
      (qid ? db.quotations.get(qid)?.user_id || "" : "") ||
      rawCid;

    const total = num(pick(row, "total_amount", "total", "amount", "bill_amount"));
    const subtotal = num(pick(row, "subtotal", "sub_total"), total);
    const gstRate = num(pick(row, "gst_rate", "tax_rate"));
    const gstAmount = num(pick(row, "gst_amount", "tax_amount"));
    const paid = num(pick(row, "amount_paid", "paid_amount"));
    const desc = pick(row, "description", "title", "notes", "summary") || (pid ? `Billing for ${pid}` : "Invoice");

    db.bills.set(bid, {
      bill_id: bid,
      project_id: pid,
      quote_id: qid,
      user_id: uid,
      bill_date: (pick(row, "bill_date", "invoice_date", "date", "created_at") || nowIso()).slice(0, 10),
      due_date: nullableStr(pick(row, "due_date").slice(0, 10)),
      description: desc,
      subtotal,
      gst_rate: gstRate,
      gst_amount: gstAmount,
      total_amount: total || subtotal,
      amount_paid: paid,
      status: normalizeBillStatus(pick(row, "status"), total || subtotal, paid),
      is_final: num(pick(row, "is_final")),
      show_quote_breakdown: num(pick(row, "show_quote_breakdown")),
      pdf_path: `bill_pdf:${bid}`,
      created_at: pick(row, "created_at") || nowIso(),
      updated_at: pick(row, "updated_at") || pick(row, "created_at") || nowIso(),
    });

    db.billItems.push({
      id: db.seq.bItem++,
      bill_id: bid,
      description: desc,
      amount: subtotal || total,
      sort_order: 1,
    });
  }
  markImported(billsRes.stem, db.bills.size);

  // 8. bill_payments.csv -> db.payments
  let paymentsImported = 0;
  const paymentsRes = getCsv("bill_payments", "payments");
  for (const row of paymentsRes.rows) {
    const rawBid = pick(row, "bill_id", "invoice_id", "bill_uid", "bill_no", "invoice_no", "bill_code");
    const bid = billIdMap.get(rawBid) || rawBid;
    if (!bid) continue;
    let pid = num(pick(row, "payment_id", "id")) || db.seq.payment++;
    while (db.payments.has(pid)) pid = db.seq.payment++;

    const rawShot = nullableStr(pick(row, "screenshot_path", "receipt_path", "file_path", "proof_path"));
    let shotKey: string | null = null;
    const shotEntry = findZipEntryForStoredPath(entriesByNormPath, entries, rawShot, ["Bills", "payment"]);
    if (shotEntry) {
      shotKey = `payment_screenshot:${pid}`;
      const orig = path.posix.basename(normalizeEntryName(shotEntry.entryName));
      db.uploadedBlobs.set(shotKey, {
        buffer: shotEntry.getData(),
        mimetype: guessMime(orig),
        originalname: orig,
      });
      filesRestored += 1;
    }

    db.payments.set(pid, {
      payment_id: pid,
      bill_id: bid,
      amount: num(pick(row, "amount", "paid_amount")),
      payment_date: (pick(row, "payment_date", "date", "paid_on", "created_at") || nowIso()).slice(0, 10),
      method: pick(row, "method", "payment_method", "mode") || "UPI",
      reference_note: pick(row, "reference_note", "reference", "transaction_id", "notes"),
      screenshot_path: shotKey,
      receipt_path: `receipt_pdf:${pid}`,
      created_at: pick(row, "created_at") || nowIso(),
    });
    paymentsImported++;
  }
  markImported(paymentsRes.stem, paymentsImported);

  for (const bill of db.bills.values()) {
    const billPayments = Array.from(db.payments.values()).filter((p) => p.bill_id === bill.bill_id);
    if (billPayments.length > 0 && bill.status !== "cancelled") {
      const sumPaid = Math.round(billPayments.reduce((s, p) => s + p.amount, 0) * 100) / 100;
      bill.amount_paid = sumPaid;
      bill.status = normalizeBillStatus("", bill.total_amount, sumPaid);
    }
  }

  // 9. bill_reminders.csv -> db.paymentReminders
  let remindersImported = 0;
  const remindersRes = getCsv("bill_reminders", "payment_reminders", "reminders");
  for (const row of remindersRes.rows) {
    const rawBid = pick(row, "bill_id", "invoice_id", "bill_uid", "bill_no", "invoice_no");
    const bid = billIdMap.get(rawBid) || rawBid;
    if (!bid) continue;
    let rid = num(pick(row, "id", "reminder_id")) || db.seq.reminder++;
    while (db.paymentReminders.has(rid)) rid = db.seq.reminder++;

    const rawStatus = pick(row, "status").toLowerCase();
    const status: PaymentReminder["status"] =
      rawStatus === "received" || rawStatus === "paid" || rawStatus === "done"
        ? "received"
        : rawStatus === "cancelled"
        ? "cancelled"
        : "pending";
    db.paymentReminders.set(rid, {
      id: rid,
      bill_id: bid,
      amount: num(pick(row, "amount")),
      due_date: (pick(row, "due_date", "reminder_date", "date") || nowIso()).slice(0, 10),
      note: pick(row, "note", "notes", "message"),
      status,
      created_at: pick(row, "created_at") || nowIso(),
      updated_at: pick(row, "updated_at") || pick(row, "created_at") || nowIso(),
    });
    remindersImported++;
  }
  markImported(remindersRes.stem, remindersImported);

  // 10. Optional tasks.csv -> append as milestones if linked to project_id
  let tasksImported = 0;
  const tasksRes = getCsv("tasks");
  for (const row of tasksRes.rows) {
    const rawPid = pick(row, "project_id", "project_uid");
    const pid = rawPid ? projectIdMap.get(rawPid) || rawPid : "";
    const title = pick(row, "title", "task_name", "name");
    if (pid && title && db.projects.has(pid)) {
      const rawStatus = pick(row, "status").toLowerCase();
      const isDone = ["done", "completed", "closed", "1", "true"].includes(rawStatus);
      db.projectMilestones.push({
        id: db.seq.milestone++,
        project_id: pid,
        title,
        status: isDone ? "done" : "pending",
        due_date: nullableStr(pick(row, "due_date").slice(0, 10)),
        completed_date: nullableStr(pick(row, "completed_at", "completed_date").slice(0, 10)),
        sort_order: stageOrder++,
      });
      tasksImported++;
    }
  }
  markImported(tasksRes.stem, tasksImported);

  // 11. Branding assets inside assets/
  const brandingTargets: Array<[string, string, string]> = [
    ["logo", "asset:logo", "logo_ext"],
    ["signature", "asset:signature", "signature_ext"],
    ["upi_qr", "asset:upi_qr", "upi_qr_ext"],
    ["email_logo", "asset:email_logo", "email_logo_ext"],
  ];
  for (const e of entries) {
    const norm = normalizeEntryName(e.entryName);
    if (!norm.includes("assets/") && !norm.startsWith("assets/")) continue;
    if (norm.includes("/fonts/")) continue;
    const base = path.posix.basename(norm);
    const dot = base.lastIndexOf(".");
    if (dot <= 0) continue;
    const stem = base.slice(0, dot).toLowerCase();
    const ext = base.slice(dot + 1).toLowerCase();
    const target = brandingTargets.find(([s]) => s === stem);
    if (target) {
      const [, blobKey, cfgKey] = target;
      db.uploadedBlobs.set(blobKey, {
        buffer: e.getData(),
        mimetype: guessMime(base),
        originalname: base,
      });
      db.systemConfig.set(cfgKey, ext);
      filesRestored += 1;
    }
  }

  recomputeSequences();
  ensureAdminAccountExists();

  const details: CsvFileReport[] = [];
  for (const [stem, info] of csvByStem.entries()) {
    details.push({
      file: info.file,
      rows: info.parsed.rows.length,
      imported: importedCounts.get(stem) ?? 0,
      columns: info.parsed.headers,
    });
  }

  return {
    format: "csv",
    users: db.users.size,
    quotations: db.quotations.size,
    projects: db.projects.size,
    bills: db.bills.size,
    payments: db.payments.size,
    files: filesRestored,
    accounts: db.accounts.size,
    milestones: db.projectMilestones.length,
    sites: sitesCount,
    details,
  };
}

export async function restoreFromZipBuffer(zipBuffer: Buffer, depth = 0): Promise<RestoreSummary> {
  const zip = new AdmZip(zipBuffer);
  const entries = zip
    .getEntries()
    .filter((e) => !e.isDirectory && !e.entryName.startsWith("__MACOSX/"));

  // 1. Node.js JSON backup (backup.json with camelCase payload)
  const jsonEntries = entries.filter((e) => normalizeEntryName(e.entryName).toLowerCase().endsWith(".json"));
  for (const je of jsonEntries) {
    const norm = normalizeEntryName(je.entryName).toLowerCase();
    if (norm === "backup.json" || norm.endsWith("/backup.json")) {
      const parsed = JSON.parse(je.getData().toString("utf8")) as JsonBackupPayload;
      if (parsed && typeof parsed === "object" && ("systemConfig" in parsed || "quotations" in parsed)) {
        if ("systemConfig" in parsed) {
          return restoreFromJsonPayload(zip, parsed);
        }
      }
    }
  }

  // 2. Any SQLite database detected by magic header ("SQLite format 3\0") or .db/.sqlite/.sqlite3 extension
  const sqliteByMagic = entries.filter((e) => isSqliteHeader(e.getData()));
  if (sqliteByMagic.length > 0) {
    sqliteByMagic.sort((a, b) => {
      const an = normalizeEntryName(a.entryName).toLowerCase();
      const bn = normalizeEntryName(b.entryName).toLowerCase();
      const score = (n: string) =>
        n.endsWith("archspace.db") ? 0 : n.includes("instance/") ? 1 : n.endsWith(".db") ? 2 : 3;
      return score(an) - score(bn);
    });
    return restoreFromSqliteBytes(zip, sqliteByMagic[0].getData());
  }

  // 3. SQLite SQL dump (.sql)
  const sqlEntries = entries.filter((e) => normalizeEntryName(e.entryName).toLowerCase().endsWith(".sql"));
  for (const se of sqlEntries) {
    const text = se.getData().toString("utf8");
    if (/CREATE\s+TABLE|INSERT\s+INTO/i.test(text)) {
      return restoreFromSqlDump(zip, text);
    }
  }

  // 4. Snake-case JSON dump (single JSON file containing table collections)
  for (const je of jsonEntries) {
    try {
      const parsed = JSON.parse(je.getData().toString("utf8"));
      const tables = extractSnakeCaseTables(parsed);
      if (tables) {
        return restoreFromTableReader(zip, (t) => tables[t] || [], "json");
      }
    } catch {
      // ignore non-backup json
    }
  }

  // 5. Per-table JSON files (e.g. tables/users.json, tables/quotations.json)
  const perTableMap: Record<string, TableRow[]> = {};
  let perTableHits = 0;
  for (const je of jsonEntries) {
    const stem = path.posix.basename(normalizeEntryName(je.entryName), ".json").toLowerCase();
    if (KNOWN_TABLE_KEYS.includes(stem)) {
      try {
        const parsed = JSON.parse(je.getData().toString("utf8"));
        if (Array.isArray(parsed)) {
          perTableMap[stem] = parsed as TableRow[];
          perTableHits += 1;
        }
      } catch {
        // ignore invalid json
      }
    }
  }
  if (perTableHits >= 2) {
    return restoreFromTableReader(zip, (t) => perTableMap[t] || [], "json");
  }

  // 6. CSV table export archive (e.g. data/clients.csv, data/projects.csv, data/proposals.csv, data/bills.csv)
  const csvEntries = entries.filter((e) => normalizeEntryName(e.entryName).toLowerCase().endsWith(".csv"));
  if (csvEntries.length > 0) {
    const csvStems = new Set(csvEntries.map((e) => path.posix.basename(normalizeEntryName(e.entryName), ".csv").toLowerCase()));
    const knownCsvMarkers = ["clients", "users", "projects", "proposals", "quotations", "bills"];
    if (knownCsvMarkers.some((m) => csvStems.has(m))) {
      return restoreFromCsvEntries(zip, entries);
    }
  }

  // 7. Nested .zip inside .zip (one level)
  if (depth < 1) {
    const nestedZip = entries.find((e) => normalizeEntryName(e.entryName).toLowerCase().endsWith(".zip"));
    if (nestedZip) {
      return restoreFromZipBuffer(nestedZip.getData(), depth + 1);
    }
  }

  const sampleNames = entries.slice(0, 12).map((e) => normalizeEntryName(e.entryName));
  throw new Error(
    `This ZIP file does not contain a recognized ArchSpace backup (found: ${
      sampleNames.length ? sampleNames.join(", ") : "empty archive"
    }).`
  );
}

