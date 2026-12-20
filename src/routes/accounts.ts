import { Router } from "express";
import bcrypt from "bcryptjs";
import { ACCOUNT_ROLES, db, nextAccountId, nowIso, type AccountRole } from "../store.js";
import { addFlash, logActivity } from "../helpers.js";
import { adminOnly, currentAccountId } from "../middleware.js";
import {
  deleteAccountPermissions,
  deriveBaseRoleFromPermissions,
  detectPresetKey,
  getAccountPermissions,
  parsePermissionsFromBody,
  RBAC_MODULES,
  ROLE_PRESETS,
  setAccountPermissions,
  summarizePermissions,
} from "../rbac.js";

const router = Router();

const ROLE_LABELS: Record<string, string> = {
  admin: "Admin",
  editor: "Team Member (Read/Write)",
  viewer: "Viewer (Read-Only)",
};

router.get("/", adminOnly, (_req, res) => {
  const accountsList = Array.from(db.accounts.values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((a) => {
      const perms = getAccountPermissions(a.account_id, a.role);
      const summary = summarizePermissions(a.role, perms);
      const presetKey = detectPresetKey(a.role, perms);
      return {
        ...a,
        role_label: ROLE_LABELS[a.role] || a.role,
        perms,
        perm_summary: summary,
        preset_key: presetKey,
      };
    });

  res.render("accounts/list", {
    active_tab: "accounts",
    accounts_list: accountsList,
    role_labels: ROLE_LABELS,
    roles: ACCOUNT_ROLES,
    rbac_modules: RBAC_MODULES,
    role_presets: ROLE_PRESETS,
  });
});

router.post("/create", adminOnly, (req, res) => {
  const fullName = String(req.body.full_name || "").trim();
  const username = String(req.body.username || "").trim();
  const email = String(req.body.email || "").trim();
  const password = String(req.body.password || "");
  const presetKey = String(req.body.preset || "").trim();
  let role = String(req.body.role || "editor") as AccountRole;
  if (presetKey === "admin") role = "admin";
  else if (presetKey === "viewer") role = "viewer";
  else if (!ACCOUNT_ROLES.includes(role)) role = "editor";

  if (!fullName || !username || !password) {
    addFlash(req, "error", "Full name, username and password are required.");
    return res.redirect("/team");
  }
  if (password.length < 6) {
    addFlash(req, "error", "Password should be at least 6 characters.");
    return res.redirect("/team");
  }

  for (const acc of db.accounts.values()) {
    if (acc.username.toLowerCase() === username.toLowerCase()) {
      addFlash(req, "error", "That username is already taken.");
      return res.redirect("/team");
    }
  }

  const perms = parsePermissionsFromBody(req.body as Record<string, unknown>, role);
  if (role !== "admin") {
    role = deriveBaseRoleFromPermissions(perms);
  }

  const now = nowIso();
  const aid = nextAccountId();
  db.accounts.set(aid, {
    account_id: aid,
    full_name: fullName,
    username,
    email,
    password_hash: bcrypt.hashSync(password, 10),
    role,
    status: "active",
    created_by: currentAccountId(req),
    last_login_at: null,
    created_at: now,
    updated_at: now,
  });
  setAccountPermissions(aid, role, perms);

  const summary = summarizePermissions(role, perms);
  logActivity(req, "create", "account", aid, `Created account '${username}' (${summary.label}).`);
  addFlash(req, "success", `Account '${username}' created with ${summary.label} permissions.`);
  return res.redirect("/team");
});

router.post("/:aid/permissions", adminOnly, (req, res) => {
  const aid = String(req.params.aid);
  const account = db.accounts.get(aid);
  if (!account) {
    addFlash(req, "error", "Account not found.");
    return res.redirect("/team");
  }
  const presetKey = String(req.body.preset || "").trim();
  const isSelf = aid === currentAccountId(req);
  let targetRole: AccountRole = presetKey === "admin" ? "admin" : account.role === "admin" && presetKey !== "" ? "editor" : account.role;

  if (isSelf && targetRole !== "admin") {
    addFlash(req, "error", "You can't remove your own admin access.");
    return res.redirect("/team");
  }

  if (targetRole !== "admin") {
    const remainingAdmins = Array.from(db.accounts.values()).filter(
      (a) => a.role === "admin" && a.account_id !== aid
    ).length;
    if (account.role === "admin" && remainingAdmins === 0) {
      addFlash(req, "error", "Cannot downgrade the last remaining admin account.");
      return res.redirect("/team");
    }
  }

  const perms = parsePermissionsFromBody(req.body as Record<string, unknown>, targetRole);
  if (targetRole !== "admin") {
    targetRole = deriveBaseRoleFromPermissions(perms);
  }
  account.role = targetRole;
  account.updated_at = nowIso();
  setAccountPermissions(aid, targetRole, perms);

  const summary = summarizePermissions(targetRole, perms);
  logActivity(req, "update", "account", aid, `Updated permissions for '${account.username}' to ${summary.label}.`);
  addFlash(req, "success", `Permissions updated for '${account.username}' (${summary.label}).`);
  return res.redirect("/team");
});

router.post("/:aid/role", adminOnly, (req, res) => {
  const aid = String(req.params.aid);
  const newRole = String(req.body.role || "") as AccountRole;
  if (!ACCOUNT_ROLES.includes(newRole)) {
    addFlash(req, "error", "Invalid role.");
    return res.redirect("/team");
  }
  if (aid === currentAccountId(req) && newRole !== "admin") {
    addFlash(req, "error", "You can't remove your own admin access.");
    return res.redirect("/team");
  }
  const account = db.accounts.get(aid);
  if (!account) {
    addFlash(req, "error", "Account not found.");
    return res.redirect("/team");
  }
  account.role = newRole;
  account.updated_at = nowIso();
  if (newRole === "admin") {
    deleteAccountPermissions(aid);
  } else {
    setAccountPermissions(aid, newRole, parsePermissionsFromBody({ preset: newRole }, newRole));
  }

  logActivity(req, "update", "account", aid, `Changed role of '${account.username}' to ${ROLE_LABELS[newRole]}.`);
  addFlash(req, "success", `Role updated to ${ROLE_LABELS[newRole]}.`);
  return res.redirect("/team");
});

router.post("/:aid/reset-password", adminOnly, (req, res) => {
  const aid = String(req.params.aid);
  const newPassword = String(req.body.new_password || "");
  if (newPassword.length < 6) {
    addFlash(req, "error", "New password should be at least 6 characters.");
    return res.redirect("/team");
  }
  const account = db.accounts.get(aid);
  if (!account) {
    addFlash(req, "error", "Account not found.");
    return res.redirect("/team");
  }
  account.password_hash = bcrypt.hashSync(newPassword, 10);
  account.updated_at = nowIso();
  logActivity(req, "reset_password", "account", aid, `Reset password for '${account.username}'.`);
  addFlash(req, "success", `Password reset for '${account.username}'.`);
  return res.redirect("/team");
});

router.post("/:aid/toggle-status", adminOnly, (req, res) => {
  const aid = String(req.params.aid);
  if (aid === currentAccountId(req)) {
    addFlash(req, "error", "You can't disable your own account.");
    return res.redirect("/team");
  }
  const account = db.accounts.get(aid);
  if (!account) {
    addFlash(req, "error", "Account not found.");
    return res.redirect("/team");
  }
  const newStatus = account.status === "active" ? "disabled" : "active";
  account.status = newStatus;
  account.updated_at = nowIso();

  logActivity(
    req,
    newStatus === "disabled" ? "disable" : "enable",
    "account",
    aid,
    `${newStatus === "disabled" ? "Disabled" : "Enabled"} account '${account.username}'.`
  );
  addFlash(req, "success", `Account '${account.username}' is now ${newStatus}.`);
  return res.redirect("/team");
});

router.post("/:aid/delete", adminOnly, (req, res) => {
  const aid = String(req.params.aid);
  if (aid === currentAccountId(req)) {
    addFlash(req, "error", "You can't delete your own account.");
    return res.redirect("/team");
  }
  const account = db.accounts.get(aid);
  if (!account) {
    addFlash(req, "error", "Account not found.");
    return res.redirect("/team");
  }
  const remainingAdmins = Array.from(db.accounts.values()).filter(
    (a) => a.role === "admin" && a.account_id !== aid
  ).length;
  if (account.role === "admin" && remainingAdmins === 0) {
    addFlash(req, "error", "Cannot delete the last remaining admin account.");
    return res.redirect("/team");
  }
  db.accounts.delete(aid);
  deleteAccountPermissions(aid);
  logActivity(req, "delete", "account", aid, `Deleted account '${account.username}'.`);
  addFlash(req, "success", `Account '${account.username}' deleted.`);
  return res.redirect("/team");
});

router.get("/activity", adminOnly, (req, res) => {
  const actionFilter = String(req.query.action || "");
  const usernameFilter = String(req.query.username || "").trim();
  const limit = Math.min(Number(req.query.limit || 200) || 200, 1000);

  let logs = [...db.activityLog];
  if (actionFilter) logs = logs.filter((l) => l.action === actionFilter);
  if (usernameFilter) {
    const uLow = usernameFilter.toLowerCase();
    logs = logs.filter((l) => (l.username || "").toLowerCase().includes(uLow));
  }
  const distinctActions = Array.from(new Set(db.activityLog.map((l) => l.action))).sort();

  res.render("accounts/activity_log", {
    active_tab: "accounts",
    logs: logs.slice(0, limit),
    action_filter: actionFilter,
    username_filter: usernameFilter,
    distinct_actions: distinctActions,
    limit,
  });
});

export default router;
