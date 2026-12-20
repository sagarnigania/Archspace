import { Router } from "express";
import { db } from "../store.js";
import { getFinancialReportRows, statusBadge, summarizeReport } from "../helpers.js";
import { currentRole, getEffectivePermissions, getSession } from "../middleware.js";
import { buildNotificationsForUser, dismissAllNotificationsForUser } from "../notifications.js";

const router = Router();

router.get("/api/notifications", (req, res) => {
  const sess = getSession(req);
  const isAdmin = currentRole(req) === "admin";
  const perms = getEffectivePermissions(req);
  const data = buildNotificationsForUser({ isAdmin, perms, accountId: sess.account_id });
  return res.json(data);
});

router.post("/api/notifications/clear", (req, res) => {
  if (req.get("X-Requested-With") !== "fetch") {
    return res.status(403).json({ ok: false, error: "Invalid request header." });
  }
  const sess = getSession(req);
  const isAdmin = currentRole(req) === "admin";
  const perms = getEffectivePermissions(req);
  const data = dismissAllNotificationsForUser({ isAdmin, perms, accountId: sess.account_id });
  return res.json({ ok: true, ...data });
});

function formatDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function defaultRange(): [string, string] {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth() - 12, 1);
  return [formatDate(start), formatDate(today)];
}

