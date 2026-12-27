import { Router } from "express";
import multer from "multer";
import { db, DRAWING_CATEGORIES, getConfigObject, nextInvoiceId, nowIso, type Bill } from "../store.js";
import {
  addFlash,
  allowedDrawingFilename,
  fmtFilesize,
  logActivity,
  PROJECT_STATUS_LABELS,
  statusBadge,
  todayStr,
} from "../helpers.js";
import { adminOnly, hasModuleAccess, requireModule } from "../middleware.js";
import { sendEmailWithConfig, sendWhatsappWithConfig } from "../comms.js";
import { buildQueryHref, DATE_RANGE_OPTIONS, paginate, resolveDateRangeWindow } from "../pagination.js";
import { getClientSiteMeta } from "../client_meta.js";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

router.use((req, res, next) => {
  const needed = req.method === "GET" ? "read" : "write";
  if (req.method === "GET" && req.path.includes("/email/preview")) {
    return requireModule("projects", "write")(req, res, next);
  }
  if (req.method === "GET" && req.path.includes("/whatsapp/preview")) {
    return requireModule("projects", "write")(req, res, next);
  }
  if (!hasModuleAccess(req, "projects", needed)) {
    return requireModule("projects", needed)(req, res, next);
  }
  return next();
});

function projectFinancials(pid: string) {
  const project = db.projects.get(pid);
  if (!project) return null;
  const bills = Array.from(db.bills.values()).filter((b) => b.project_id === pid);
  const quotedAmount = project.budget || 0;
  const totalReceived = bills.filter((b) => b.status !== "cancelled").reduce((s, b) => s + b.amount_paid, 0);
  const alreadyInvoiced = bills.filter((b) => b.status !== "cancelled").reduce((s, b) => s + b.total_amount, 0);
  const finalBill = bills.find((b) => b.is_final && b.status !== "cancelled") || null;
  const outstanding = Math.round((quotedAmount - totalReceived) * 100) / 100;
  const canGenerateFinal =
    outstanding <= 0.005 &&
    alreadyInvoiced >= quotedAmount - 0.005 &&
    finalBill === null &&
    quotedAmount > 0;
  return { project, bills, quotedAmount, totalReceived, alreadyInvoiced, finalBill, outstanding, canGenerateFinal };
}

router.get("/", (req, res) => {
  const statusFilter = String(req.query.status || "");
  const dateRangeRaw = String(req.query.date_range || "");
  const sortMode = String(req.query.sort || "updated");
  const searchQ = String(req.query.q || "").trim();
  const qLower = searchQ.toLowerCase();
  const dateWin = resolveDateRangeWindow(dateRangeRaw);

  const allEnriched = Array.from(db.projects.values()).map((p) => {
    const u = db.users.get(p.user_id);
    return {
      ...p,
      first_name: u?.first_name || "",
      last_name: u?.last_name || "",
      mobile: u?.mobile || "",
      badge: statusBadge("project", p.status),
    };
  });

  const activeCount = allEnriched.filter((p) =>
    ["planning", "design", "approval", "execution"].includes(p.status)
  ).length;
  const completedCount = allEnriched.filter((p) => p.status === "completed").length;
  const holdCount = allEnriched.filter((p) => p.status === "on_hold").length;

  let projectsList = [...allEnriched];
  if (statusFilter === "active") {
    projectsList = projectsList.filter((p) => ["planning", "design", "approval", "execution"].includes(p.status));
  } else if (statusFilter) {
    projectsList = projectsList.filter((p) => p.status === statusFilter);
  }
  if (dateWin.from) projectsList = projectsList.filter((p) => (p.start_date || p.created_at.slice(0, 10)) >= dateWin.from);
  if (dateWin.to) projectsList = projectsList.filter((p) => (p.start_date || p.created_at.slice(0, 10)) <= dateWin.to);
  if (qLower) {
    projectsList = projectsList.filter((p) => {
      const u = db.users.get(p.user_id);
      const meta = getClientSiteMeta(p.user_id);
      return `${p.title} ${p.first_name} ${p.last_name} ${p.project_id} ${p.user_id} ${p.mobile} ${p.site_location || ""} ${u?.project_type || ""} ${meta.scope_of_work} ${meta.site_landmark} ${meta.rooms_spaces}`
        .toLowerCase()
        .includes(qLower);
    });
  }

  if (sortMode === "budget_high") projectsList.sort((a, b) => b.budget - a.budget);
  else if (sortMode === "progress") projectsList.sort((a, b) => b.progress_percent - a.progress_percent);
  else if (sortMode === "newest") projectsList.sort((a, b) => b.created_at.localeCompare(a.created_at));
  else projectsList.sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  const pagination = paginate(projectsList, req.query.page, req.query.per_page, 12);
  const queryParams = {
    q: searchQ,
    status: statusFilter,
    date_range: dateWin.key,
    sort: sortMode !== "updated" ? sortMode : "",
    per_page: pagination.per_page,
  };

  res.render("projects/list", {
    active_tab: "projects",
    projects_list: pagination.items,
    pagination,
    date_range_options: DATE_RANGE_OPTIONS,
    date_range: dateWin.key,
    sort_mode: sortMode,
    status_filter: statusFilter,
    status_options: PROJECT_STATUS_LABELS,
    total_count: allEnriched.length,
    active_count: activeCount,
    completed_count: completedCount,
    hold_count: holdCount,
    search_q: searchQ,
    page_href: (overrides: Record<string, string | number | null | undefined>) =>
      buildQueryHref("/projects", queryParams, overrides),
  });
});

