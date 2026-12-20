import {
  customType,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const systemConfig = pgTable("system_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const accounts = pgTable("accounts", {
  account_id: text("account_id").primaryKey(),
  full_name: text("full_name").notNull(),
  username: text("username").notNull().unique(),
  email: text("email").notNull().default(""),
  password_hash: text("password_hash").notNull(),
  role: text("role").notNull().default("viewer"),
  status: text("status").notNull().default("active"),
  created_by: text("created_by"),
  last_login_at: text("last_login_at"),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  uid: text("uid").notNull().unique(),
  email: text("email").notNull(),
  account_id: text("account_id").references(() => accounts.account_id, { onDelete: "set null" }),
  created_at: timestamp("created_at").defaultNow(),
});

export const activityLog = pgTable("activity_log", {
  id: integer("id").primaryKey(),
  account_id: text("account_id"),
  username: text("username"),
  role: text("role"),
  action: text("action").notNull(),
  entity_type: text("entity_type"),
  entity_id: text("entity_id"),
  description: text("description").notNull(),
  ip_address: text("ip_address"),
  created_at: text("created_at").notNull(),
});

export const defaultSpecs = pgTable("default_specs", {
  sort_order: integer("sort_order").primaryKey(),
  label: text("label").notNull(),
  value: text("value").notNull(),
});

export const defaultPricing = pgTable("default_pricing", {
  sort_order: integer("sort_order").primaryKey(),
  description: text("description").notNull(),
  amount: text("amount").notNull(),
});

