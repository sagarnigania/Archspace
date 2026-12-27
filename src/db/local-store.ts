import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import session from "express-session";
import type { NextFunction, Request, Response } from "express";
import { db } from "../store.js";

const DEFAULT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

interface StoredBlobMeta {
  file: string;
  mimetype: string;
  originalname: string;
}

interface LocalSnapshotFile {
  version: 1;
  saved_at: string;
  systemConfig: Array<[string, string]>;
  accounts: Array<[string, unknown]>;
  activityLog: unknown[];
  defaultSpecs: unknown[];
  defaultPricing: unknown[];
  users: Array<[string, unknown]>;
  quotations: Array<[string, unknown]>;
  quotationSpecs: unknown[];
  quotationItems: unknown[];
  projects: Array<[string, unknown]>;
  projectMilestones: unknown[];
  projectFiles: unknown[];
  bills: Array<[string, unknown]>;
  billItems: unknown[];
  payments: Array<[number, unknown]>;
  paymentReminders: Array<[number, unknown]>;
  blobs: Array<[string, StoredBlobMeta]>;
  seq: typeof db.seq;
}

function getDataDir(): string {
  const raw = process.env.LOCAL_DATA_DIR?.trim();
  return raw ? path.resolve(raw) : path.resolve(process.cwd(), "data");
}

function getSnapshotPath(): string {
  return path.join(getDataDir(), "archspace-local.json");
}

function getBlobsDir(): string {
  return path.join(getDataDir(), "blobs");
}

function getSessionsPath(): string {
  return path.join(getDataDir(), "sessions.json");
}

