import type { Request, Response, NextFunction } from "express";
import { asc, inArray } from "drizzle-orm";
import {
  db,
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
} from "../store.js";
import { pgDb } from "./index.js";
import * as schema from "./schema.js";

interface Snapshot {
  systemConfig: Map<string, string>;
  accounts: Map<string, string>;
  activityLog: Map<number, string>;
  defaultSpecs: Map<number, string>;
  defaultPricing: Map<number, string>;
  users: Map<string, string>;
  quotations: Map<string, string>;
  quotationSpecs: Map<number, string>;
  quotationItems: Map<number, string>;
  projects: Map<string, string>;
  projectMilestones: Map<number, string>;
  projectFiles: Map<number, string>;
  bills: Map<string, string>;
  billItems: Map<number, string>;
  payments: Map<number, string>;
  paymentReminders: Map<number, string>;
  uploadedBlobs: Map<string, { buffer: Buffer; mimetype: string; originalname: string }>;
  seq: Map<string, number>;
}

const VALID_ROLES = new Set<AccountRole>(["admin", "editor", "viewer"]);

let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let lastSnapshot: Snapshot | null = null;
let flushChain: Promise<void> = Promise.resolve();

function buildSnapshot(): Snapshot {
  const s: Snapshot = {
    systemConfig: new Map(db.systemConfig.entries()),
    accounts: new Map(),
    activityLog: new Map(),
    defaultSpecs: new Map(),
    defaultPricing: new Map(),
    users: new Map(),
    quotations: new Map(),
    quotationSpecs: new Map(),
    quotationItems: new Map(),
    projects: new Map(),
    projectMilestones: new Map(),
    projectFiles: new Map(),
    bills: new Map(),
    billItems: new Map(),
    payments: new Map(),
    paymentReminders: new Map(),
    uploadedBlobs: new Map(),
    seq: new Map(Object.entries(db.seq)),
  };

  for (const [k, v] of db.accounts.entries()) s.accounts.set(k, JSON.stringify(v));
  for (const row of db.activityLog) s.activityLog.set(row.id, JSON.stringify(row));
  db.defaultSpecs.forEach((row, i) => s.defaultSpecs.set(i, JSON.stringify(row)));
  db.defaultPricing.forEach((row, i) => s.defaultPricing.set(i, JSON.stringify(row)));
  for (const [k, v] of db.users.entries()) s.users.set(k, JSON.stringify(v));
  for (const [k, v] of db.quotations.entries()) s.quotations.set(k, JSON.stringify(v));
  for (const row of db.quotationSpecs) s.quotationSpecs.set(row.id, JSON.stringify(row));
  for (const row of db.quotationItems) s.quotationItems.set(row.id, JSON.stringify(row));
  for (const [k, v] of db.projects.entries()) s.projects.set(k, JSON.stringify(v));
  for (const row of db.projectMilestones) s.projectMilestones.set(row.id, JSON.stringify(row));
  for (const row of db.projectFiles) s.projectFiles.set(row.id, JSON.stringify(row));
  for (const [k, v] of db.bills.entries()) s.bills.set(k, JSON.stringify(v));
  for (const row of db.billItems) s.billItems.set(row.id, JSON.stringify(row));
  for (const [k, v] of db.payments.entries()) s.payments.set(k, JSON.stringify(v));
  for (const [k, v] of db.paymentReminders.entries()) s.paymentReminders.set(k, JSON.stringify(v));
  for (const [k, v] of db.uploadedBlobs.entries()) {
    s.uploadedBlobs.set(k, {
      buffer: v.buffer,
      mimetype: v.mimetype,
      originalname: v.originalname,
    });
  }
  return s;
}

