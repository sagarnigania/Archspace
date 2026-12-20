import { db } from "./store.js";
import { addDays, fmtMoney, todayStr } from "./helpers.js";
import { checkLevel, type PermissionMap } from "./rbac.js";

export interface NotificationItem {
  id: string;
  kind: "reminder_overdue" | "reminder_due" | "bill_overdue" | "approval_pending" | "activity";
  severity: "danger" | "warning" | "info" | "neutral";
  title: string;
  subtitle: string;
  href: string;
  timestamp: string;
  is_alert: boolean;
}

const MAX_DISMISSED_IDS = 400;

interface DismissedNotifState {
  ids: string[];
}

function dismissedConfigKey(accountId?: number | string | null): string | null {
  if (accountId === undefined || accountId === null || accountId === "") return null;
  const clean = String(accountId).replace(/[^A-Za-z0-9_-]/g, "");
  return clean ? `notif_dismissed:${clean}` : null;
}

function loadDismissedIds(accountId?: number | string | null): Set<string> {
  const key = dismissedConfigKey(accountId);
  if (!key) return new Set();
  const raw = db.systemConfig.get(key);
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as Partial<DismissedNotifState>;
    if (Array.isArray(parsed.ids)) {
      return new Set(parsed.ids.map((id) => String(id)).filter(Boolean));
    }
  } catch {
    // Corrupted preference entry — reset safely
  }
  return new Set();
}

function saveDismissedIds(accountId: number | string | null | undefined, ids: Set<string>): void {
  const key = dismissedConfigKey(accountId);
  if (!key) return;
  const list = Array.from(ids).slice(-MAX_DISMISSED_IDS);
  db.systemConfig.set(key, JSON.stringify({ ids: list }));
}

export function buildNotificationsForUser(opts: {
  isAdmin: boolean;
  perms: PermissionMap;
  accountId?: number | string | null;
}): {
  alerts: NotificationItem[];
  activity: NotificationItem[];
  alert_count: number;
  overdue_reminder_count: number;
  pending_reminder_count: number;
  latest_activity_ts: string;
} {
  const { isAdmin, perms, accountId } = opts;
  const dismissed = loadDismissedIds(accountId);
  const today = todayStr();
  const soonCutoff = addDays(today, 3);
  const alerts: NotificationItem[] = [];

  const canReminders = isAdmin || checkLevel(perms.reminders, "read");
  const canBills = isAdmin || checkLevel(perms.bills, "read");
  const canQuotes = isAdmin || checkLevel(perms.quotations, "read");
  const canProjects = isAdmin || checkLevel(perms.projects, "read");
  const canClients = isAdmin || checkLevel(perms.clients, "read");

  let overdueReminderCount = 0;
  let pendingReminderCount = 0;

  if (canReminders) {
    const reminders = Array.from(db.paymentReminders.values())
      .filter((r) => r.status === "pending")
      .sort((a, b) => a.due_date.localeCompare(b.due_date));
    pendingReminderCount = reminders.length;
    for (const r of reminders) {
      const bill = db.bills.get(r.bill_id);
      const client = bill ? db.users.get(bill.user_id) : undefined;
      const clientLabel = client ? `${client.first_name} ${client.last_name}`.trim() : r.bill_id;
      const href = canBills ? `/bills/${r.bill_id}` : `/reminders?status=pending`;
      if (r.due_date < today) {
        overdueReminderCount++;
        alerts.push({
          id: `rem-ov-${r.id}`,
          kind: "reminder_overdue",
          severity: "danger",
          title: `Overdue reminder · ₹${fmtMoney(r.amount)}`,
          subtitle: `${clientLabel} · Due ${r.due_date}${r.note ? ` · ${r.note}` : ""}`,
          href,
          timestamp: r.due_date,
          is_alert: true,
        });
      } else if (r.due_date <= soonCutoff) {
        const dueLabel = r.due_date === today ? "Due today" : `Due ${r.due_date}`;
        alerts.push({
          id: `rem-due-${r.id}`,
          kind: "reminder_due",
          severity: "warning",
          title: `${dueLabel} · ₹${fmtMoney(r.amount)}`,
          subtitle: `${clientLabel} · ${r.bill_id}${r.note ? ` · ${r.note}` : ""}`,
          href,
          timestamp: r.due_date,
          is_alert: true,
        });
      }
    }
  }

  if (canBills) {
    const overdueBills = Array.from(db.bills.values())
      .filter((b) => b.status === "overdue")
      .sort((a, b) => String(a.due_date || "").localeCompare(String(b.due_date || "")))
      .slice(0, 8);
    for (const b of overdueBills) {
      const u = db.users.get(b.user_id);
      const clientLabel = u ? `${u.first_name} ${u.last_name}`.trim() : b.user_id;
      const balance = Math.max(0, b.total_amount - b.amount_paid);
      alerts.push({
        id: `bill-ov-${b.bill_id}`,
        kind: "bill_overdue",
        severity: "danger",
        title: `Overdue bill ${b.bill_id}`,
        subtitle: `${clientLabel} · Balance ₹${fmtMoney(balance)}${b.due_date ? ` · Due ${b.due_date}` : ""}`,
        href: `/bills/${b.bill_id}`,
        timestamp: b.due_date || b.updated_at,
        is_alert: true,
      });
    }
  }

  if (isAdmin) {
    const pendingApprovals = Array.from(db.quotations.values())
      .filter((q) => q.approval_status === "pending")
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    for (const q of pendingApprovals) {
      alerts.push({
        id: `q-app-${q.quote_id}`,
        kind: "approval_pending",
        severity: "info",
        title: `Approval requested · ${q.quote_id}`,
        subtitle: `${q.client_name}${q.sent_requested_by ? ` · by ${q.sent_requested_by}` : ""}`,
        href: `/quotations/${q.quote_id}`,
        timestamp: q.updated_at,
        is_alert: true,
      });
    }
  }

  const activity: NotificationItem[] = [];
  for (const log of db.activityLog) {
    if (activity.length >= 12) break;
    const et = (log.entity_type || "").toLowerCase();
    if (!isAdmin) {
      if ((et === "client") && !canClients) continue;
      if ((et === "quotation") && !canQuotes) continue;
      if ((et === "project" || et === "project_file") && !canProjects) continue;
      if ((et === "bill" || et === "payment") && !canBills) continue;
      if ((et === "reminder") && !canReminders) continue;
      if (["account", "config", "backup", "report"].includes(et)) continue;
    }

    let href = "/";
    if (et === "client" && log.entity_id) href = `/users/${log.entity_id}`;
    else if (et === "quotation" && log.entity_id) href = `/quotations/${log.entity_id}`;
    else if (et === "project" && log.entity_id) href = `/projects/${log.entity_id}`;
    else if (et === "bill" && log.entity_id) href = `/bills/${log.entity_id}`;
    else if (et === "reminder") href = `/reminders`;
    else if (et === "report") href = `/reports/financial`;
    else if (et === "account" && isAdmin) href = `/team`;
    else if (isAdmin) href = `/team/activity`;

    activity.push({
      id: `act-${log.id}`,
      kind: "activity",
      severity: "neutral",
      title: log.description || `${log.action} ${log.entity_type || ""}`.trim(),
      subtitle: `${log.username || "System"} · ${log.created_at}`,
      href,
      timestamp: log.created_at,
      is_alert: false,
    });
  }

  const unreadAlerts = alerts.filter((a) => !dismissed.has(a.id));
  const unreadActivity = activity.filter((a) => !dismissed.has(a.id));

  return {
    alerts: unreadAlerts.slice(0, 20),
    activity: unreadActivity,
    alert_count: unreadAlerts.length,
    overdue_reminder_count: overdueReminderCount,
    pending_reminder_count: pendingReminderCount,
    latest_activity_ts: unreadActivity[0]?.timestamp || "",
  };
}