function ensureDirs(): void {
  fs.mkdirSync(getBlobsDir(), { recursive: true });
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

function blobFilename(key: string): string {
  return `${crypto.createHash("sha256").update(key).digest("hex")}.bin`;
}

let hydrated = false;

export function ensureLocalDbHydrated(): void {
  if (hydrated) return;
  hydrated = true;
  ensureDirs();
  const snapPath = getSnapshotPath();
  if (!fs.existsSync(snapPath)) {
    // Persist the initial seeded state (default admin account & defaults) immediately
    persistLocalDb();
    return;
  }

  try {
    const raw = fs.readFileSync(snapPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<LocalSnapshotFile>;

    if (Array.isArray(parsed.systemConfig)) {
      db.systemConfig.clear();
      for (const [k, v] of parsed.systemConfig) {
        db.systemConfig.set(String(k), String(v ?? ""));
      }
    }
    if (Array.isArray(parsed.accounts) && parsed.accounts.length > 0) {
      db.accounts.clear();
      for (const [k, v] of parsed.accounts) {
        db.accounts.set(String(k), v as never);
      }
    }
    if (Array.isArray(parsed.activityLog)) db.activityLog = parsed.activityLog as never[];
    if (Array.isArray(parsed.defaultSpecs)) db.defaultSpecs = parsed.defaultSpecs as never[];
    if (Array.isArray(parsed.defaultPricing)) db.defaultPricing = parsed.defaultPricing as never[];
    if (Array.isArray(parsed.users)) {
      db.users.clear();
      for (const [k, v] of parsed.users) db.users.set(String(k), v as never);
    }
    if (Array.isArray(parsed.quotations)) {
      db.quotations.clear();
      for (const [k, v] of parsed.quotations) db.quotations.set(String(k), v as never);
    }
    if (Array.isArray(parsed.quotationSpecs)) db.quotationSpecs = parsed.quotationSpecs as never[];
    if (Array.isArray(parsed.quotationItems)) db.quotationItems = parsed.quotationItems as never[];
    if (Array.isArray(parsed.projects)) {
      db.projects.clear();
      for (const [k, v] of parsed.projects) db.projects.set(String(k), v as never);
    }
    if (Array.isArray(parsed.projectMilestones)) db.projectMilestones = parsed.projectMilestones as never[];
    if (Array.isArray(parsed.projectFiles)) db.projectFiles = parsed.projectFiles as never[];
    if (Array.isArray(parsed.bills)) {
      db.bills.clear();
      for (const [k, v] of parsed.bills) db.bills.set(String(k), v as never);
    }
    if (Array.isArray(parsed.billItems)) db.billItems = parsed.billItems as never[];
    if (Array.isArray(parsed.payments)) {
      db.payments.clear();
      for (const [k, v] of parsed.payments) db.payments.set(Number(k), v as never);
    }
    if (Array.isArray(parsed.paymentReminders)) {
      db.paymentReminders.clear();
      for (const [k, v] of parsed.paymentReminders) db.paymentReminders.set(Number(k), v as never);
    }
    if (parsed.seq && typeof parsed.seq === "object") {
      Object.assign(db.seq, parsed.seq);
    }

    db.uploadedBlobs.clear();
    if (Array.isArray(parsed.blobs)) {
      const blobsDir = getBlobsDir();
      for (const [key, meta] of parsed.blobs) {
        if (!meta?.file) continue;
        const safeName = path.basename(meta.file);
        const fullPath = path.join(blobsDir, safeName);
        if (!fs.existsSync(fullPath)) continue;
        db.uploadedBlobs.set(String(key), {
          buffer: fs.readFileSync(fullPath),
          mimetype: meta.mimetype || "application/octet-stream",
          originalname: meta.originalname || safeName,
        });
      }
    }
  } catch (err) {
    console.error("Failed to load local offline database snapshot:", err);
  }
}

export function persistLocalDb(): void {
  ensureDirs();
  const blobsDir = getBlobsDir();
  const activeBlobFiles = new Set<string>();
  const blobsMeta: Array<[string, StoredBlobMeta]> = [];

  for (const [key, blob] of db.uploadedBlobs.entries()) {
    const file = blobFilename(key);
    activeBlobFiles.add(file);
    const fullPath = path.join(blobsDir, file);
    if (!fs.existsSync(fullPath) || fs.statSync(fullPath).size !== blob.buffer.length) {
      const tmp = `${fullPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, blob.buffer);
      fs.renameSync(tmp, fullPath);
    }
    blobsMeta.push([
      key,
      {
        file,
        mimetype: blob.mimetype,
        originalname: blob.originalname,
      },
    ]);
  }

  // Clean up removed blob files
  try {
    for (const entry of fs.readdirSync(blobsDir)) {
      if (entry.endsWith(".bin") && !activeBlobFiles.has(entry)) {
        fs.unlinkSync(path.join(blobsDir, entry));
      }
    }
  } catch {
    // non-fatal
  }

  const snapshot: LocalSnapshotFile = {
    version: 1,
    saved_at: new Date().toISOString(),
    systemConfig: Array.from(db.systemConfig.entries()),
    accounts: Array.from(db.accounts.entries()),
    activityLog: db.activityLog,
    defaultSpecs: db.defaultSpecs,
    defaultPricing: db.defaultPricing,
    users: Array.from(db.users.entries()),
    quotations: Array.from(db.quotations.entries()),
    quotationSpecs: db.quotationSpecs,
    quotationItems: db.quotationItems,
    projects: Array.from(db.projects.entries()),
    projectMilestones: db.projectMilestones,
    projectFiles: db.projectFiles,
    bills: Array.from(db.bills.entries()),
    billItems: db.billItems,
    payments: Array.from(db.payments.entries()),
    paymentReminders: Array.from(db.paymentReminders.entries()),
    blobs: blobsMeta,
    seq: { ...db.seq },
  };

  atomicWriteJson(getSnapshotPath(), snapshot);
}

export function localDbSyncMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.path.startsWith("/static/") || req.path === "/favicon.ico") {
    next();
    return;
  }

  try {
    ensureLocalDbHydrated();
  } catch (error) {
    res.status(500).send(error instanceof Error ? error.message : "Local storage unavailable.");
    return;
  }

  const isMutating = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method.toUpperCase());
  if (!isMutating) {
    next();
    return;
  }

  let flushed = false;
  const runFlush = () => {
    if (flushed) return;
    flushed = true;
    try {
      persistLocalDb();
    } catch (err) {
      console.error("Failed persisting local database changes:", err);
    }
  };

  const origSave = req.session.save.bind(req.session);
  req.session.save = function (cb?: (err?: unknown) => void) {
    runFlush();
    return origSave(cb);
  };

  const origRedirect = res.redirect.bind(res) as (...args: unknown[]) => void;
  res.redirect = function (...args: unknown[]) {
    runFlush();
    return origRedirect(...args);
  } as Response["redirect"];

  const origJson = res.json.bind(res);
  res.json = function (body: unknown) {
    runFlush();
    return origJson(body);
  };

  res.on("finish", runFlush);
  next();
}

interface StoredSession {
  sess: session.SessionData;
  expire: number;
}

export class LocalSessionStore extends session.Store {
  private cache = new Map<string, StoredSession>();
  private loaded = false;

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    const p = getSessionsPath();
    if (!fs.existsSync(p)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, StoredSession>;
      const now = Date.now();
      for (const [sid, entry] of Object.entries(raw || {})) {
        if (entry && entry.sess && (!entry.expire || entry.expire > now)) {
          this.cache.set(sid, entry);
        }
      }
    } catch {
      this.cache.clear();
    }
  }

  private flush(): void {
    try {
      const obj: Record<string, StoredSession> = {};
      const now = Date.now();
      for (const [sid, entry] of this.cache.entries()) {
        if (!entry.expire || entry.expire > now) {
          obj[sid] = entry;
        }
      }
      atomicWriteJson(getSessionsPath(), obj);
    } catch {
      // non-fatal
    }
  }

  get(sid: string, callback: (err?: unknown, session?: session.SessionData | null) => void): void {
    this.ensureLoaded();
    const entry = this.cache.get(sid);
    if (!entry) return callback(null, null);
    if (entry.expire && entry.expire < Date.now()) {
      this.cache.delete(sid);
      this.flush();
      return callback(null, null);
    }
    return callback(null, entry.sess);
  }

  set(sid: string, sess: session.SessionData, callback?: (err?: unknown) => void): void {
    this.ensureLoaded();
    const maxAge = typeof sess.cookie?.maxAge === "number" ? sess.cookie.maxAge : DEFAULT_TTL_MS;
    this.cache.set(sid, { sess, expire: Date.now() + maxAge });
    this.flush();
    callback?.();
  }

  destroy(sid: string, callback?: (err?: unknown) => void): void {
    this.ensureLoaded();
    this.cache.delete(sid);
    this.flush();
    callback?.();
  }

  touch(sid: string, sess: session.SessionData, callback?: (err?: unknown) => void): void {
    this.ensureLoaded();
    const existing = this.cache.get(sid);
    if (existing) {
      const maxAge = typeof sess.cookie?.maxAge === "number" ? sess.cookie.maxAge : DEFAULT_TTL_MS;
      existing.expire = Date.now() + maxAge;
      this.flush();
    }
    callback?.();
  }
}
