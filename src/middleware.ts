import type { Request, Response, NextFunction } from "express";
import { db, getConfigObject } from "./store.js";
import { addFlash, isEmailConfigured, isWhatsappConfigured } from "./helpers.js";
import {
  checkLevel,
  firstAllowedPath,
  getAccountPermissions,
  type PermissionMap,
  type RbacModule,
} from "./rbac.js";
import { buildNotificationsForUser } from "./notifications.js";

export interface SessionData {
  logged_in?: boolean;
  account_id?: string;
  username?: string;
  full_name?: string;
  role?: "admin" | "editor" | "viewer";
  flashes?: Array<{ category: string; message: string }>;
  lastRestoreSummary?: unknown;
  clientFormState?: {
    mode: "create" | "update";
    user_id?: string;
    values: Record<string, string>;
    errors: Record<string, string>;
  };
}

export function getSession(req: Request): SessionData {
  return req.session as unknown as SessionData;
}

export function currentRole(req: Request): "admin" | "editor" | "viewer" {
  return getSession(req).role || "viewer";
}

export function currentAccountId(req: Request): string | null {
  return getSession(req).account_id || null;
}

export function currentUsername(req: Request): string | null {
  return getSession(req).username || null;
}

export function getEffectivePermissions(req: Request): PermissionMap {
  return getAccountPermissions(currentAccountId(req), currentRole(req));
}

export function hasModuleAccess(req: Request, mod: RbacModule, level: "read" | "write" = "read"): boolean {
  if (currentRole(req) === "admin") return true;
  const perms = getEffectivePermissions(req);
  return checkLevel(perms[mod], level);
}

function wantsJson(req: Request): boolean {
  const path = req.originalUrl || req.path || "";
  return (
    path.includes("/api/") ||
    path.includes("/preview") ||
    (req.get("Accept") || "").includes("application/json")
  );
}

export function requireLogin(req: Request, res: Response, next: NextFunction) {
  if (
    req.path === "/login" ||
    req.path === "/favicon.ico" ||
    req.path.startsWith("/static/")
  ) {
    return next();
  }
  const sess = getSession(req);
  if (!sess.logged_in) {
    return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl || "/")}`);
  }
  return next();
}

export function injectLocals(req: Request, res: Response, next: NextFunction) {
  const sess = getSession(req);
  const role = sess.role || "viewer";
  const isAdmin = role === "admin";
  const perms = getAccountPermissions(sess.account_id || null, role);
  const config = getConfigObject();
  const flashes = sess.flashes || [];
  sess.flashes = [];

  const notifSummary = sess.logged_in
    ? buildNotificationsForUser({ isAdmin, perms, accountId: sess.account_id })
    : {
        alerts: [],
        activity: [],
        alert_count: 0,
        overdue_reminder_count: 0,
        pending_reminder_count: 0,
        latest_activity_ts: "",
      };

  res.locals.session = sess;
  res.locals.flashes = flashes;
  res.locals.hide_financials_default = db.systemConfig.get("hide_financials_default") === "1";
  res.locals.theme_default = db.systemConfig.get("theme_default") || "system";
  res.locals.current_role = role;
  res.locals.is_admin = isAdmin;
  res.locals.is_editor = role === "editor";
  res.locals.is_viewer = role === "viewer";
  res.locals.perms = perms;
  res.locals.canRead = (mod: RbacModule) => isAdmin || checkLevel(perms[mod], "read");
  res.locals.canWrite = (mod: RbacModule) => isAdmin || checkLevel(perms[mod], "write");
  res.locals.can_write = isAdmin || Object.values(perms).some((lvl) => lvl === "write");
  res.locals.email_enabled = isEmailConfigured(config);
  res.locals.whatsapp_enabled = isWhatsappConfigured(config);
  res.locals.notif_count = notifSummary.alert_count;
  res.locals.overdue_reminder_count = notifSummary.overdue_reminder_count;
  res.locals.pending_reminder_count = notifSummary.pending_reminder_count;
  res.locals.active_tab = "";
  res.locals.settings_tab = "";
  next();
}

export function adminOnly(req: Request, res: Response, next: NextFunction) {
  if (currentRole(req) !== "admin") {
    if (wantsJson(req)) {
      return res.status(403).json({ error: "Administrator access required." });
    }
    addFlash(req, "error", "You don't have permission to do that.");
    return res.redirect(firstAllowedPath(currentRole(req), getEffectivePermissions(req)));
  }
  return next();
}

export function blockViewer(req: Request, res: Response, next: NextFunction) {
  const role = currentRole(req);
  if (role !== "admin" && role !== "editor") {
    if (wantsJson(req)) {
      return res.status(403).json({ error: "Read-only access." });
    }
    addFlash(req, "error", "You don't have permission to do that.");
    return res.redirect(req.get("Referrer") || firstAllowedPath(role, getEffectivePermissions(req)));
  }
  return next();
}

export function requireModule(mod: RbacModule, level: "read" | "write" = "read") {
  return (req: Request, res: Response, next: NextFunction) => {
    if (hasModuleAccess(req, mod, level)) {
      return next();
    }
    const label = level === "write" ? `edit access to ${mod}` : `access to ${mod}`;
    if (wantsJson(req)) {
      return res.status(403).json({ error: `You don't have ${label}.` });
    }
    addFlash(req, "error", `You don't have ${label}. Contact an administrator if you need permission.`);
    const fallback =
      level === "write" && hasModuleAccess(req, mod, "read")
        ? req.get("Referrer") || firstAllowedPath(currentRole(req), getEffectivePermissions(req))
        : firstAllowedPath(currentRole(req), getEffectivePermissions(req));
    return res.redirect(fallback);
  };
}

