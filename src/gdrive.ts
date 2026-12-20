import fs from "node:fs";
import path from "node:path";
import type { Request } from "express";
import { db } from "./store.js";

export const DRIVE_SCOPES = ["https://www.googleapis.com/auth/drive.file"] as const;
export const DRIVE_FOLDER_NAME = "ArchSpace Backups";

const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
const MAX_BACKUP_BYTES = 200 * 1024 * 1024; // 200 MB safety ceiling

export interface DriveFolderInfo {
  id: string;
  name: string;
  webViewLink?: string;
}

export interface DriveBackupFile {
  id: string;
  name: string;
  size: number;
  createdTime: string;
  modifiedTime?: string;
  webViewLink?: string;
  mimeType?: string;
}

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId: string;
}

export class DriveApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "DriveApiError";
    this.status = status;
  }
}

export function loadFirebaseWebConfig(): FirebaseWebConfig | null {
  try {
    const cfgPath = path.resolve(process.cwd(), "firebase-applet-config.json");
    if (!fs.existsSync(cfgPath)) return null;
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf-8")) as Record<string, unknown>;
    const apiKey = String(raw.apiKey || "").trim();
    const authDomain = String(raw.authDomain || "").trim();
    const projectId = String(raw.projectId || "").trim();
    const appId = String(raw.appId || "").trim();
    if (!apiKey || !authDomain || !projectId || !appId) return null;
    return {
      apiKey,
      authDomain,
      projectId,
      storageBucket: String(raw.storageBucket || "").trim() || undefined,
      messagingSenderId: String(raw.messagingSenderId || "").trim() || undefined,
      appId,
    };
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.get("Authorization") || req.get("authorization") || "";
  const match = header.match(/^Bearer\s+([A-Za-z0-9._~+/=-]{16,4096})$/);
  return match ? match[1] : null;
}

export function isValidDriveId(id: string): boolean {
  return /^[A-Za-z0-9_-]{5,128}$/.test(id);
}

export function getDriveScheduleSettings(config: Record<string, string>) {
  const rawInterval = String(config.drive_auto_backup_interval || "daily").toLowerCase();
  const interval: "daily" | "weekly" | "monthly" =
    rawInterval === "weekly" || rawInterval === "monthly" ? rawInterval : "daily";
  const rawKeep = Number.parseInt(String(config.drive_backup_keep_count || "0"), 10);
  const keepCount = Number.isFinite(rawKeep) && rawKeep > 0 ? Math.min(rawKeep, 100) : 0;
  const enabled = config.drive_auto_backup_enabled === "1";
  const lastBackupAt = String(config.drive_last_backup_at || "").trim() || null;
  const lastBackupFileId = String(config.drive_last_backup_file_id || "").trim() || null;
  const lastBackupFileName = String(config.drive_last_backup_file_name || "").trim() || null;
  const lastBackupSize = Number.parseInt(String(config.drive_last_backup_size || "0"), 10) || 0;
  const lastBackupMode = config.drive_last_backup_mode === "auto" ? "auto" : "manual";
  const folderId = String(config.drive_backup_folder_id || "").trim() || null;

  return {
    enabled,
    interval,
    keepCount,
    lastBackupAt,
    lastBackupFileId,
    lastBackupFileName,
    lastBackupSize,
    lastBackupMode,
    folderId,
  };
}

export function isAutoBackupDue(config: Record<string, string>): boolean {
  const s = getDriveScheduleSettings(config);
  if (!s.enabled) return false;
  if (!s.lastBackupAt) return true;
  const lastMs = Date.parse(s.lastBackupAt);
  if (!Number.isFinite(lastMs)) return true;
  const intervalMs =
    s.interval === "weekly"
      ? 7 * 24 * 60 * 60 * 1000
      : s.interval === "monthly"
      ? 30 * 24 * 60 * 60 * 1000
      : 24 * 60 * 60 * 1000;
  return Date.now() - lastMs >= intervalMs;
}

async function parseGoogleErrorMessage(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `Google Drive error (${res.status})`;
    try {
      const json = JSON.parse(text) as { error?: { message?: string } | string };
      if (typeof json.error === "string") return json.error;
      if (json.error?.message) return json.error.message;
    } catch {
      // Non-JSON response
    }
    return `Google Drive error (${res.status})`;
  } catch {
    return `Google Drive error (${res.status})`;
  }
}