export function dismissAllNotificationsForUser(opts: {
  isAdmin: boolean;
  perms: PermissionMap;
  accountId?: number | string | null;
}): {
  alerts: NotificationItem[];
  activity: NotificationItem[];
  alert_count: number;
  overdue_reminder_count: number;
  pending_reminder_count: number;
  latest_activity_ts: string;
} {
  const current = buildNotificationsForUser(opts);
  const dismissed = loadDismissedIds(opts.accountId);
  // Capture every currently visible alert & activity ID so none reappear on reload
  for (const a of current.alerts) dismissed.add(a.id);
  for (const act of current.activity) dismissed.add(act.id);

  // Also capture any matching alerts beyond the 20-item display slice
  const today = todayStr();
  const soonCutoff = addDays(today, 3);
  const canReminders = opts.isAdmin || checkLevel(opts.perms.reminders, "read");
  const canBills = opts.isAdmin || checkLevel(opts.perms.bills, "read");
  if (canReminders) {
    for (const r of db.paymentReminders.values()) {
      if (r.status === "pending") {
        if (r.due_date < today) dismissed.add(`rem-ov-${r.id}`);
        else if (r.due_date <= soonCutoff) dismissed.add(`rem-due-${r.id}`);
      }
    }
  }
  if (canBills) {
    for (const b of db.bills.values()) {
      if (b.status === "overdue") dismissed.add(`bill-ov-${b.bill_id}`);
    }
  }
  if (opts.isAdmin) {
    for (const q of db.quotations.values()) {
      if (q.approval_status === "pending") dismissed.add(`q-app-${q.quote_id}`);
    }
  }

  saveDismissedIds(opts.accountId, dismissed);
  return buildNotificationsForUser(opts);
}
