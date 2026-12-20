import bcrypt from "bcryptjs";

export type AccountRole = "admin" | "editor" | "viewer";

export interface Account {
  account_id: string;
  full_name: string;
  username: string;
  email: string;
  password_hash: string;
  role: AccountRole;
  status: "active" | "disabled";
  created_by: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ActivityLogEntry {
  id: number;
  account_id: string | null;
  username: string | null;
  role: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  description: string;
  ip_address: string | null;
  created_at: string;
}

export interface ClientUser {
  user_id: string;
  first_name: string;
  last_name: string;
  email: string;
  mobile: string;
  alt_mobile: string;
  address: string;
  project_type: string;
  site_location: string;
  site_area: string;
  site_photo_path: string | null;
  site_direction: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface QuotationSpec {
  id: number;
  quote_id: string;
  label: string;
  value: string;
  sort_order: number;
}

export interface QuotationItem {
  id: number;
  quote_id: string;
  description: string;
  amount: number;
  sort_order: number;
}

export interface Quotation {
  quote_id: string;
  user_id: string | null;
  client_name: string;
  client_address: string;
  client_phone: string;
  client_email: string;
  client_site: string;
  quote_date: string;
  valid_until: string;
  version: string;
  subtotal: number;
  discount_type: "none" | "percent" | "amount";
  discount_value: number;
  discount_amount: number;
  gst_inclusive: number;
  gst_rate: number;
  gst_amount: number;
  total_amount: number;
  status: "draft" | "sent" | "accepted" | "rejected" | "expired";
  pdf_path: string | null;
  converted_to_project: number;
  approval_status: "none" | "pending" | "rejected";
  sent_requested_by: string | null;
  sent_reviewed_by: string | null;
  sent_reviewed_at: string | null;
  sent_review_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface Project {
  project_id: string;
  quote_id: string | null;
  user_id: string;
  title: string;
  project_type: string | null;
  status: string;
  progress_percent: number;
  budget: number;
  start_date: string | null;
  expected_end_date: string | null;
  actual_end_date: string | null;
  site_location: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface ProjectMilestone {
  id: number;
  project_id: string;
  title: string;
  status: "pending" | "done";
  due_date: string | null;
  completed_date: string | null;
  sort_order: number;
}

export interface ProjectFile {
  id: number;
  project_id: string;
  category: string;
  original_filename: string;
  file_path: string;
  file_size: number;
  uploaded_at: string;
}

export interface Bill {
  bill_id: string;
  project_id: string | null;
  quote_id: string | null;
  user_id: string;
  bill_date: string;
  due_date: string | null;
  description: string;
  subtotal: number;
  gst_rate: number;
  gst_amount: number;
  total_amount: number;
  amount_paid: number;
  status: "unpaid" | "partial" | "paid" | "overdue" | "cancelled";
  is_final: number;
  show_quote_breakdown: number;
  pdf_path: string | null;
  created_at: string;
  updated_at: string;
}

export interface BillItem {
  id: number;
  bill_id: string;
  description: string;
  amount: number;
  sort_order: number;
}

export interface Payment {
  payment_id: number;
  bill_id: string;
  amount: number;
  payment_date: string;
  method: string;
  reference_note: string;
  screenshot_path: string | null;
  receipt_path: string | null;
  created_at: string;
}

export interface PaymentReminder {
  id: number;
  bill_id: string;
  amount: number;
  due_date: string;
  note: string;
  status: "pending" | "received" | "cancelled";
  created_at: string;
  updated_at: string;
}

export interface UploadedBlob {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
}

export const ACCOUNT_ROLES: AccountRole[] = ["admin", "editor", "viewer"];

export const DRAWING_CATEGORIES = [
  "Interior",
  "Exterior",
  "Electrical",
  "Plumbing",
  "Structural",
  "Govt Approval",
  "Raw DWG",
];

export const DEFAULT_ADMIN_USERNAME = "admin";
export const DEFAULT_ADMIN_PASSWORD = "ArchSpace@2026";

const DEFAULT_CONFIG: Record<string, string> = {
  company_name: "SCEAD Architects",
  company_address: "SCEAD Architects, Gali no 3, Near Rajesh Piolet Chowk, Haryana 123401",
  company_phone: "+91-9306226231",
  company_email: "arbharatyadav@gmail.com",
  company_gstin: "27AANCR5055K1Z8",
  gst_rate: "8.00",
  bank_details: "SBI BANK | A/C: 20295092417 | IFSC: SBIN0000705",
  bank_branch: "Circular Road, Rewari",
  upi_id: "",
  terms_conditions:
    "1. Payments are due within 15 days of invoice date.\n2. Post-approval design changes may incur extra charges.",
  bill_terms_conditions:
    "1. Please make payment within the due date to avoid late fees.\n2. This is a computer generated bill and does not require a physical signature.",
  architect_name: "Arch. Bharat Yadav",
  architect_reg_id: "CA/2018/92741",
  logo_ext: "",
  signature_ext: "",
  upi_qr_ext: "",
  email_logo_ext: "",
  validity_days: "7",
  bill_due_days: "15",
  hide_financials_default: "0",
  theme_default: "system",
  smtp_host: "",
  smtp_port: "587",
  smtp_username: "",
  smtp_password: "",
  smtp_use_tls: "1",
  smtp_from_email: "",
  whatsapp_phone_number_id: "",
  whatsapp_access_token: "",
  quotation_pdf_template: "classic",
  bill_pdf_template: "classic",
  email_template: "classic",
};

export function nowIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function seedNow(): string {
  return nowIso();
}

export const db = {
  systemConfig: new Map<string, string>(Object.entries(DEFAULT_CONFIG)),
  accounts: new Map<string, Account>(),
  activityLog: [] as ActivityLogEntry[],
  defaultSpecs: [
    { label: "Project Type", value: "Residential Villa" },
    { label: "Built-up Area", value: "999.97 sqft" },
    { label: "Number of Floors", value: "1" },
  ],
  defaultPricing: [{ description: "Base Architectural Fee", amount: "4500.00" }],
  users: new Map<string, ClientUser>(),
  quotations: new Map<string, Quotation>(),
  quotationSpecs: [] as QuotationSpec[],
  quotationItems: [] as QuotationItem[],
  projects: new Map<string, Project>(),
  projectMilestones: [] as ProjectMilestone[],
  projectFiles: [] as ProjectFile[],
  bills: new Map<string, Bill>(),
  billItems: [] as BillItem[],
  payments: new Map<number, Payment>(),
  paymentReminders: new Map<number, PaymentReminder>(),
  uploadedBlobs: new Map<string, UploadedBlob>(),
  seq: {
    activity: 1,
    spec: 1,
    qItem: 1,
    milestone: 1,
    file: 1,
    bItem: 1,
    payment: 1,
    reminder: 1,
  },
};

// Seed initial administrator account once at startup
(() => {
  const ts = seedNow();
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
})();

export function getConfigObject(): Record<string, string> {
  const obj: Record<string, string> = {};
  for (const [k, v] of db.systemConfig.entries()) {
    obj[k] = v;
  }
  return obj;
}

function uniqueCandidate<T>(map: Map<string, T>, base: string): string {
  let candidate = base;
  let n = 1;
  while (map.has(candidate)) {
    n += 1;
    candidate = `${base}${n}`;
  }
  return candidate;
}

function timestampDDMMYYHHMMSS(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    pad(d.getDate()) +
    pad(d.getMonth() + 1) +
    String(d.getFullYear()).slice(-2) +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds())
  );
}

export function nextQuoteId(): string {
  return uniqueCandidate(db.quotations, `QT${timestampDDMMYYHHMMSS()}`);
}

export function nextProjectId(): string {
  return uniqueCandidate(db.projects, `PRJ${timestampDDMMYYHHMMSS()}`);
}

export function nextInvoiceId(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const prefix = `INV-${String(d.getFullYear()).slice(-2)}${pad(d.getMonth() + 1)}${pad(d.getDate())}-`;
  let maxCount = 0;
  for (const id of db.bills.keys()) {
    if (id.startsWith(prefix)) {
      const n = parseInt(id.slice(prefix.length), 10);
      if (!Number.isNaN(n) && n > maxCount) maxCount = n;
    }
  }
  let nextCount = maxCount + 1;
  let candidate = `${prefix}${String(nextCount).padStart(3, "0")}`;
  while (db.bills.has(candidate)) {
    nextCount += 1;
    candidate = `${prefix}${String(nextCount).padStart(3, "0")}`;
  }
  return candidate;
}

export function nextClientId(mobile: string): string {
  const digits = (mobile || "").replace(/\D/g, "") || timestampDDMMYYHHMMSS();
  return uniqueCandidate(db.users, `CL${digits}`);
}

export function nextAccountId(): string {
  let maxNum = 0;
  for (const id of db.accounts.keys()) {
    if (id.startsWith("ACC")) {
      const n = parseInt(id.replace("ACC", ""), 10);
      if (!Number.isNaN(n) && n > maxNum) maxNum = n;
    }
  }
  let nextNum = maxNum + 1;
  let candidate = `ACC${String(nextNum).padStart(5, "0")}`;
  while (db.accounts.has(candidate)) {
    nextNum += 1;
    candidate = `ACC${String(nextNum).padStart(5, "0")}`;
  }
  return candidate;
}