router.get("/", (req, res) => {
  let quick = String(req.query.range || "");
  let dateFrom = String(req.query.date_from || "");
  let dateTo = String(req.query.date_to || "");

  const today = new Date();
  if (quick && quick !== "custom") {
    dateTo = formatDate(today);
    if (quick === "7d") {
      const d = new Date(today);
      d.setDate(d.getDate() - 7);
      dateFrom = formatDate(d);
    } else if (quick === "30d") {
      const d = new Date(today);
      d.setDate(d.getDate() - 30);
      dateFrom = formatDate(d);
    } else if (quick === "90d") {
      const d = new Date(today);
      d.setDate(d.getDate() - 90);
      dateFrom = formatDate(d);
    } else if (quick === "ytd") {
      dateFrom = formatDate(new Date(today.getFullYear(), 0, 1));
    } else if (quick === "12m") {
      dateFrom = formatDate(new Date(today.getFullYear(), today.getMonth() - 12, 1));
    } else if (quick === "all") {
      dateFrom = "2000-01-01";
      dateTo = "9999-12-31";
    }
  } else if (!dateFrom && !dateTo) {
    [dateFrom, dateTo] = defaultRange();
    quick = "12m";
  }

  if (!dateFrom) dateFrom = "2000-01-01";
  if (!dateTo) dateTo = "9999-12-31";

  const periodStart = dateFrom;
  const periodEnd = dateTo;

  const totalClients = db.users.size;
  const quotes = Array.from(db.quotations.values());
  const totalQuotes = quotes.length;
  const acceptedQuotes = quotes.filter((q) => q.status === "accepted").length;
  const conversionRate = totalQuotes ? (acceptedQuotes / totalQuotes) * 100 : 0;

  const projectStatusCounts: Record<string, number> = {};
  for (const p of db.projects.values()) {
    projectStatusCounts[p.status] = (projectStatusCounts[p.status] || 0) + 1;
  }
  const totalProjects = db.projects.size;
  const activeProjects = ["planning", "design", "approval", "execution"].reduce(
    (s, k) => s + (projectStatusCounts[k] || 0),
    0
  );

  const allPayments = Array.from(db.payments.values());
  const totalRevenue = allPayments.reduce((s, p) => s + p.amount, 0);

  const allBills = Array.from(db.bills.values());
  const totalOutstanding = allBills
    .filter((b) => b.status !== "cancelled")
    .reduce((s, b) => s + (b.total_amount - b.amount_paid), 0);

  const periodRevenue = allPayments
    .filter((p) => p.payment_date >= periodStart && p.payment_date <= periodEnd)
    .reduce((s, p) => s + p.amount, 0);
  const periodQuotes = quotes.filter((q) => q.quote_date >= periodStart && q.quote_date <= periodEnd).length;
  const periodBills = allBills.filter((b) => b.bill_date >= periodStart && b.bill_date <= periodEnd).length;
  const periodNewClients = Array.from(db.users.values()).filter((u) => {
    const d = u.created_at.slice(0, 10);
    return d >= periodStart && d <= periodEnd;
  }).length;

  // Monthly revenue
  const monthlyMap = new Map<string, number>();
  for (const p of allPayments) {
    if (p.payment_date >= periodStart && p.payment_date <= periodEnd) {
      const ym = p.payment_date.slice(0, 7);
      monthlyMap.set(ym, (monthlyMap.get(ym) || 0) + p.amount);
    }
  }

  let monthsSorted: string[] = [];
  if (quick === "all" && monthlyMap.size > 0) {
    monthsSorted = Array.from(monthlyMap.keys()).sort();
  } else {
    const startDt = new Date(periodStart.slice(0, 7) + "-01T00:00:00");
    const endDt = new Date(periodEnd.slice(0, 7) + "-01T00:00:00");
    const cur = Number.isNaN(startDt.getTime())
      ? new Date(today.getFullYear(), today.getMonth() - 12, 1)
      : startDt;
    const end = Number.isNaN(endDt.getTime()) ? new Date(today.getFullYear(), today.getMonth(), 1) : endDt;
    let guard = 0;
    const cursor = new Date(cur.getFullYear(), cur.getMonth(), 1);
    while (cursor <= end && guard < 24) {
      const ym = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`;
      monthsSorted.push(ym);
      cursor.setMonth(cursor.getMonth() + 1);
      guard += 1;
    }
  }

  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthLabels = monthsSorted.map((ym) => {
    const [yr, m] = ym.split("-");
    return `${monthNames[Number(m) - 1] || m} ${yr.slice(-2)}`;
  });
  const monthValues = monthsSorted.map((ym) => Math.round((monthlyMap.get(ym) || 0) * 100) / 100);
  const monthlyAverage = monthValues.length
    ? Math.round((monthValues.reduce((a, b) => a + b, 0) / monthValues.length) * 100) / 100
    : 0;

  // Yearly revenue
  const yearlyMap = new Map<string, number>();
  for (const p of allPayments) {
    const yr = p.payment_date.slice(0, 4);
    yearlyMap.set(yr, (yearlyMap.get(yr) || 0) + p.amount);
  }
  const yearLabels = Array.from(yearlyMap.keys()).sort();
  const yearValues = yearLabels.map((yr) => Math.round((yearlyMap.get(yr) || 0) * 100) / 100);

  // Quotation funnel
  const qStatusMap = new Map<string, number>();
  for (const q of quotes) {
    qStatusMap.set(q.status, (qStatusMap.get(q.status) || 0) + 1);
  }
  const quoteStatusLabels = Array.from(qStatusMap.keys()).map((s) => s.charAt(0).toUpperCase() + s.slice(1));
  const quoteStatusValues = Array.from(qStatusMap.values());

  // Bill status breakdown
  const bStatusMap = new Map<string, number>();
  for (const b of allBills) {
    bStatusMap.set(b.status, (bStatusMap.get(b.status) || 0) + 1);
  }
  const billStatusLabels = Array.from(bStatusMap.keys()).map((s) => s.charAt(0).toUpperCase() + s.slice(1));
  const billStatusValues = Array.from(bStatusMap.values());

  // Payment methods
  const methodMap = new Map<string, number>();
  for (const p of allPayments) {
    if (p.payment_date >= periodStart && p.payment_date <= periodEnd) {
      const m = (p.method || "").trim() || "Unspecified";
      methodMap.set(m, (methodMap.get(m) || 0) + p.amount);
    }
  }
  const methodSorted = Array.from(methodMap.entries()).sort((a, b) => b[1] - a[1]);
  const methodLabels = methodSorted.map(([m]) => m);
  const methodValues = methodSorted.map(([, v]) => Math.round(v * 100) / 100);

  const overdueBills = allBills
    .filter((b) => b.status === "overdue")
    .sort((a, b) => String(a.due_date || "").localeCompare(String(b.due_date || "")))
    .slice(0, 8)
    .map((b) => {
      const u = db.users.get(b.user_id);
      return {
        ...b,
        first_name: u?.first_name || "",
        last_name: u?.last_name || "",
        balance: b.total_amount - b.amount_paid,
      };
    });

  // Top clients
  const revByUser = new Map<string, number>();
  for (const p of allPayments) {
    const bill = db.bills.get(p.bill_id);
    if (bill) {
      revByUser.set(bill.user_id, (revByUser.get(bill.user_id) || 0) + p.amount);
    }
  }
  const topClients = Array.from(revByUser.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([uid, rev]) => {
      const u = db.users.get(uid);
      return {
        user_id: uid,
        first_name: u?.first_name || "",
        last_name: u?.last_name || "",
        revenue: rev,
      };
    });

  const recentQuotes = [...quotes]
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 5)
    .map((q) => ({ ...q, badge: statusBadge("quote", q.status) }));

  const recentProjects = Array.from(db.projects.values())
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, 5)
    .map((p) => {
      const u = db.users.get(p.user_id);
      return {
        ...p,
        first_name: u?.first_name || "",
        last_name: u?.last_name || "",
        badge: statusBadge("project", p.status),
      };
    });

  const recentBills = [...allBills]
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, 5)
    .map((b) => {
      const u = db.users.get(b.user_id);
      return {
        ...b,
        first_name: u?.first_name || "",
        last_name: u?.last_name || "",
        badge: statusBadge("bill", b.status),
        balance: b.total_amount - b.amount_paid,
      };
    });

  const projectCollections = Array.from(db.projects.values())
    .filter((p) => p.status !== "cancelled")
    .map((p) => {
      const u = db.users.get(p.user_id);
      const pBills = allBills.filter((b) => b.project_id === p.project_id && b.status !== "cancelled");
      const billed = pBills.reduce((s, b) => s + b.total_amount, 0);
      const collected = pBills.reduce((s, b) => s + b.amount_paid, 0);
      return {
        project_id: p.project_id,
        title: p.title,
        status: p.status,
        budget: p.budget,
        first_name: u?.first_name || "",
        last_name: u?.last_name || "",
        billed,
        collected,
        pending: billed - collected,
      };
    })
    .sort((a, b) => b.pending - a.pending)
    .slice(0, 10);

  const todayStrVal = formatDate(today);
  const upcomingReminders = Array.from(db.paymentReminders.values())
    .filter((r) => r.status === "pending")
    .sort((a, b) => a.due_date.localeCompare(b.due_date))
    .slice(0, 10)
    .map((r) => {
      const b = db.bills.get(r.bill_id);
      const u = b ? db.users.get(b.user_id) : undefined;
      return {
        ...r,
        first_name: u?.first_name || "",
        last_name: u?.last_name || "",
        user_id: u?.user_id || "",
        is_overdue: r.due_date < todayStrVal,
      };
    });

  const projectStatusDisplay: Record<string, string> = {
    planning: "Planning",
    design: "Design",
    approval: "Approval Pending",
    execution: "Execution",
    on_hold: "On Hold",
    completed: "Completed",
    cancelled: "Cancelled",
  };
  const projectChartLabels = Object.keys(projectStatusCounts).map((k) => projectStatusDisplay[k] || k);
  const projectChartValues = Object.values(projectStatusCounts);

  const rangeLabels: Record<string, string> = {
    "7d": "Last 7 Days",
    "30d": "Last 30 Days",
    "90d": "Last 90 Days",
    ytd: "Year to Date",
    "12m": "Last 12 Months",
    all: "All Time",
  };
  const periodLabel = rangeLabels[quick] || `${dateFrom} → ${dateTo}`;

  let gstSummary = null;
  if (currentRole(req) === "admin") {
    const gstRows = getFinancialReportRows(periodStart, periodEnd);
    gstSummary = summarizeReport(gstRows);
  }

  const pendingApprovals = currentRole(req) === "admin"
    ? quotes
        .filter((q) => q.approval_status === "pending")
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
        .slice(0, 6)
    : [];

  const overdueRemindersCount = Array.from(db.paymentReminders.values()).filter(
    (r) => r.status === "pending" && r.due_date < todayStrVal
  ).length;
  const dueTodayRemindersCount = Array.from(db.paymentReminders.values()).filter(
    (r) => r.status === "pending" && r.due_date === todayStrVal
  ).length;
  const pendingRemindersCount = Array.from(db.paymentReminders.values()).filter(
    (r) => r.status === "pending"
  ).length;

  const greetingHour = today.getHours();
  const greetingText =
    greetingHour < 12 ? "Good morning" : greetingHour < 17 ? "Good afternoon" : "Good evening";
  const todayLabel = today.toLocaleDateString("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  res.render("dashboard", {
    active_tab: "dashboard",
    greeting_text: greetingText,
    today_label: todayLabel,
    pending_approvals: pendingApprovals,
    overdue_reminders_count: overdueRemindersCount,
    due_today_reminders_count: dueTodayRemindersCount,
    pending_reminders_count: pendingRemindersCount,
    total_clients: totalClients,
    total_quotes: totalQuotes,
    accepted_quotes: acceptedQuotes,
    conversion_rate: conversionRate,
    total_projects: totalProjects,
    active_projects: activeProjects,
    project_chart_labels: projectChartLabels,
    project_chart_values: projectChartValues,
    total_revenue: totalRevenue,
    total_outstanding: totalOutstanding,
    overdue_bills: overdueBills,
    top_clients: topClients,
    month_labels: monthLabels,
    month_values: monthValues,
    monthly_average: monthlyAverage,
    year_labels: yearLabels,
    year_values: yearValues,
    quote_status_labels: quoteStatusLabels,
    quote_status_values: quoteStatusValues,
    bill_status_labels: billStatusLabels,
    bill_status_values: billStatusValues,
    method_labels: methodLabels,
    method_values: methodValues,
    recent_quotes: recentQuotes,
    recent_projects: recentProjects,
    recent_bills: recentBills,
    project_collections: projectCollections,
    upcoming_reminders: upcomingReminders,
    quick,
    date_from: dateFrom !== "2000-01-01" ? dateFrom : "",
    date_to: dateTo !== "9999-12-31" ? dateTo : "",
    period_label: periodLabel,
    period_revenue: periodRevenue,
    period_quotes: periodQuotes,
    period_bills: periodBills,
    period_new_clients: periodNewClients,
    gst_summary: gstSummary,
    gst_date_from: periodStart,
    gst_date_to: periodEnd,
  });
});

export default router;