export const clients = pgTable("clients", {
  user_id: text("user_id").primaryKey(),
  first_name: text("first_name").notNull(),
  last_name: text("last_name").notNull().default(""),
  email: text("email").notNull().default(""),
  mobile: text("mobile").notNull().default(""),
  alt_mobile: text("alt_mobile").notNull().default(""),
  address: text("address").notNull().default(""),
  project_type: text("project_type").notNull().default(""),
  site_location: text("site_location").notNull().default(""),
  site_area: text("site_area").notNull().default(""),
  site_photo_path: text("site_photo_path"),
  site_direction: text("site_direction").notNull().default(""),
  notes: text("notes").notNull().default(""),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

export const quotations = pgTable("quotations", {
  quote_id: text("quote_id").primaryKey(),
  user_id: text("user_id"),
  client_name: text("client_name").notNull(),
  client_address: text("client_address").notNull().default(""),
  client_phone: text("client_phone").notNull().default(""),
  client_email: text("client_email").notNull().default(""),
  client_site: text("client_site").notNull().default(""),
  quote_date: text("quote_date").notNull(),
  valid_until: text("valid_until").notNull(),
  version: text("version").notNull().default("1.0"),
  subtotal: doublePrecision("subtotal").notNull().default(0),
  discount_type: text("discount_type").notNull().default("none"),
  discount_value: doublePrecision("discount_value").notNull().default(0),
  discount_amount: doublePrecision("discount_amount").notNull().default(0),
  gst_inclusive: integer("gst_inclusive").notNull().default(0),
  gst_rate: doublePrecision("gst_rate").notNull().default(0),
  gst_amount: doublePrecision("gst_amount").notNull().default(0),
  total_amount: doublePrecision("total_amount").notNull().default(0),
  status: text("status").notNull().default("draft"),
  pdf_path: text("pdf_path"),
  converted_to_project: integer("converted_to_project").notNull().default(0),
  approval_status: text("approval_status").notNull().default("none"),
  sent_requested_by: text("sent_requested_by"),
  sent_reviewed_by: text("sent_reviewed_by"),
  sent_reviewed_at: text("sent_reviewed_at"),
  sent_review_note: text("sent_review_note"),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

export const quotationSpecs = pgTable("quotation_specs", {
  id: integer("id").primaryKey(),
  quote_id: text("quote_id").notNull(),
  label: text("label").notNull(),
  value: text("value").notNull(),
  sort_order: integer("sort_order").notNull().default(0),
});

export const quotationItems = pgTable("quotation_items", {
  id: integer("id").primaryKey(),
  quote_id: text("quote_id").notNull(),
  description: text("description").notNull(),
  amount: doublePrecision("amount").notNull().default(0),
  sort_order: integer("sort_order").notNull().default(0),
});

export const projects = pgTable("projects", {
  project_id: text("project_id").primaryKey(),
  quote_id: text("quote_id"),
  user_id: text("user_id").notNull(),
  title: text("title").notNull(),
  project_type: text("project_type"),
  status: text("status").notNull().default("planning"),
  progress_percent: doublePrecision("progress_percent").notNull().default(0),
  budget: doublePrecision("budget").notNull().default(0),
  start_date: text("start_date"),
  expected_end_date: text("expected_end_date"),
  actual_end_date: text("actual_end_date"),
  site_location: text("site_location"),
  notes: text("notes").notNull().default(""),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

export const projectMilestones = pgTable("project_milestones", {
  id: integer("id").primaryKey(),
  project_id: text("project_id").notNull(),
  title: text("title").notNull(),
  status: text("status").notNull().default("pending"),
  due_date: text("due_date"),
  completed_date: text("completed_date"),
  sort_order: integer("sort_order").notNull().default(0),
});

export const projectFiles = pgTable("project_files", {
  id: integer("id").primaryKey(),
  project_id: text("project_id").notNull(),
  category: text("category").notNull(),
  original_filename: text("original_filename").notNull(),
  file_path: text("file_path").notNull(),
  file_size: integer("file_size").notNull().default(0),
  uploaded_at: text("uploaded_at").notNull(),
});

export const bills = pgTable("bills", {
  bill_id: text("bill_id").primaryKey(),
  project_id: text("project_id"),
  quote_id: text("quote_id"),
  user_id: text("user_id").notNull(),
  bill_date: text("bill_date").notNull(),
  due_date: text("due_date"),
  description: text("description").notNull().default(""),
  subtotal: doublePrecision("subtotal").notNull().default(0),
  gst_rate: doublePrecision("gst_rate").notNull().default(0),
  gst_amount: doublePrecision("gst_amount").notNull().default(0),
  total_amount: doublePrecision("total_amount").notNull().default(0),
  amount_paid: doublePrecision("amount_paid").notNull().default(0),
  status: text("status").notNull().default("unpaid"),
  is_final: integer("is_final").notNull().default(0),
  show_quote_breakdown: integer("show_quote_breakdown").notNull().default(0),
  pdf_path: text("pdf_path"),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

export const billItems = pgTable("bill_items", {
  id: integer("id").primaryKey(),
  bill_id: text("bill_id").notNull(),
  description: text("description").notNull(),
  amount: doublePrecision("amount").notNull().default(0),
  sort_order: integer("sort_order").notNull().default(0),
});

export const payments = pgTable("payments", {
  payment_id: integer("payment_id").primaryKey(),
  bill_id: text("bill_id").notNull(),
  amount: doublePrecision("amount").notNull().default(0),
  payment_date: text("payment_date").notNull(),
  method: text("method").notNull().default(""),
  reference_note: text("reference_note").notNull().default(""),
  screenshot_path: text("screenshot_path"),
  receipt_path: text("receipt_path"),
  created_at: text("created_at").notNull(),
});

export const paymentReminders = pgTable("payment_reminders", {
  id: integer("id").primaryKey(),
  bill_id: text("bill_id").notNull(),
  amount: doublePrecision("amount").notNull().default(0),
  due_date: text("due_date").notNull(),
  note: text("note").notNull().default(""),
  status: text("status").notNull().default("pending"),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

export const uploadedBlobs = pgTable("uploaded_blobs", {
  blob_key: text("blob_key").primaryKey(),
  data: bytea("data").notNull(),
  mimetype: text("mimetype").notNull(),
  originalname: text("originalname").notNull(),
  updated_at: timestamp("updated_at").defaultNow(),
});

export const appSequences = pgTable("app_sequences", {
  name: text("name").primaryKey(),
  value: integer("value").notNull(),
});

export const appSessions = pgTable("app_sessions", {
  sid: text("sid").primaryKey(),
  sess: jsonb("sess").notNull(),
  expire: timestamp("expire").notNull(),
});