function emptySnapshot(): Snapshot {
  return {
    systemConfig: new Map(),
    accounts: new Map(),
    activityLog: new Map(),
    defaultSpecs: new Map(),
    defaultPricing: new Map(),
    users: new Map(),
    quotations: new Map(),
    quotationSpecs: new Map(),
    quotationItems: new Map(),
    projects: new Map(),
    projectMilestones: new Map(),
    projectFiles: new Map(),
    bills: new Map(),
    billItems: new Map(),
    payments: new Map(),
    paymentReminders: new Map(),
    uploadedBlobs: new Map(),
    seq: new Map(),
  };
}

function chunk<T>(arr: T[], size = 200): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function diffMap<K>(prev: Map<K, string>, curr: Map<K, string>) {
  const upserts: Array<[K, string]> = [];
  const deletes: K[] = [];
  for (const [k, v] of curr.entries()) {
    if (prev.get(k) !== v) upserts.push([k, v]);
  }
  for (const k of prev.keys()) {
    if (!curr.has(k)) deletes.push(k);
  }
  return { upserts, deletes };
}

async function applyDiffToPostgres(prev: Snapshot, curr: Snapshot): Promise<void> {
  // systemConfig
  {
    const { upserts, deletes } = diffMap(prev.systemConfig, curr.systemConfig);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.systemConfig).where(inArray(schema.systemConfig.key, part));
    }
    for (const [key, value] of upserts) {
      await pgDb
        .insert(schema.systemConfig)
        .values({ key, value })
        .onConflictDoUpdate({ target: schema.systemConfig.key, set: { value } });
    }
  }

  // accounts
  {
    const { upserts, deletes } = diffMap(prev.accounts, curr.accounts);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.accounts).where(inArray(schema.accounts.account_id, part));
    }
    for (const [, raw] of upserts) {
      const a = JSON.parse(raw) as Account;
      await pgDb
        .insert(schema.accounts)
        .values({
          account_id: a.account_id,
          full_name: a.full_name,
          username: a.username,
          email: a.email || "",
          password_hash: a.password_hash,
          role: a.role,
          status: a.status,
          created_by: a.created_by,
          last_login_at: a.last_login_at,
          created_at: a.created_at,
          updated_at: a.updated_at,
        })
        .onConflictDoUpdate({
          target: schema.accounts.account_id,
          set: {
            full_name: a.full_name,
            username: a.username,
            email: a.email || "",
            password_hash: a.password_hash,
            role: a.role,
            status: a.status,
            created_by: a.created_by,
            last_login_at: a.last_login_at,
            created_at: a.created_at,
            updated_at: a.updated_at,
          },
        });
    }
  }

  // activityLog
  {
    const { upserts, deletes } = diffMap(prev.activityLog, curr.activityLog);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.activityLog).where(inArray(schema.activityLog.id, part));
    }
    for (const part of chunk(upserts.map(([, raw]) => JSON.parse(raw) as ActivityLogEntry))) {
      for (const r of part) {
        await pgDb
          .insert(schema.activityLog)
          .values({
            id: r.id,
            account_id: r.account_id,
            username: r.username,
            role: r.role,
            action: r.action,
            entity_type: r.entity_type,
            entity_id: r.entity_id,
            description: r.description,
            ip_address: r.ip_address,
            created_at: r.created_at,
          })
          .onConflictDoUpdate({
            target: schema.activityLog.id,
            set: {
              account_id: r.account_id,
              username: r.username,
              role: r.role,
              action: r.action,
              entity_type: r.entity_type,
              entity_id: r.entity_id,
              description: r.description,
              ip_address: r.ip_address,
              created_at: r.created_at,
            },
          });
      }
    }
  }

  // defaultSpecs
  {
    const { upserts, deletes } = diffMap(prev.defaultSpecs, curr.defaultSpecs);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.defaultSpecs).where(inArray(schema.defaultSpecs.sort_order, part));
    }
    for (const [sortOrder, raw] of upserts) {
      const r = JSON.parse(raw) as { label: string; value: string };
      await pgDb
        .insert(schema.defaultSpecs)
        .values({ sort_order: sortOrder, label: r.label, value: r.value })
        .onConflictDoUpdate({
          target: schema.defaultSpecs.sort_order,
          set: { label: r.label, value: r.value },
        });
    }
  }

  // defaultPricing
  {
    const { upserts, deletes } = diffMap(prev.defaultPricing, curr.defaultPricing);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.defaultPricing).where(inArray(schema.defaultPricing.sort_order, part));
    }
    for (const [sortOrder, raw] of upserts) {
      const r = JSON.parse(raw) as { description: string; amount: string };
      await pgDb
        .insert(schema.defaultPricing)
        .values({ sort_order: sortOrder, description: r.description, amount: String(r.amount) })
        .onConflictDoUpdate({
          target: schema.defaultPricing.sort_order,
          set: { description: r.description, amount: String(r.amount) },
        });
    }
  }

  // clients (db.users)
  {
    const { upserts, deletes } = diffMap(prev.users, curr.users);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.clients).where(inArray(schema.clients.user_id, part));
    }
    for (const [, raw] of upserts) {
      const u = JSON.parse(raw) as ClientUser;
      await pgDb
        .insert(schema.clients)
        .values({
          user_id: u.user_id,
          first_name: u.first_name,
          last_name: u.last_name || "",
          email: u.email || "",
          mobile: u.mobile || "",
          alt_mobile: u.alt_mobile || "",
          address: u.address || "",
          project_type: u.project_type || "",
          site_location: u.site_location || "",
          site_area: u.site_area || "",
          site_photo_path: u.site_photo_path,
          site_direction: u.site_direction || "",
          notes: u.notes || "",
          created_at: u.created_at,
          updated_at: u.updated_at,
        })
        .onConflictDoUpdate({
          target: schema.clients.user_id,
          set: {
            first_name: u.first_name,
            last_name: u.last_name || "",
            email: u.email || "",
            mobile: u.mobile || "",
            alt_mobile: u.alt_mobile || "",
            address: u.address || "",
            project_type: u.project_type || "",
            site_location: u.site_location || "",
            site_area: u.site_area || "",
            site_photo_path: u.site_photo_path,
            site_direction: u.site_direction || "",
            notes: u.notes || "",
            created_at: u.created_at,
            updated_at: u.updated_at,
          },
        });
    }
  }

  // quotations
  {
    const { upserts, deletes } = diffMap(prev.quotations, curr.quotations);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.quotations).where(inArray(schema.quotations.quote_id, part));
    }
    for (const [, raw] of upserts) {
      const q = JSON.parse(raw) as Quotation;
      await pgDb
        .insert(schema.quotations)
        .values({ ...q })
        .onConflictDoUpdate({
          target: schema.quotations.quote_id,
          set: { ...q },
        });
    }
  }

  // quotationSpecs
  {
    const { upserts, deletes } = diffMap(prev.quotationSpecs, curr.quotationSpecs);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.quotationSpecs).where(inArray(schema.quotationSpecs.id, part));
    }
    for (const [, raw] of upserts) {
      const r = JSON.parse(raw) as QuotationSpec;
      await pgDb
        .insert(schema.quotationSpecs)
        .values({ ...r })
        .onConflictDoUpdate({
          target: schema.quotationSpecs.id,
          set: { ...r },
        });
    }
  }

  // quotationItems
  {
    const { upserts, deletes } = diffMap(prev.quotationItems, curr.quotationItems);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.quotationItems).where(inArray(schema.quotationItems.id, part));
    }
    for (const [, raw] of upserts) {
      const r = JSON.parse(raw) as QuotationItem;
      await pgDb
        .insert(schema.quotationItems)
        .values({ ...r })
        .onConflictDoUpdate({
          target: schema.quotationItems.id,
          set: { ...r },
        });
    }
  }

  // projects
  {
    const { upserts, deletes } = diffMap(prev.projects, curr.projects);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.projects).where(inArray(schema.projects.project_id, part));
    }
    for (const [, raw] of upserts) {
      const p = JSON.parse(raw) as Project;
      await pgDb
        .insert(schema.projects)
        .values({ ...p })
        .onConflictDoUpdate({
          target: schema.projects.project_id,
          set: { ...p },
        });
    }
  }

  // projectMilestones
  {
    const { upserts, deletes } = diffMap(prev.projectMilestones, curr.projectMilestones);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.projectMilestones).where(inArray(schema.projectMilestones.id, part));
    }
    for (const [, raw] of upserts) {
      const r = JSON.parse(raw) as ProjectMilestone;
      await pgDb
        .insert(schema.projectMilestones)
        .values({ ...r })
        .onConflictDoUpdate({
          target: schema.projectMilestones.id,
          set: { ...r },
        });
    }
  }

  // projectFiles
  {
    const { upserts, deletes } = diffMap(prev.projectFiles, curr.projectFiles);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.projectFiles).where(inArray(schema.projectFiles.id, part));
    }
    for (const [, raw] of upserts) {
      const r = JSON.parse(raw) as ProjectFile;
      await pgDb
        .insert(schema.projectFiles)
        .values({ ...r })
        .onConflictDoUpdate({
          target: schema.projectFiles.id,
          set: { ...r },
        });
    }
  }

  // bills
  {
    const { upserts, deletes } = diffMap(prev.bills, curr.bills);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.bills).where(inArray(schema.bills.bill_id, part));
    }
    for (const [, raw] of upserts) {
      const b = JSON.parse(raw) as Bill;
      await pgDb
        .insert(schema.bills)
        .values({ ...b })
        .onConflictDoUpdate({
          target: schema.bills.bill_id,
          set: { ...b },
        });
    }
  }

  // billItems
  {
    const { upserts, deletes } = diffMap(prev.billItems, curr.billItems);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.billItems).where(inArray(schema.billItems.id, part));
    }
    for (const [, raw] of upserts) {
      const r = JSON.parse(raw) as BillItem;
      await pgDb
        .insert(schema.billItems)
        .values({ ...r })
        .onConflictDoUpdate({
          target: schema.billItems.id,
          set: { ...r },
        });
    }
  }

  // payments
  {
    const { upserts, deletes } = diffMap(prev.payments, curr.payments);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.payments).where(inArray(schema.payments.payment_id, part));
    }
    for (const [, raw] of upserts) {
      const r = JSON.parse(raw) as Payment;
      await pgDb
        .insert(schema.payments)
        .values({ ...r })
        .onConflictDoUpdate({
          target: schema.payments.payment_id,
          set: { ...r },
        });
    }
  }

  // paymentReminders
  {
    const { upserts, deletes } = diffMap(prev.paymentReminders, curr.paymentReminders);
    for (const part of chunk(deletes)) {
      await pgDb.delete(schema.paymentReminders).where(inArray(schema.paymentReminders.id, part));
    }
    for (const [, raw] of upserts) {
      const r = JSON.parse(raw) as PaymentReminder;
      await pgDb
        .insert(schema.paymentReminders)
        .values({ ...r })
        .onConflictDoUpdate({
          target: schema.paymentReminders.id,
          set: { ...r },
        });
    }
  }

  // uploadedBlobs (compare by Buffer reference + metadata so untouched large files aren't re-uploaded)
  {
    const deletedKeys: string[] = [];
    for (const k of prev.uploadedBlobs.keys()) {
      if (!curr.uploadedBlobs.has(k)) deletedKeys.push(k);
    }
    for (const part of chunk(deletedKeys)) {
      await pgDb.delete(schema.uploadedBlobs).where(inArray(schema.uploadedBlobs.blob_key, part));
    }
    for (const [blobKey, val] of curr.uploadedBlobs.entries()) {
      const old = prev.uploadedBlobs.get(blobKey);
      if (
        !old ||
        old.buffer !== val.buffer ||
        old.mimetype !== val.mimetype ||
        old.originalname !== val.originalname
      ) {
        await pgDb
          .insert(schema.uploadedBlobs)
          .values({
            blob_key: blobKey,
            data: val.buffer,
            mimetype: val.mimetype,
            originalname: val.originalname,
            updated_at: new Date(),
          })
          .onConflictDoUpdate({
            target: schema.uploadedBlobs.blob_key,
            set: {
              data: val.buffer,
              mimetype: val.mimetype,
              originalname: val.originalname,
              updated_at: new Date(),
            },
          });
      }
    }
  }

  // appSequences
  for (const [name, value] of curr.seq.entries()) {
    if (prev.seq.get(name) !== value) {
      await pgDb
        .insert(schema.appSequences)
        .values({ name, value })
        .onConflictDoUpdate({ target: schema.appSequences.name, set: { value } });
    }
  }
}