router.post("/milestones/:mid/toggle", adminOnly, (req, res) => {
  const mid = Number(req.params.mid);
  const m = db.projectMilestones.find((row) => row.id === mid);
  if (!m) {
    addFlash(req, "error", "Milestone not found.");
    return res.redirect("/projects");
  }
  const newStatus = m.status !== "done" ? "done" : "pending";
  m.status = newStatus;
  m.completed_date = newStatus === "done" ? todayStr() : null;

  const projectRows = db.projectMilestones.filter((row) => row.project_id === m.project_id);
  const project = db.projects.get(m.project_id);
  if (project && projectRows.length) {
    const doneCount = projectRows.filter((row) => row.status === "done").length;
    project.progress_percent = Math.round((doneCount / projectRows.length) * 100);
    project.updated_at = nowIso();
  }
  return res.redirect(`/projects/${m.project_id}`);
});

router.get("/:pid", (req, res) => {
  const pid = req.params.pid;
  const fin = projectFinancials(pid);
  if (!fin) {
    addFlash(req, "error", "Project not found.");
    return res.redirect("/projects");
  }

  const { project, bills: rawBills, quotedAmount, totalReceived, alreadyInvoiced, finalBill, outstanding, canGenerateFinal } = fin;
  const user = db.users.get(project.user_id);
  const enrichedProject = {
    ...project,
    first_name: user?.first_name || "",
    last_name: user?.last_name || "",
    mobile: user?.mobile || "",
    email: user?.email || "",
    address: user?.address || "",
  };

  const milestones = db.projectMilestones
    .filter((m) => m.project_id === pid)
    .sort((a, b) => a.sort_order - b.sort_order);

  const bills = rawBills
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((b) => ({
      ...b,
      badge: statusBadge("bill", b.status),
      balance: b.total_amount - b.amount_paid,
    }));

  const progressBills = bills.filter((b) => b.status !== "cancelled" && !b.is_final);
  const paymentsBreakdown = progressBills.map((b, i) => ({
    label: `Payment ${i + 1}`,
    bill_id: b.bill_id,
    bill_date: b.bill_date,
    amount: b.total_amount,
    paid: b.amount_paid,
    balance: b.balance,
    status: b.status,
  }));

  const remainingToInvoice = Math.round((quotedAmount - alreadyInvoiced) * 100) / 100;
  const quote = project.quote_id ? db.quotations.get(project.quote_id) || null : null;

  const files = db.projectFiles
    .filter((f) => f.project_id === pid)
    .sort((a, b) => a.category.localeCompare(b.category) || b.uploaded_at.localeCompare(a.uploaded_at));
  const filesByCategory: Record<string, Array<Record<string, unknown>>> = {};
  for (const f of files) {
    if (!filesByCategory[f.category]) filesByCategory[f.category] = [];
    filesByCategory[f.category].push({ ...f, size_label: fmtFilesize(f.file_size) });
  }
  const allCategories = [...DRAWING_CATEGORIES];
  for (const cat of Object.keys(filesByCategory)) {
    if (!allCategories.includes(cat)) allCategories.push(cat);
  }

  const clientSiteMeta = getClientSiteMeta(project.user_id);
  const clientSiteDetails = {
    user_id: user?.user_id || project.user_id,
    project_type: user?.project_type || "",
    site_area: user?.site_area || "",
    site_location: project.site_location || user?.site_location || "",
    site_direction: user?.site_direction || "",
    has_site_photo: Boolean(user?.site_photo_path),
    ...clientSiteMeta,
  };
  const hasAnySiteDetail = Boolean(
    clientSiteDetails.project_type ||
      clientSiteDetails.site_area ||
      clientSiteDetails.site_location ||
      clientSiteDetails.site_direction ||
      clientSiteDetails.scope_of_work ||
      clientSiteDetails.plot_dimensions ||
      clientSiteDetails.floors_levels ||
      clientSiteDetails.road_width ||
      clientSiteDetails.property_status ||
      clientSiteDetails.existing_structure ||
      clientSiteDetails.parking_requirement ||
      clientSiteDetails.rooms_spaces ||
      clientSiteDetails.site_landmark ||
      clientSiteDetails.target_timeline ||
      clientSiteDetails.site_visit_status ||
      clientSiteDetails.has_site_photo
  );

  return res.render("projects/detail", {
    active_tab: "projects",
    project: enrichedProject,
    client_site: clientSiteDetails,
    has_site_details: hasAnySiteDetail,
    badge: statusBadge("project", project.status),
    milestones,
    bills,
    quote,
    status_options: PROJECT_STATUS_LABELS,
    total_billed: quotedAmount,
    total_paid: totalReceived,
    outstanding,
    quoted_amount: quotedAmount,
    payments_breakdown: paymentsBreakdown,
    total_received: totalReceived,
    remaining_to_invoice: remainingToInvoice,
    final_bill: finalBill,
    can_generate_final: canGenerateFinal,
    drawing_categories: allCategories,
    files_by_category: filesByCategory,
  });
});