async function driveJsonFetch<T>(url: string, token: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || undefined);
  headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    const msg = await parseGoogleErrorMessage(res);
    throw new DriveApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function findExistingBackupFolder(token: string): Promise<DriveFolderInfo | null> {
  const cachedId = String(db.systemConfig.get("drive_backup_folder_id") || "").trim();
  if (cachedId && isValidDriveId(cachedId)) {
    try {
      const meta = await driveJsonFetch<{
        id: string;
        name: string;
        mimeType?: string;
        trashed?: boolean;
        webViewLink?: string;
      }>(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(cachedId)}?fields=id,name,mimeType,trashed,webViewLink`,
        token
      );
      if (meta && !meta.trashed && meta.mimeType === "application/vnd.google-apps.folder") {
        return { id: meta.id, name: meta.name, webViewLink: meta.webViewLink };
      }
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 401) throw err;
      // Cached folder missing or inaccessible under current account — fall through to search.
    }
  }

  const q = `name = '${escapeDriveQueryValue(DRIVE_FOLDER_NAME)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const list = await driveJsonFetch<{ files?: Array<{ id: string; name: string; webViewLink?: string }> }>(
    `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&pageSize=5&fields=files(id,name,webViewLink)`,
    token
  );
  const found = list.files?.[0];
  if (found && isValidDriveId(found.id)) {
    db.systemConfig.set("drive_backup_folder_id", found.id);
    return { id: found.id, name: found.name, webViewLink: found.webViewLink };
  }
  return null;
}

export async function findOrCreateBackupFolder(token: string): Promise<DriveFolderInfo> {
  const existing = await findExistingBackupFolder(token);
  if (existing) return existing;

  const created = await driveJsonFetch<{ id: string; name: string; webViewLink?: string }>(
    `${DRIVE_API_BASE}/files?fields=id,name,webViewLink`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({
        name: DRIVE_FOLDER_NAME,
        mimeType: "application/vnd.google-apps.folder",
        description: "Automatic and manual workspace backups created by ArchSpace.",
      }),
    }
  );
  if (!created?.id || !isValidDriveId(created.id)) {
    throw new DriveApiError(502, "Google Drive did not return a valid folder ID.");
  }
  db.systemConfig.set("drive_backup_folder_id", created.id);
  return { id: created.id, name: created.name, webViewLink: created.webViewLink };
}

export async function listDriveBackups(token: string): Promise<{
  folder: DriveFolderInfo | null;
  files: DriveBackupFile[];
}> {
  const folder = await findExistingBackupFolder(token);
  if (!folder) return { folder: null, files: [] };

  const q = `'${escapeDriveQueryValue(folder.id)}' in parents and trashed = false`;
  const data = await driveJsonFetch<{
    files?: Array<{
      id: string;
      name: string;
      size?: string;
      createdTime?: string;
      modifiedTime?: string;
      webViewLink?: string;
      mimeType?: string;
    }>;
  }>(
    `${DRIVE_API_BASE}/files?q=${encodeURIComponent(q)}&orderBy=createdTime%20desc&pageSize=50&fields=files(id,name,size,createdTime,modifiedTime,webViewLink,mimeType)`,
    token
  );

  const files: DriveBackupFile[] = (data.files || [])
    .filter((f) => f && isValidDriveId(f.id) && (f.name?.toLowerCase().endsWith(".zip") || f.mimeType === "application/zip"))
    .map((f) => ({
      id: f.id,
      name: String(f.name || "backup.zip"),
      size: Number.parseInt(String(f.size || "0"), 10) || 0,
      createdTime: String(f.createdTime || f.modifiedTime || ""),
      modifiedTime: f.modifiedTime ? String(f.modifiedTime) : undefined,
      webViewLink: f.webViewLink ? String(f.webViewLink) : undefined,
      mimeType: f.mimeType ? String(f.mimeType) : undefined,
    }));

  return { folder, files };
}