async function hydrateFromPostgres(): Promise<void> {
  try {
    const [
      cfgRows,
      accRows,
      actRows,
      specDefRows,
      priceDefRows,
      clientRows,
      quoteRows,
      qSpecRows,
      qItemRows,
      projRows,
      msRows,
      fileRows,
      billRows,
      bItemRows,
      payRows,
      remRows,
      blobRows,
      seqRows,
    ] = await Promise.all([
      pgDb.select().from(schema.systemConfig),
      pgDb.select().from(schema.accounts),
      pgDb.select().from(schema.activityLog).orderBy(asc(schema.activityLog.id)),
      pgDb.select().from(schema.defaultSpecs).orderBy(asc(schema.defaultSpecs.sort_order)),
      pgDb.select().from(schema.defaultPricing).orderBy(asc(schema.defaultPricing.sort_order)),
      pgDb.select().from(schema.clients),
      pgDb.select().from(schema.quotations),
      pgDb.select().from(schema.quotationSpecs).orderBy(asc(schema.quotationSpecs.sort_order)),
      pgDb.select().from(schema.quotationItems).orderBy(asc(schema.quotationItems.sort_order)),
      pgDb.select().from(schema.projects),
      pgDb.select().from(schema.projectMilestones).orderBy(asc(schema.projectMilestones.sort_order)),
      pgDb.select().from(schema.projectFiles).orderBy(asc(schema.projectFiles.id)),
      pgDb.select().from(schema.bills),
      pgDb.select().from(schema.billItems).orderBy(asc(schema.billItems.sort_order)),
      pgDb.select().from(schema.payments).orderBy(asc(schema.payments.payment_id)),
      pgDb.select().from(schema.paymentReminders).orderBy(asc(schema.paymentReminders.id)),
      pgDb.select().from(schema.uploadedBlobs),
      pgDb.select().from(schema.appSequences),
    ]);

    if (accRows.length === 0) {
      // Brand-new database: seed initial defaults from store.ts
      const initialSnap = buildSnapshot();
      await applyDiffToPostgres(emptySnapshot(), initialSnap);
      lastSnapshot = initialSnap;
      hydrated = true;
      return;
    }

    // Load persisted state into in-memory store
    if (cfgRows.length > 0) {
      for (const r of cfgRows) db.systemConfig.set(r.key, r.value);
    }

    db.accounts.clear();
    for (const r of accRows) {
      const role = VALID_ROLES.has(r.role as AccountRole) ? (r.role as AccountRole) : "viewer";
      db.accounts.set(r.account_id, {
        account_id: r.account_id,
        full_name: r.full_name,
        username: r.username,
        email: r.email || "",
        password_hash: r.password_hash,
        role,
        status: r.status === "disabled" ? "disabled" : "active",
        created_by: r.created_by ?? null,
        last_login_at: r.last_login_at ?? null,
        created_at: r.created_at,
        updated_at: r.updated_at,
      });
    }

    db.activityLog = actRows.map((r) => ({
      id: r.id,
      account_id: r.account_id ?? null,
      username: r.username ?? null,
      role: r.role ?? null,
      action: r.action,
      entity_type: r.entity_type ?? null,
      entity_id: r.entity_id ?? null,
      description: r.description,
      ip_address: r.ip_address ?? null,
      created_at: r.created_at,
    }));

    if (specDefRows.length > 0) {
      db.defaultSpecs = specDefRows.map((r) => ({ label: r.label, value: r.value }));
    }
    if (priceDefRows.length > 0) {
      db.defaultPricing = priceDefRows.map((r) => ({ description: r.description, amount: r.amount }));
    }

    db.users.clear();
    for (const r of clientRows) {
      db.users.set(r.user_id, {
        user_id: r.user_id,
        first_name: r.first_name,
        last_name: r.last_name || "",
        email: r.email || "",
        mobile: r.mobile || "",
        alt_mobile: r.alt_mobile || "",
        address: r.address || "",
        project_type: r.project_type || "",
        site_location: r.site_location || "",
        site_area: r.site_area || "",
        site_photo_path: r.site_photo_path ?? null,
        site_direction: r.site_direction || "",
        notes: r.notes || "",
        created_at: r.created_at,
        updated_at: r.updated_at,
      });
    }

    db.quotations.clear();
    for (const r of quoteRows) {
      db.quotations.set(r.quote_id, {
        ...r,
        discount_type: (r.discount_type as Quotation["discount_type"]) || "none",
        status: (r.status as Quotation["status"]) || "draft",
        approval_status: (r.approval_status as Quotation["approval_status"]) || "none",
        user_id: r.user_id ?? null,
        pdf_path: r.pdf_path ?? null,
        sent_requested_by: r.sent_requested_by ?? null,
        sent_reviewed_by: r.sent_reviewed_by ?? null,
        sent_reviewed_at: r.sent_reviewed_at ?? null,
        sent_review_note: r.sent_review_note ?? null,
      });
    }

    db.quotationSpecs = qSpecRows.map((r) => ({ ...r }));
    db.quotationItems = qItemRows.map((r) => ({ ...r }));

    db.projects.clear();
    for (const r of projRows) {
      db.projects.set(r.project_id, {
        ...r,
        quote_id: r.quote_id ?? null,
        project_type: r.project_type ?? null,
        start_date: r.start_date ?? null,
        expected_end_date: r.expected_end_date ?? null,
        actual_end_date: r.actual_end_date ?? null,
        site_location: r.site_location ?? null,
      });
    }

    db.projectMilestones = msRows.map((r) => ({
      ...r,
      status: r.status === "done" ? "done" : "pending",
      due_date: r.due_date ?? null,
      completed_date: r.completed_date ?? null,
    }));

    db.projectFiles = fileRows.map((r) => ({ ...r }));

    db.bills.clear();
    for (const r of billRows) {
      db.bills.set(r.bill_id, {
        ...r,
        project_id: r.project_id ?? null,
        quote_id: r.quote_id ?? null,
        due_date: r.due_date ?? null,
        status: (r.status as Bill["status"]) || "unpaid",
        pdf_path: r.pdf_path ?? null,
      });
    }

    db.billItems = bItemRows.map((r) => ({ ...r }));

    db.payments.clear();
    for (const r of payRows) {
      db.payments.set(r.payment_id, {
        ...r,
        screenshot_path: r.screenshot_path ?? null,
        receipt_path: r.receipt_path ?? null,
      });
    }

    db.paymentReminders.clear();
    for (const r of remRows) {
      db.paymentReminders.set(r.id, {
        ...r,
        status: (r.status as PaymentReminder["status"]) || "pending",
      });
    }

    db.uploadedBlobs.clear();
    for (const r of blobRows) {
      const buf = Buffer.isBuffer(r.data) ? r.data : Buffer.from(r.data);
      db.uploadedBlobs.set(r.blob_key, {
        buffer: buf,
        mimetype: r.mimetype,
        originalname: r.originalname,
      } satisfies UploadedBlob);
    }

    const seqMap = new Map(seqRows.map((s) => [s.name, s.value]));
    const maxOf = (vals: number[]) => vals.reduce((m, v) => Math.max(m, v), 0) + 1;
    db.seq.activity = Math.max(seqMap.get("activity") || 1, maxOf(db.activityLog.map((r) => r.id)));
    db.seq.spec = Math.max(seqMap.get("spec") || 1, maxOf(db.quotationSpecs.map((r) => r.id)));
    db.seq.qItem = Math.max(seqMap.get("qItem") || 1, maxOf(db.quotationItems.map((r) => r.id)));
    db.seq.milestone = Math.max(seqMap.get("milestone") || 1, maxOf(db.projectMilestones.map((r) => r.id)));
    db.seq.file = Math.max(seqMap.get("file") || 1, maxOf(db.projectFiles.map((r) => r.id)));
    db.seq.bItem = Math.max(seqMap.get("bItem") || 1, maxOf(db.billItems.map((r) => r.id)));
    db.seq.payment = Math.max(seqMap.get("payment") || 1, maxOf(Array.from(db.payments.keys())));
    db.seq.reminder = Math.max(seqMap.get("reminder") || 1, maxOf(Array.from(db.paymentReminders.keys())));

    lastSnapshot = buildSnapshot();
    hydrated = true;
  } catch (error) {
    console.error("Database hydration failed:", error);
    throw new Error("Database query failed. Please try again later.", { cause: error });
  }
}