router.post("/:pid/update", adminOnly, (req, res) => {
  const pid = String(req.params.pid);
  const project = db.projects.get(pid);
  if (!project) {
    addFlash(req, "error", "Project not found.");
    return res.redirect("/projects");
  }
  const status = String(req.body.status || project.status);
  let progress = parseInt(String(req.body.progress_percent || "0"), 10);
  if (Number.isNaN(progress)) progress = 0;
  progress = Math.max(0, Math.min(100, progress));
  if (status === "completed") progress = 100;

  project.status = status;
  project.progress_percent = progress;
  project.start_date = req.body.start_date ? String(req.body.start_date) : null;
  project.expected_end_date = req.body.expected_end_date ? String(req.body.expected_end_date) : null;
  project.actual_end_date = req.body.actual_end_date ? String(req.body.actual_end_date) : null;
  project.notes = String(req.body.notes || "");
  project.updated_at = nowIso();

  logActivity(req, "update", "project", pid, `Updated project status to ${status}.`);
  addFlash(req, "success", "Project updated.");
  return res.redirect(`/projects/${pid}`);
});

router.post("/:pid/milestones/add", adminOnly, (req, res) => {
  const pid = String(req.params.pid);
  const title = String(req.body.title || "").trim();
  const dueDate = req.body.due_date ? String(req.body.due_date) : null;
  if (!title) {
    addFlash(req, "error", "Milestone title is required.");
    return res.redirect(`/projects/${pid}`);
  }
  const existing = db.projectMilestones.filter((m) => m.project_id === pid);
  const maxOrder = existing.reduce((m, r) => Math.max(m, r.sort_order), -1);
  db.projectMilestones.push({
    id: db.seq.milestone++,
    project_id: pid,
    title,
    status: "pending",
    due_date: dueDate,
    completed_date: null,
    sort_order: maxOrder + 1,
  });
  addFlash(req, "success", "Milestone added.");
  return res.redirect(`/projects/${pid}`);
});

