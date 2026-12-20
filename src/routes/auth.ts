import { Router } from "express";
import bcrypt from "bcryptjs";
import { db, nowIso } from "../store.js";
import { addFlash, logActivity, verifyPassword } from "../helpers.js";
import { currentAccountId, getSession } from "../middleware.js";

const router = Router();

router.get("/login", (req, res) => {
  const sess = getSession(req);
  if (sess.logged_in) {
    return res.redirect("/");
  }
  return res.render("login");
});

router.post("/login", (req, res) => {
  const username = String(req.body.username || "").trim();
  const password = String(req.body.password || "");

  let found = null;
  for (const acc of db.accounts.values()) {
    if (acc.username === username) {
      found = acc;
      break;
    }
  }

  if (found && found.status === "disabled") {
    addFlash(req, "error", "This account has been disabled. Contact your administrator.");
    return req.session.save(() => res.redirect("/login"));
  }

  if (found && verifyPassword(password, found.password_hash)) {
    const sess = getSession(req);
    sess.logged_in = true;
    sess.account_id = found.account_id;
    sess.username = found.username;
    sess.full_name = found.full_name;
    sess.role = found.role;

    found.last_login_at = nowIso();
    logActivity(req, "login", "account", found.account_id, `${found.username} signed in.`);
    addFlash(req, "success", `Welcome back, ${found.full_name}.`);
    const rawNext = typeof req.query.next === "string" ? req.query.next : "/";
    const nextUrl = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/";
    return req.session.save(() => res.redirect(nextUrl));
  }

  addFlash(req, "error", "Incorrect username or password.");
  return req.session.save(() => res.redirect("/login"));
});

router.all("/logout", (req, res) => {
  const sess = getSession(req);
  if (sess.logged_in) {
    logActivity(req, "logout", "account", currentAccountId(req), `${sess.username || ""} signed out.`);
  }
  sess.logged_in = false;
  delete sess.account_id;
  delete sess.username;
  delete sess.full_name;
  delete sess.role;
  addFlash(req, "success", "You have been signed out.");
  return req.session.save(() => res.redirect("/login"));
});

router.post("/settings/credentials", (req, res) => {
  const sess = getSession(req);
  if (!sess.logged_in || !sess.account_id) {
    return res.redirect("/login");
  }

  const account = db.accounts.get(sess.account_id);
  const newUsername = String(req.body.new_username || "").trim();
  const currentPassword = String(req.body.current_password || "");
  const newPassword = String(req.body.new_password || "");
  const confirmPassword = String(req.body.confirm_password || "");

  if (!account || !verifyPassword(currentPassword, account.password_hash)) {
    addFlash(req, "error", "Current password is incorrect. Login credentials were not changed.");
    return res.redirect("/admin/account");
  }

  if (newPassword) {
    if (newPassword !== confirmPassword) {
      addFlash(req, "error", "New password and confirmation do not match.");
      return res.redirect("/admin/account");
    }
    if (newPassword.length < 6) {
      addFlash(req, "error", "New password should be at least 6 characters.");
      return res.redirect("/admin/account");
    }
    account.password_hash = bcrypt.hashSync(newPassword, 10);
    account.updated_at = nowIso();
  }

  if (newUsername && newUsername !== account.username) {
    for (const other of db.accounts.values()) {
      if (other.username === newUsername && other.account_id !== account.account_id) {
        addFlash(req, "error", "That username is already taken.");
        return res.redirect("/admin/account");
      }
    }
    account.username = newUsername;
    account.updated_at = nowIso();
    sess.username = newUsername;
  }

  logActivity(req, "update", "account", account.account_id, "Updated own login credentials.");
  addFlash(req, "success", "Login credentials updated.");
  return res.redirect("/admin/account");
});

export default router;
