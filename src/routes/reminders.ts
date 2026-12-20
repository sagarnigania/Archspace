import { Router } from "express";
import { db, nowIso } from "../store.js";
import { addDays, addFlash, fmtMoney, logActivity, todayStr, toFloat } from "../helpers.js";
import { hasModuleAccess, requireModule } from "../middleware.js";
import { buildQueryHref, paginate } from "../pagination.js";

const router = Router();

router.get("/", requireModule("reminders", "read"), (req, res) => {
  const statusFilter = String(req.query.status || "pending");
  const searchQ = String(req.query.q || "").trim();
  const qLower = searchQ.toLowerCase();
  const sortMode = String(req.query.sort || "due_asc");
  const today = todayStr();
  const weekAhead = addDays(today, 7);

  const enriched = Array.from(db.paymentReminders.values()).map((r) => {
    const bill = db.bills.get(r.bill_id);
    const client = bill ? db.users.get(bill.user_id) : undefined;
    const isOverdue = r.status === "pending" && r.due_date < today;
    const isToday = r.status === "pending" && r.due_date === today;
    const isSoon = r.status === "pending" && r.due_date > today && r.due_date <= weekAhead;
    return {
      ...r,
      bill_status: bill?.status || "",
      bill_balance: bill ? Math.max(0, bill.total_amount - bill.amount_paid) : 0,
      user_id: client?.user_id || bill?.user_id || "",
      first_name: client?.first_name || "",
      last_name: client?.last_name || "",
      client_name: client ? `${client.first_name} ${client.last_name}`.trim() : r.bill_id,
      mobile: client?.mobile || "",
      email: client?.email || "",
      is_overdue: isOverdue,
      is_today: isToday,
      is_soon: isSoon,
    };
  });

  const kpis = {
    overdue_count: enriched.filter((r) => r.is_overdue).length,
    overdue_amount: enriched.filter((r) => r.is_overdue).reduce((s, r) => s + r.amount, 0),
    today_count: enriched.filter((r) => r.is_today).length,
    soon_count: enriched.filter((r) => r.is_soon).length,
    pending_count: enriched.filter((r) => r.status === "pending").length,
    pending_amount: enriched.filter((r) => r.status === "pending").reduce((s, r) => s + r.amount, 0),
    received_count: enriched.filter((r) => r.status === "received").length,
    cancelled_count: enriched.filter((r) => r.status === "cancelled").length,
    all_count: enriched.length,
  };

  let filtered = [...enriched];
  if (statusFilter === "overdue") filtered = filtered.filter((r) => r.is_overdue);
  else if (statusFilter === "today") filtered = filtered.filter((r) => r.is_today);
  else if (statusFilter === "upcoming") filtered = filtered.filter((r) => r.status === "pending" && r.due_date >= today);
  else if (statusFilter === "week") filtered = filtered.filter((r) => r.status === "pending" && r.due_date <= weekAhead);
  else if (statusFilter === "pending") filtered = filtered.filter((r) => r.status === "pending");
  else if (statusFilter === "received") filtered = filtered.filter((r) => r.status === "received");
  else if (statusFilter === "cancelled") filtered = filtered.filter((r) => r.status === "cancelled");

  if (qLower) {
    filtered = filtered.filter((r) =>
      `${r.client_name} ${r.bill_id} ${r.note || ""} ${r.mobile || ""}`.toLowerCase().includes(qLower)
    );
  }

  if (sortMode === "due_desc") filtered.sort((a, b) => b.due_date.localeCompare(a.due_date));
  else if (sortMode === "amount_high") filtered.sort((a, b) => b.amount - a.amount);
  else if (sortMode === "updated") filtered.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  else filtered.sort((a, b) => a.due_date.localeCompare(b.due_date));

  const pagination = paginate(filtered, req.query.page, req.query.per_page, 15);
  const queryParams = {
    status: statusFilter,
    q: searchQ,
    sort: sortMode !== "due_asc" ? sortMode : "",
    per_page: pagination.per_page,
  };

  // Open bills for quick "Schedule Reminder" modal
  const openBills = hasModuleAccess(req, "reminders", "write")
    ? Array.from(db.bills.values())
        .filter((b) => b.status !== "cancelled" && b.status !== "paid" && b.total_amount - b.amount_paid > 0.01)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((b) => {
          const u = db.users.get(b.user_id);
          return {
            bill_id: b.bill_id,
            client_name: u ? `${u.first_name} ${u.last_name}`.trim() : b.user_id,
            balance: Math.max(0, Math.round((b.total_amount - b.amount_paid) * 100) / 100),
            due_date: b.due_date || today,
          };
        })
    : [];

  res.render("reminders/list", {
    active_tab: "reminders",
    reminders_list: pagination.items,
    pagination,
    kpis,
    open_bills: openBills,
    status_filter: statusFilter,
    search_q: searchQ,
    sort_mode: sortMode,
    today_date: today,
    page_href: (overrides: Record<string, string | number | null | undefined>) =>
      buildQueryHref("/reminders", queryParams, overrides),
  });
});

router.post("/create", requireModule("reminders", "write"), (req, res) => {
  const billId = String(req.body.bill_id || "").trim();
  const bill = db.bills.get(billId);
  if (!bill) {
    addFlash(req, "error", "Please select a valid bill for the reminder.");
    return res.redirect("/reminders");
  }
  const amount = toFloat(req.body.amount, 0);
  const dueDate = String(req.body.due_date || "").trim();
  const note = String(req.body.note || "").trim();
  if (amount <= 0 || !dueDate) {
    addFlash(req, "error", "Enter a valid installment amount and due date.");
    return res.redirect("/reminders");
  }
  const now = nowIso();
  const id = db.seq.reminder++;
  db.paymentReminders.set(id, {
    id,
    bill_id: billId,
    amount,
    due_date: dueDate,
    note,
    status: "pending",
    created_at: now,
    updated_at: now,
  });
  logActivity(req, "create", "reminder", String(id), `Scheduled payment reminder of ₹${fmtMoney(amount)} for ${billId}.`);
  addFlash(req, "success", `Payment reminder scheduled for ${billId} (due ${dueDate}).`);
  return res.redirect("/reminders");
});

export default router;