router.post("/:pid/delete", adminOnly, (req, res) => {
  const pid = String(req.params.pid);
  const hasBills = Array.from(db.bills.values()).some((b) => b.project_id === pid);
  if (hasBills) {
    addFlash(req, "error", "Cannot delete a project with linked bills.");
    return res.redirect(`/projects/${pid}`);
  }
  const proj = db.projects.get(pid);
  if (proj?.quote_id) {
    const q = db.quotations.get(proj.quote_id);
    if (q) q.converted_to_project = 0;
  }
  db.projects.delete(pid);
  db.projectMilestones = db.projectMilestones.filter((m) => m.project_id !== pid);
  db.projectFiles = db.projectFiles.filter((f) => f.project_id !== pid);
  logActivity(req, "delete", "project", pid, "Deleted project.");
  addFlash(req, "success", "Project deleted.");
  return res.redirect("/projects");
});

router.post("/:pid/files/upload", upload.array("files[]"), (req, res) => {
  const pid = String(req.params.pid);
  const project = db.projects.get(pid);
  if (!project) {
    addFlash(req, "error", "Project not found.");
    return res.redirect("/projects");
  }

  let category = String(req.body.category || "").trim();
  const customCategory = String(req.body.custom_category || "").trim();
  if (category === "__custom__") category = customCategory;
  if (!category) {
    addFlash(req, "error", "Please choose or name a drawing category.");
    return res.redirect(`/projects/${pid}`);
  }

  const files = (req.files as Express.Multer.File[]) || [];
  if (!files.length) {
    addFlash(req, "error", "Please choose at least one file to upload.");
    return res.redirect(`/projects/${pid}`);
  }

  let saved = 0;
  const rejected: string[] = [];
  for (const f of files) {
    if (!allowedDrawingFilename(f.originalname)) {
      rejected.push(f.originalname);
      continue;
    }
    const fid = db.seq.file++;
    const blobKey = `project_file:${fid}`;
    db.uploadedBlobs.set(blobKey, {
      buffer: f.buffer,
      mimetype: f.mimetype || "application/octet-stream",
      originalname: f.originalname,
    });
    db.projectFiles.push({
      id: fid,
      project_id: pid,
      category,
      original_filename: f.originalname,
      file_path: blobKey,
      file_size: f.size,
      uploaded_at: nowIso(),
    });
    saved++;
  }

  if (saved) {
    logActivity(req, "upload", "project", pid, `Uploaded ${saved} file(s) to '${category}'.`);
    addFlash(req, "success", `Uploaded ${saved} file(s) to '${category}'.`);
  }
  if (rejected.length) {
    addFlash(req, "warning", `Skipped unsupported file type(s): ${rejected.join(", ")}`);
  }
  return res.redirect(`/projects/${pid}`);
});

router.get("/:pid/files/:fid/download", (req, res) => {
  const fid = Number(req.params.fid);
  const f = db.projectFiles.find((r) => r.id === fid && r.project_id === req.params.pid);
  const blob = f ? db.uploadedBlobs.get(f.file_path) : undefined;
  if (!f || !blob) {
    addFlash(req, "error", "File not found.");
    return res.redirect(`/projects/${req.params.pid}`);
  }
  res.setHeader("Content-Type", blob.mimetype);
  res.setHeader("Content-Disposition", `attachment; filename="${f.original_filename}"`);
  return res.send(blob.buffer);
});

router.get("/:pid/files/:fid/view", (req, res) => {
  const fid = Number(req.params.fid);
  const f = db.projectFiles.find((r) => r.id === fid && r.project_id === req.params.pid);
  const blob = f ? db.uploadedBlobs.get(f.file_path) : undefined;
  if (!f || !blob) {
    addFlash(req, "error", "File not found.");
    return res.redirect(`/projects/${req.params.pid}`);
  }
  res.setHeader("Content-Type", blob.mimetype);
  return res.send(blob.buffer);
});