export async function ensureDbHydrated(): Promise<void> {
  if (hydrated) return;
  if (!hydratePromise) {
    hydratePromise = hydrateFromPostgres().catch((err) => {
      hydratePromise = null;
      throw err;
    });
  }
  await hydratePromise;
}

export function persistDbChanges(): Promise<void> {
  if (!hydrated || !lastSnapshot) return Promise.resolve();
  const next = flushChain.then(async () => {
    try {
      const prev = lastSnapshot!;
      const curr = buildSnapshot();
      await applyDiffToPostgres(prev, curr);
      lastSnapshot = curr;
    } catch (error) {
      console.error("Database persistence failed:", error);
      throw new Error("Database query failed. Please try again later.", { cause: error });
    }
  });
  flushChain = next.catch(() => undefined);
  return next;
}

export async function dbSyncMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (req.path.startsWith("/static/") || req.path === "/favicon.ico") {
    next();
    return;
  }

  try {
    await ensureDbHydrated();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Database unavailable.";
    res.status(500).send(message);
    return;
  }

  const isMutating = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method.toUpperCase());
  if (!isMutating) {
    next();
    return;
  }

  let flushStarted: Promise<void> | null = null;
  const runFlush = () => {
    if (!flushStarted) {
      flushStarted = persistDbChanges();
    }
    return flushStarted;
  };

  // Ensure DB changes persist before session saves & redirects complete
  const origSave = req.session.save.bind(req.session);
  req.session.save = function (cb?: (err?: unknown) => void) {
    runFlush()
      .then(() => origSave(cb))
      .catch((err) => {
        console.error("Failed persisting changes before session save:", err);
        origSave(cb);
      });
    return req.session;
  };

  const origRedirect = res.redirect.bind(res) as (...args: unknown[]) => void;
  res.redirect = function (...args: unknown[]) {
    runFlush()
      .then(() => origRedirect(...args))
      .catch((err) => {
        console.error("Failed persisting changes before redirect:", err);
        origRedirect(...args);
      });
  } as Response["redirect"];

  const origJson = res.json.bind(res);
  res.json = function (body: unknown) {
    runFlush()
      .then(() => origJson(body))
      .catch((err) => {
        console.error("Failed persisting changes before json response:", err);
        origJson(body);
      });
    return res;
  };

  res.on("finish", () => {
    void runFlush().catch(() => undefined);
  });

  next();
}