export async function uploadBackupZipToDrive(
  token: string,
  zipBuffer: Buffer,
  fileName: string
): Promise<{ folder: DriveFolderInfo; file: DriveBackupFile }> {
  const folder = await findOrCreateBackupFolder(token);
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "archspace_backup.zip";

  // Resumable upload handles both small and large .zip archives cleanly
  const initRes = await fetch(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,name,size,createdTime,modifiedTime,webViewLink,mimeType`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": "application/zip",
        "X-Upload-Content-Length": String(zipBuffer.length),
      },
      body: JSON.stringify({
        name: safeName,
        parents: [folder.id],
        mimeType: "application/zip",
        description: "ArchSpace studio workspace backup archive (.zip)",
      }),
    }
  );
  if (!initRes.ok) {
    throw new DriveApiError(initRes.status, await parseGoogleErrorMessage(initRes));
  }
  const uploadUrl = initRes.headers.get("location") || "";
  if (!uploadUrl.startsWith("https://www.googleapis.com/")) {
    throw new DriveApiError(502, "Google Drive returned an invalid upload session URL.");
  }

  const uploadRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/zip",
      "Content-Length": String(zipBuffer.length),
    },
    body: new Uint8Array(zipBuffer),
  });
  if (!uploadRes.ok) {
    throw new DriveApiError(uploadRes.status, await parseGoogleErrorMessage(uploadRes));
  }
  const created = (await uploadRes.json()) as {
    id: string;
    name: string;
    size?: string;
    createdTime?: string;
    modifiedTime?: string;
    webViewLink?: string;
    mimeType?: string;
  };
  if (!created?.id || !isValidDriveId(created.id)) {
    throw new DriveApiError(502, "Google Drive upload completed without a valid file ID.");
  }

  const file: DriveBackupFile = {
    id: created.id,
    name: String(created.name || safeName),
    size: Number.parseInt(String(created.size || zipBuffer.length), 10) || zipBuffer.length,
    createdTime: String(created.createdTime || new Date().toISOString()),
    modifiedTime: created.modifiedTime ? String(created.modifiedTime) : undefined,
    webViewLink: created.webViewLink ? String(created.webViewLink) : undefined,
    mimeType: created.mimeType || "application/zip",
  };
  return { folder, file };
}

export async function downloadDriveBackup(
  token: string,
  fileId: string
): Promise<{ buffer: Buffer; name: string }> {
  if (!isValidDriveId(fileId)) {
    throw new DriveApiError(400, "Invalid Google Drive file ID.");
  }
  const meta = await driveJsonFetch<{
    id: string;
    name?: string;
    size?: string;
    trashed?: boolean;
    mimeType?: string;
  }>(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,name,size,trashed,mimeType`,
    token
  );
  if (meta.trashed) {
    throw new DriveApiError(404, "This backup file is in the Google Drive trash.");
  }
  const declaredSize = Number.parseInt(String(meta.size || "0"), 10) || 0;
  if (declaredSize > MAX_BACKUP_BYTES) {
    throw new DriveApiError(413, "Backup file exceeds the 200 MB restore limit.");
  }

  const dlRes = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  if (!dlRes.ok) {
    throw new DriveApiError(dlRes.status, await parseGoogleErrorMessage(dlRes));
  }
  const ab = await dlRes.arrayBuffer();
  if (ab.byteLength > MAX_BACKUP_BYTES) {
    throw new DriveApiError(413, "Backup file exceeds the 200 MB restore limit.");
  }
  return {
    buffer: Buffer.from(ab),
    name: String(meta.name || "drive_backup.zip"),
  };
}

export async function deleteDriveBackup(token: string, fileId: string): Promise<void> {
  if (!isValidDriveId(fileId)) {
    throw new DriveApiError(400, "Invalid Google Drive file ID.");
  }
  const res = await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok && res.status !== 204) {
    throw new DriveApiError(res.status, await parseGoogleErrorMessage(res));
  }
}

export async function pruneOldDriveBackups(token: string, keepCount: number): Promise<number> {
  if (!keepCount || keepCount <= 0) return 0;
  const { files } = await listDriveBackups(token);
  if (files.length <= keepCount) return 0;
  const toDelete = files.slice(keepCount);
  let deleted = 0;
  for (const f of toDelete) {
    try {
      await deleteDriveBackup(token, f.id);
      deleted++;
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 401) throw err;
    }
  }
  return deleted;
}