router.get("/:pid/files/:fid/email/preview", (req, res) => {
  const project = db.projects.get(req.params.pid);
  const f = db.projectFiles.find((r) => r.id === Number(req.params.fid) && r.project_id === req.params.pid);
  if (!project || !f) return res.status(404).json({ error: "File not found." });
  const u = db.users.get(project.user_id);
  const config = getConfigObject();
  return res.json({
    to: u?.email || "",
    cc: config.company_email || "",
    subject: `${f.original_filename} — Project ${project.project_id}`,
    message: `Dear ${u ? `${u.first_name} ${u.last_name}` : "Client"},\n\nPlease find attached '${f.original_filename}' (${f.category}) for project ${project.title}.`,
    attachment_note: `'${f.original_filename}' will be attached automatically.`,
  });
});

router.post("/:pid/files/:fid/email", async (req, res) => {
  const pid = String(req.params.pid);
  const fid = Number(req.params.fid);
  const project = db.projects.get(pid);
  const f = db.projectFiles.find((r) => r.id === fid && r.project_id === pid);
  const blob = f ? db.uploadedBlobs.get(f.file_path) : undefined;
  if (!project || !f || !blob) {
    addFlash(req, "error", "Project file not found.");
    return req.session.save(() => res.redirect(req.get("Referrer") || `/projects/${pid}`));
  }
  const u = db.users.get(project.user_id);
  const to = String(req.body.email || u?.email || "").trim();
  const cc = String(req.body.cc || "").trim();
  const subject = String(req.body.subject || "").trim() || `${f.original_filename} — Project ${project.project_id}`;
  const message =
    String(req.body.message || "").trim() ||
    `Dear ${u ? `${u.first_name} ${u.last_name}` : "Client"},\n\nPlease find attached '${f.original_filename}' (${f.category}) for project ${project.title}.`;
  try {
    await sendEmailWithConfig({
      to,
      cc: cc || undefined,
      subject,
      message,
      category: "project_file",
      refId: project.project_id,
      clientName: u ? `${u.first_name} ${u.last_name}`.trim() : undefined,
      attachments: [{ filename: f.original_filename, content: blob.buffer, contentType: blob.mimetype }],
    });
    logActivity(req, "email", "project_file", String(fid), `Emailed '${f.original_filename}' to ${to}.`);
    addFlash(req, "success", `File '${f.original_filename}' emailed to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `Email failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect(req.get("Referrer") || `/projects/${pid}`));
});

router.get("/:pid/files/:fid/whatsapp/preview", (req, res) => {
  const project = db.projects.get(req.params.pid);
  const f = db.projectFiles.find((r) => r.id === Number(req.params.fid) && r.project_id === req.params.pid);
  if (!project || !f) return res.status(404).json({ error: "File not found." });
  const u = db.users.get(project.user_id);
  return res.json({
    to: u?.mobile || "",
    message: `Hello ${u ? `${u.first_name} ${u.last_name}` : ""}, sharing '${f.original_filename}' for project ${project.project_id}.`,
    attachment_note: `'${f.original_filename}' will be sent as a WhatsApp document/image, if that file type is supported.`,
  });
});

router.post("/:pid/files/:fid/whatsapp", async (req, res) => {
  const pid = String(req.params.pid);
  const fid = Number(req.params.fid);
  const project = db.projects.get(pid);
  const f = db.projectFiles.find((r) => r.id === fid && r.project_id === pid);
  const blob = f ? db.uploadedBlobs.get(f.file_path) : undefined;
  if (!project || !f || !blob) {
    addFlash(req, "error", "Project file not found.");
    return req.session.save(() => res.redirect(req.get("Referrer") || `/projects/${pid}`));
  }
  const u = db.users.get(project.user_id);
  const to = String(req.body.number || u?.mobile || "").trim();
  const message =
    String(req.body.message || "").trim() ||
    `Sharing '${f.original_filename}' for project ${project.project_id}.`;
  try {
    await sendWhatsappWithConfig({
      to,
      message,
      attachment: { filename: f.original_filename, content: blob.buffer, mimeType: blob.mimetype },
    });
    logActivity(req, "whatsapp", "project_file", String(fid), `Sent '${f.original_filename}' via WhatsApp to ${to}.`);
    addFlash(req, "success", `File '${f.original_filename}' sent on WhatsApp to ${to}.`);
  } catch (err) {
    addFlash(req, "error", `WhatsApp send failed: ${(err as Error).message}`);
  }
  return req.session.save(() => res.redirect(req.get("Referrer") || `/projects/${pid}`));
});

router.post("/:pid/files/:fid/delete", adminOnly, (req, res) => {
  const fid = Number(req.params.fid);
  const idx = db.projectFiles.findIndex((r) => r.id === fid && r.project_id === req.params.pid);
  if (idx !== -1) {
    const row = db.projectFiles[idx];
    db.uploadedBlobs.delete(row.file_path);
    db.projectFiles.splice(idx, 1);
    logActivity(req, "delete", "project_file", String(fid), `Deleted file '${row.original_filename}' from project ${req.params.pid}.`);
  }
  addFlash(req, "success", "File deleted.");
  return res.redirect(`/projects/${req.params.pid}`);
});

router.get("/:pid/final-bill/review", (req, res) => {
  const pid = req.params.pid;
  const fin = projectFinancials(pid);
  if (!fin) {
    addFlash(req, "error", "Project not found.");
    return res.redirect("/projects");
  }
  if (fin.finalBill) {
    addFlash(req, "error", "A final GST bill has already been generated for this project.");
    return res.redirect(`/bills/${fin.finalBill.bill_id}`);
  }
  if (!fin.canGenerateFinal) {
    addFlash(req, "error", "The final GST bill can only be generated once the full quoted amount has been invoiced and received.");
    return res.redirect(`/projects/${pid}`);
  }

  const user = db.users.get(fin.project.user_id);
  const quote = fin.project.quote_id ? db.quotations.get(fin.project.quote_id) || null : null;
  const progressBills = fin.bills
    .filter((b) => b.status !== "cancelled" && !b.is_final)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  return res.render("projects/final_bill_review", {
    active_tab: "projects",
    project: {
      ...fin.project,
      first_name: user?.first_name || "",
      last_name: user?.last_name || "",
    },
    quote,
    quoted_amount: fin.quotedAmount,
    total_received: fin.totalReceived,
    progress_bills: progressBills,
  });
});

router.post("/:pid/final-bill/generate", (req, res) => {
  const pid = req.params.pid;
  const fin = projectFinancials(pid);
  if (!fin) {
    addFlash(req, "error", "Project not found.");
    return res.redirect("/projects");
  }
  if (fin.finalBill || !fin.canGenerateFinal) {
    addFlash(req, "error", "This project isn't eligible for a final GST bill right now.");
    return res.redirect(`/projects/${pid}`);
  }

  const quote = fin.project.quote_id ? db.quotations.get(fin.project.quote_id) || null : null;
  const gstRate = quote ? quote.gst_rate || 0 : 0;
  const subtotal = quote ? quote.subtotal || fin.quotedAmount : fin.quotedAmount;
  const gstAmount = quote ? quote.gst_amount || 0 : 0;

  const now = nowIso();
  const today = now.slice(0, 10);
  const billId = nextInvoiceId();

  const bill: Bill = {
    bill_id: billId,
    project_id: pid,
    quote_id: fin.project.quote_id,
    user_id: fin.project.user_id,
    bill_date: today,
    due_date: null,
    description: `Final GST Tax Invoice - Project ${pid} (full & final settlement)`,
    subtotal,
    gst_rate: gstRate,
    gst_amount: gstAmount,
    total_amount: fin.quotedAmount,
    amount_paid: fin.quotedAmount,
    status: "paid",
    is_final: 1,
    show_quote_breakdown: 0,
    pdf_path: `bill_pdf:${billId}`,
    created_at: now,
    updated_at: now,
  };
  db.bills.set(billId, bill);

  db.billItems.push({
    id: db.seq.bItem++,
    bill_id: billId,
    description: `Full & final settlement for project ${pid}${fin.project.quote_id ? ` — balance as per quotation ${fin.project.quote_id}` : ""}`,
    amount: subtotal,
    sort_order: 0,
  });

  logActivity(req, "create", "bill", billId, `Generated final GST tax invoice for project ${pid}.`);
  addFlash(req, "success", `Final GST tax invoice ${billId} generated.`);
  return res.redirect(`/bills/${billId}`);
});

export default router;
