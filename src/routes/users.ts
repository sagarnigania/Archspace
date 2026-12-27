import { Router } from "express";
import multer from "multer";
import { db, nextClientId, nowIso } from "../store.js";
import { addFlash, allowedImageFilename, fmtFilesize, logActivity, statusBadge } from "../helpers.js";
import { adminOnly, getSession, hasModuleAccess, requireModule } from "../middleware.js";
import { buildClientsDirectoryPdfBuffer } from "../pdf.js";
import { buildUsersXlsxBuffer } from "../excel.js";
import { buildQueryHref, paginate } from "../pagination.js";

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024 } });

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const CLIENT_PRESETS_CONFIG_KEY = "client_form_presets";
const CLIENT_SITE_META_PREFIX = "client_site_meta:";

type ClientPresetGroup =
  | "project_types"
  | "site_areas"
  | "site_directions"
  | "note_tags"
  | "scope_of_work"
  | "plot_dimensions"
  | "floors_levels"
  | "road_widths"
  | "property_statuses"
  | "budget_ranges"
  | "target_timelines"
  | "lead_sources"
  | "site_visit_statuses"
  | "parking_options"
  | "room_tags";

const ALL_PRESET_GROUPS: ClientPresetGroup[] = [
  "project_types",
  "site_areas",
  "site_directions",
  "note_tags",
  "scope_of_work",
  "plot_dimensions",
  "floors_levels",
  "road_widths",
  "property_statuses",
  "budget_ranges",
  "target_timelines",
  "lead_sources",
  "site_visit_statuses",
  "parking_options",
  "room_tags",
];

export interface ClientSiteMeta {
  scope_of_work: string;
  plot_dimensions: string;
  floors_levels: string;
  road_width: string;
  property_status: string;
  existing_structure: string;
  parking_requirement: string;
  rooms_spaces: string;
  site_landmark: string;
  budget_range: string;
  target_timeline: string;
  lead_source: string;
  site_visit_status: string;
  site_visit_date: string;
}

const EMPTY_SITE_META: ClientSiteMeta = {
  scope_of_work: "",
  plot_dimensions: "",
  floors_levels: "",
  road_width: "",
  property_status: "",
  existing_structure: "",
  parking_requirement: "",
  rooms_spaces: "",
  site_landmark: "",
  budget_range: "",
  target_timeline: "",
  lead_source: "",
  site_visit_status: "",
  site_visit_date: "",
};

const SITE_META_KEYS = Object.keys(EMPTY_SITE_META) as Array<keyof ClientSiteMeta>;

function getClientSiteMeta(userId: string): ClientSiteMeta {
  const raw = db.systemConfig.get(`${CLIENT_SITE_META_PREFIX}${userId}`);
  if (!raw) return { ...EMPTY_SITE_META };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...EMPTY_SITE_META };
    }
    const out: ClientSiteMeta = { ...EMPTY_SITE_META };
    for (const k of SITE_META_KEYS) {
      out[k] = String((parsed as Record<string, unknown>)[k] ?? "").trim();
    }
    return out;
  } catch {
    return { ...EMPTY_SITE_META };
  }
}

function saveClientSiteMeta(userId: string, meta: ClientSiteMeta): void {
  const key = `${CLIENT_SITE_META_PREFIX}${userId}`;
  const hasAny = SITE_META_KEYS.some((k) => Boolean(meta[k]));
  if (!hasAny) {
    db.systemConfig.delete(key);
    return;
  }
  db.systemConfig.set(key, JSON.stringify(meta));
}

function extractSiteMeta(body: Record<string, unknown>): ClientSiteMeta {
  const out: ClientSiteMeta = { ...EMPTY_SITE_META };
  for (const k of SITE_META_KEYS) {
    const limit = k === "rooms_spaces" || k === "scope_of_work" || k === "site_landmark" || k === "existing_structure" ? 300 : 120;
    out[k] = String(body[k] ?? "").trim().slice(0, limit);
  }
  return out;
}

const DEFAULT_CLIENT_PRESETS: Record<ClientPresetGroup, string[]> = {
  project_types: [
    "Residential Villa",
    "Apartment Interior",
    "Commercial Office",
    "Retail Showroom",
    "Renovation & Remodel",
    "Farmhouse",
    "Hospitality / Cafe",
    "Duplex / Row House",
    "Clinic / Hospital",
  ],
  site_areas: [
    "800 sq.ft",
    "1,000 sq.ft",
    "1,200 sq.ft",
    "1,500 sq.ft",
    "2,000 sq.ft",
    "2,400 sq.ft",
    "3,000 sq.ft",
    "4,000 sq.ft",
    "5,000 sq.ft",
  ],
  site_directions: [
    "East Facing",
    "North Facing",
    "West Facing",
    "South Facing",
    "North-East Facing",
    "North-West Facing",
    "South-East Facing",
    "South-West Facing",
  ],
  note_tags: [
    "Modern Contemporary",
    "Minimalist",
    "Neo-Classical",
    "Vaastu Compliant",
    "Turnkey Execution",
    "Design Only",
    "3D Renders Required",
    "Budget-Conscious",
    "Urgent Timeline",
  ],
  scope_of_work: [
    "Architecture",
    "Interior Design",
    "Floor Planning",
    "Structural Design",
    "MEP / Electrical",
    "3D Elevation / Renders",
    "Landscape",
    "Renovation",
    "Turnkey Execution",
    "Site Supervision",
  ],
  plot_dimensions: [
    "20 ft × 40 ft",
    "25 ft × 50 ft",
    "30 ft × 40 ft",
    "30 ft × 50 ft",
    "40 ft × 60 ft",
    "50 ft × 80 ft",
    "Irregular Plot",
  ],
  floors_levels: [
    "Ground Only",
    "G+1",
    "G+2",
    "G+3",
    "Stilt + 3",
    "Basement + G+2",
    "Single Floor / Flat",
    "Duplex",
  ],
  road_widths: [
    "20 ft Road",
    "30 ft Road",
    "40 ft Road",
    "60 ft Road",
    "Corner Plot (2 Roads)",
    "Main Highway Frontage",
  ],
  property_statuses: [
    "Empty Plot",
    "Under Construction",
    "Ready Possession",
    "Existing Structure",
    "Rented / Leased",
    "Approval Pending",
  ],
  budget_ranges: [
    "Under ₹10L",
    "₹10L – ₹25L",
    "₹25L – ₹50L",
    "₹50L – ₹1Cr",
    "₹1Cr – ₹2Cr",
    "₹2Cr+",
    "To Be Discussed",
  ],
  target_timelines: [
    "Immediate",
    "1–3 Months",
    "3–6 Months",
    "6–12 Months",
    "12+ Months",
    "Flexible",
  ],
  lead_sources: [
    "Referral",
    "Walk-in",
    "Past Client",
    "Instagram",
    "Google Search",
    "Website",
    "Builder / Broker",
    "Justdial / Directory",
  ],
  site_visit_statuses: [
    "Pending Visit",
    "Scheduled",
    "Completed",
    "Not Required",
  ],
  parking_options: [
    "None",
    "1 Car",
    "2 Cars",
    "3+ Cars",
    "2 Cars + Bikes",
    "Basement Parking",
    "Stilt Parking",
  ],
  room_tags: [
    "2 BHK",
    "3 BHK",
    "4 BHK",
    "5+ BHK",
    "Home Office",
    "Pooja Room",
    "Home Theatre",
    "Terrace Garden",
    "Lift / Elevator",
    "Double-Height Living",
    "Servant Quarter",
    "Store / Utility",
  ],
};

function getClientFormPresets(): Record<ClientPresetGroup, string[]> {
  let saved: Partial<Record<ClientPresetGroup, unknown>> = {};
  const raw = db.systemConfig.get(CLIENT_PRESETS_CONFIG_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        saved = parsed as Partial<Record<ClientPresetGroup, unknown>>;
      }
    } catch {
      saved = {};
    }
  }
  const mergeGroup = (key: ClientPresetGroup): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (val: unknown) => {
      const s = String(val ?? "").trim().slice(0, 60);
      if (!s) return;
      const norm = s.toLowerCase();
      if (seen.has(norm)) return;
      seen.add(norm);
      out.push(s);
    };
    DEFAULT_CLIENT_PRESETS[key].forEach(add);
    if (Array.isArray(saved[key])) (saved[key] as unknown[]).forEach(add);
    return out;
  };
  const result = {} as Record<ClientPresetGroup, string[]>;
  for (const g of ALL_PRESET_GROUPS) {
    result[g] = mergeGroup(g);
  }
  return result;
}

function addClientFormPreset(group: ClientPresetGroup, value: string): Record<ClientPresetGroup, string[]> {
  const clean = value.trim().replace(/\s+/g, " ").slice(0, 60);
  if (!clean) return getClientFormPresets();
  const raw = db.systemConfig.get(CLIENT_PRESETS_CONFIG_KEY);
  let saved: Record<string, string[]> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        saved = parsed as Record<string, string[]>;
      }
    } catch {
      saved = {};
    }
  }
  const current = Array.isArray(saved[group]) ? saved[group] : [];
  const defaultsLower = new Set(DEFAULT_CLIENT_PRESETS[group].map((v) => v.toLowerCase()));
  const existingLower = new Set(current.map((v) => String(v).toLowerCase()));
  if (!defaultsLower.has(clean.toLowerCase()) && !existingLower.has(clean.toLowerCase())) {
    saved[group] = [...current, clean].slice(-30);
    db.systemConfig.set(CLIENT_PRESETS_CONFIG_KEY, JSON.stringify(saved));
  }
  return getClientFormPresets();
}

function digitsOnly(val: string): string {
  return val.replace(/\D/g, "");
}

function validateClientFields(fields: Record<string, string>, file?: Express.Multer.File): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!fields.first_name) {
    errors.first_name = "First name is required.";
  } else if (fields.first_name.length < 2) {
    errors.first_name = "First name must be at least 2 characters.";
  } else if (fields.first_name.length > 80) {
    errors.first_name = "First name must be 80 characters or fewer.";
  }

  if (!fields.last_name) {
    errors.last_name = "Last name is required.";
  } else if (fields.last_name.length < 2) {
    errors.last_name = "Last name must be at least 2 characters.";
  } else if (fields.last_name.length > 80) {
    errors.last_name = "Last name must be 80 characters or fewer.";
  }

  const mobileDigits = digitsOnly(fields.mobile);
  if (!fields.mobile) {
    errors.mobile = "Primary mobile number is required.";
  } else if (mobileDigits.length < 10 || mobileDigits.length > 15) {
    errors.mobile = "Enter a valid mobile number (10 to 15 digits).";
  }

  if (fields.alt_mobile) {
    const altDigits = digitsOnly(fields.alt_mobile);
    if (altDigits.length < 10 || altDigits.length > 15) {
      errors.alt_mobile = "Alternate number must be 10 to 15 digits.";
    }
  }

  if (fields.email && !EMAIL_RE.test(fields.email)) {
    errors.email = "Enter a valid email address (e.g. name@domain.com).";
  }

  if (fields.site_visit_date && !/^\d{4}-\d{2}-\d{2}$/.test(fields.site_visit_date)) {
    errors.site_visit_date = "Enter a valid visit date.";
  }

  if (file) {
    if (!allowedImageFilename(file.originalname)) {
      errors.dimensions_photo = "Upload a valid image file (PNG, JPG, JPEG, WEBP, GIF, BMP).";
    } else if (file.size > 10 * 1024 * 1024) {
      errors.dimensions_photo = "Image must be 10 MB or smaller.";
    }
  }
  return errors;
}

function userStats(userId: string) {
  let quoteCount = 0;
  for (const q of db.quotations.values()) {
    if (q.user_id === userId) quoteCount++;
  }
  let projectCount = 0;
  let activeProjectCount = 0;
  for (const p of db.projects.values()) {
    if (p.user_id === userId) {
      projectCount++;
      if (["planning", "design", "approval", "execution"].includes(p.status)) {
        activeProjectCount++;
      }
    }
  }
  let totalBilled = 0;
  let totalPaid = 0;
  for (const b of db.bills.values()) {
    if (b.user_id === userId && b.status !== "cancelled") {
      totalBilled += b.total_amount;
      totalPaid += b.amount_paid;
    }
  }
  return {
    quote_count: quoteCount,
    project_count: projectCount,
    active_project_count: activeProjectCount,
    total_billed: totalBilled,
    total_paid: totalPaid,
    outstanding: totalBilled - totalPaid,
  };
}

router.get("/", requireModule("clients", "read"), (req, res) => {
  const canProjects = hasModuleAccess(req, "projects", "read");
  const canBills = hasModuleAccess(req, "bills", "read");
  const searchQ = String(req.query.q || "").trim();
  let filterMode = String(req.query.filter || "");
  const projectTypeFilter = String(req.query.project_type || "").trim();
  let sortMode = String(req.query.sort || "newest");
  const qLower = searchQ.toLowerCase();

  // Enforce RBAC on project/due filters & sorting so restricted roles cannot query by URL
  if (!canProjects && (filterMode === "active_projects" || filterMode === "no_projects")) {
    filterMode = "";
  }
  if (!canBills && filterMode === "with_dues") {
    filterMode = "";
  }
  if (!canProjects && sortMode === "projects") sortMode = "newest";
  if (!canBills && sortMode === "outstanding") sortMode = "newest";

  const allEnriched = Array.from(db.users.values()).map((u) => ({
    ...u,
    ...userStats(u.user_id),
    initials: `${(u.first_name || "")[0] || ""}${(u.last_name || "")[0] || ""}`.toUpperCase() || "CL",
  }));

  const projectTypes = Array.from(
    new Set(allEnriched.map((u) => (u.project_type || "").trim()).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const kpis = {
    total: allEnriched.length,
    with_active_projects: canProjects ? allEnriched.filter((u) => u.active_project_count > 0).length : 0,
    with_dues: canBills ? allEnriched.filter((u) => u.outstanding > 0.01).length : 0,
    total_outstanding: canBills ? allEnriched.reduce((s, u) => s + Math.max(0, u.outstanding), 0) : 0,
  };

  let filtered = [...allEnriched];
  if (filterMode === "active_projects") {
    filtered = filtered.filter((u) => u.active_project_count > 0);
  } else if (filterMode === "with_dues") {
    filtered = filtered.filter((u) => u.outstanding > 0.01);
  } else if (filterMode === "no_projects") {
    filtered = filtered.filter((u) => u.project_count === 0);
  }
  if (projectTypeFilter) {
    filtered = filtered.filter((u) => (u.project_type || "").trim() === projectTypeFilter);
  }
  if (qLower) {
    filtered = filtered.filter((u) => {
      const meta = getClientSiteMeta(u.user_id);
      return `${u.first_name} ${u.last_name} ${u.user_id} ${u.mobile || ""} ${u.email || ""} ${u.site_location || ""} ${u.project_type || ""} ${meta.scope_of_work} ${meta.site_landmark} ${meta.property_status} ${meta.lead_source} ${meta.rooms_spaces}`
        .toLowerCase()
        .includes(qLower);
    });
  }

  if (sortMode === "name") {
    filtered.sort((a, b) => `${a.first_name} ${a.last_name}`.localeCompare(`${b.first_name} ${b.last_name}`));
  } else if (sortMode === "outstanding") {
    filtered.sort((a, b) => b.outstanding - a.outstanding || b.created_at.localeCompare(a.created_at));
  } else if (sortMode === "projects") {
    filtered.sort((a, b) => b.project_count - a.project_count || b.created_at.localeCompare(a.created_at));
  } else if (sortMode === "oldest") {
    filtered.sort((a, b) => a.created_at.localeCompare(b.created_at));
  } else {
    filtered.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  const pagination = paginate(filtered, req.query.page, req.query.per_page, 12);
  const queryParams = {
    q: searchQ,
    filter: filterMode,
    project_type: projectTypeFilter,
    sort: sortMode !== "newest" ? sortMode : "",
    per_page: pagination.per_page,
  };

  const sess = getSession(req);
  const formState = sess.clientFormState?.mode === "create" ? sess.clientFormState : null;
  if (formState) delete sess.clientFormState;

  res.render("users/list", {
    active_tab: "users",
    users_list: pagination.items,
    pagination,
    query_params: queryParams,
    page_href: (overrides: Record<string, string | number | null | undefined>) =>
      buildQueryHref("/users", queryParams, overrides),
    kpis,
    project_types: projectTypes,
    search_q: searchQ,
    filter_mode: filterMode,
    project_type_filter: projectTypeFilter,
    sort_mode: sortMode,
    form_state: formState,
    client_presets: getClientFormPresets(),
  });
});

router.post("/api/presets", requireModule("clients", "write"), (req, res) => {
  if (req.get("X-Requested-With") !== "fetch") {
    return res.status(403).json({ ok: false, error: "Invalid request header." });
  }
  const group = String(req.body?.group || "") as ClientPresetGroup;
  const value = String(req.body?.value || "").trim();
  if (!ALL_PRESET_GROUPS.includes(group)) {
    return res.status(400).json({ ok: false, error: "Invalid preset group." });
  }
  if (value.length < 2 || value.length > 60) {
    return res.status(400).json({ ok: false, error: "Preset value must be between 2 and 60 characters." });
  }
  const presets = addClientFormPreset(group, value);
  logActivity(req, "update", "client", null, `Added client form preset (${group}: ${value}).`);
  return res.json({ ok: true, group, value, presets });
});

router.get("/api/search", (req, res) => {
  const canPick =
    hasModuleAccess(req, "clients", "read") ||
    hasModuleAccess(req, "quotations", "write") ||
    hasModuleAccess(req, "bills", "write");
  if (!canPick) {
    return res.status(403).json({ error: "Access denied." });
  }
  const q = String(req.query.q || "").trim().toLowerCase();
  const limit = Math.min(Number(req.query.limit || 20) || 20, 50);
  let rows = Array.from(db.users.values()).sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (q) {
    rows = rows.filter((u) =>
      `${u.first_name} ${u.last_name} ${u.user_id} ${u.mobile || ""} ${u.email || ""}`.toLowerCase().includes(q)
    );
  }
  const results = rows.slice(0, limit).map((r) => ({
    user_id: r.user_id,
    label: `${r.first_name} ${r.last_name}`,
    sublabel: `${r.user_id} · ${r.mobile || ""}${r.project_type ? ` · ${r.project_type}` : ""}`,
  }));
  res.json(results);
});

router.get("/export.xlsx", adminOnly, async (_req, res) => {
  const rows = Array.from(db.users.values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((u) => ({ ...u, ...userStats(u.user_id) }));
  const buf = await buildUsersXlsxBuffer(rows);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="archspace_clients.xlsx"');
  res.send(buf);
});

router.get("/export.pdf", adminOnly, async (req, res) => {
  const rows = Array.from(db.users.values())
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((u) => ({ ...u, ...userStats(u.user_id) }));
  const buf = await buildClientsDirectoryPdfBuffer(rows);
  const disp = req.query.download === "1" ? "attachment" : "inline";
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `${disp}; filename="archspace_clients.pdf"`);
  res.send(buf);
});

router.post("/save", requireModule("clients", "write"), upload.single("dimensions_photo"), (req, res) => {
  const actionType = String(req.body.action_type || "create") === "update" ? "update" : "create";
  const uidInput = String(req.body.user_id || "").trim();
  const now = nowIso();
  const fields = {
    first_name: String(req.body.first_name || "").trim(),
    last_name: String(req.body.last_name || "").trim(),
    email: String(req.body.email || "").trim(),
    mobile: String(req.body.mobile || "").trim(),
    alt_mobile: String(req.body.alt_mobile || "").trim(),
    address: String(req.body.address || "").trim(),
    project_type: String(req.body.project_type || "").trim(),
    site_location: String(req.body.site_location || "").trim(),
    site_area: String(req.body.site_area || "").trim(),
    site_direction: String(req.body.site_direction || "").trim(),
    notes: String(req.body.notes || "").trim(),
  };

  const siteMeta = extractSiteMeta((req.body || {}) as Record<string, unknown>);
  const errors = validateClientFields({ ...fields, site_visit_date: siteMeta.site_visit_date }, req.file);
  if (Object.keys(errors).length > 0) {
    const sess = getSession(req);
    sess.clientFormState = {
      mode: actionType,
      user_id: uidInput || undefined,
      values: { ...fields, ...siteMeta },
      errors,
    };
    const firstMsg = Object.values(errors)[0];
    addFlash(req, "error", `Please fix the highlighted fields: ${firstMsg}`);
    return req.session.save(() =>
      res.redirect(actionType === "update" && uidInput ? `/users/${uidInput}` : "/users")
    );
  }

  // Warn (non-blocking) if another client shares the exact same mobile digits
  const newMobileDigits = digitsOnly(fields.mobile).slice(-10);
  const dupClient = Array.from(db.users.values()).find(
    (u) =>
      u.user_id !== uidInput &&
      newMobileDigits.length === 10 &&
      digitsOnly(u.mobile || "").slice(-10) === newMobileDigits
  );

  if (actionType === "update") {
    const existing = db.users.get(uidInput);
    if (!existing) {
      addFlash(req, "error", "Client not found.");
      return res.redirect("/users");
    }

    let photoPath = existing.site_photo_path;
    if (req.file) {
      const blobKey = `user_photo:${uidInput}`;
      db.uploadedBlobs.set(blobKey, {
        buffer: req.file.buffer,
        mimetype: req.file.mimetype,
        originalname: req.file.originalname,
      });
      photoPath = blobKey;
    }

    Object.assign(existing, fields, { site_photo_path: photoPath, updated_at: now });
    saveClientSiteMeta(uidInput, siteMeta);
    logActivity(req, "update", "client", uidInput, `Updated client ${fields.first_name} ${fields.last_name}.`);
    if (dupClient) {
      addFlash(req, "warning", `Note: Mobile number matches existing client ${dupClient.first_name} ${dupClient.last_name} (${dupClient.user_id}).`);
    }
    addFlash(req, "success", "Client details updated.");
    return res.redirect(`/users/${uidInput}`);
  }

  const uid = nextClientId(fields.mobile);
  let photoPath: string | null = null;
  if (req.file) {
    const blobKey = `user_photo:${uid}`;
    db.uploadedBlobs.set(blobKey, {
      buffer: req.file.buffer,
      mimetype: req.file.mimetype,
      originalname: req.file.originalname,
    });
    photoPath = blobKey;
  }

  db.users.set(uid, {
    user_id: uid,
    ...fields,
    site_photo_path: photoPath,
    created_at: now,
    updated_at: now,
  });
  saveClientSiteMeta(uid, siteMeta);

  logActivity(req, "create", "client", uid, `Added new client ${fields.first_name} ${fields.last_name}.`);
  if (dupClient) {
    addFlash(req, "warning", `Note: Mobile number also exists on ${dupClient.first_name} ${dupClient.last_name} (${dupClient.user_id}).`);
  }
  addFlash(req, "success", `New client ${uid} added successfully.`);
  return res.redirect(`/users/${uid}`);
});

router.get("/api/:uid", (req, res) => {
  const canPick =
    hasModuleAccess(req, "clients", "read") ||
    hasModuleAccess(req, "quotations", "write") ||
    hasModuleAccess(req, "bills", "write");
  if (!canPick) {
    return res.status(403).json({ error: "Access denied." });
  }
  const u = db.users.get(req.params.uid);
  if (u) return res.json({ ...u, ...getClientSiteMeta(u.user_id) });
  return res.status(404).json({ error: "User not found" });
});

router.get("/:uid/photo", requireModule("clients", "read"), (req, res) => {
  const u = db.users.get(String(req.params.uid));
  if (u && u.site_photo_path) {
    const blob = db.uploadedBlobs.get(u.site_photo_path);
    if (blob) {
      res.setHeader("Content-Type", blob.mimetype);
      return res.send(blob.buffer);
    }
  }
  return res.status(404).send("No photo uploaded");
});

router.post("/:uid/delete", adminOnly, (req, res) => {
  const uid = String(req.params.uid);
  const hasProjects = Array.from(db.projects.values()).some((p) => p.user_id === uid);
  const hasBills = Array.from(db.bills.values()).some((b) => b.user_id === uid);
  if (hasProjects || hasBills) {
    addFlash(req, "error", "Cannot delete a client with existing projects or bills. Archive instead.");
    return res.redirect(`/users/${uid}`);
  }
  db.users.delete(uid);
  db.systemConfig.delete(`${CLIENT_SITE_META_PREFIX}${uid}`);
  logActivity(req, "delete", "client", uid, "Deleted client.");
  addFlash(req, "success", "Client deleted. Their files on disk were left in place in case you need them back.");
  return res.redirect("/users");
});

router.get("/:uid", requireModule("clients", "read"), (req, res) => {
  const uid = String(req.params.uid);
  const user = db.users.get(uid);
  if (!user) {
    addFlash(req, "error", "Client not found.");
    return res.redirect("/users");
  }

  const quotes = Array.from(db.quotations.values())
    .filter((q) => q.user_id === uid)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((q) => ({ ...q, badge: statusBadge("quote", q.status) }));

  const projects = Array.from(db.projects.values())
    .filter((p) => p.user_id === uid)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((p) => ({ ...p, badge: statusBadge("project", p.status) }));

  const bills = Array.from(db.bills.values())
    .filter((b) => b.user_id === uid)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((b) => ({
      ...b,
      badge: statusBadge("bill", b.status),
      balance: b.total_amount - b.amount_paid,
    }));

  const drawingsByProject: Array<{
    project_id: string;
    title: string;
    status: string;
    by_category: Record<string, Array<Record<string, unknown>>>;
  }> = [];

  for (const p of projects) {
    const pFiles = db.projectFiles
      .filter((f) => f.project_id === p.project_id)
      .sort((a, b) => a.category.localeCompare(b.category) || b.uploaded_at.localeCompare(a.uploaded_at));
    if (!pFiles.length) continue;
    const byCat: Record<string, Array<Record<string, unknown>>> = {};
    for (const f of pFiles) {
      if (!byCat[f.category]) byCat[f.category] = [];
      byCat[f.category].push({ ...f, size_label: fmtFilesize(f.file_size) });
    }
    drawingsByProject.push({
      project_id: p.project_id,
      title: p.title,
      status: p.status,
      by_category: byCat,
    });
  }

  const totalBilled = bills.filter((b) => b.status !== "cancelled").reduce((s, b) => s + b.total_amount, 0);
  const totalPaid = bills.filter((b) => b.status !== "cancelled").reduce((s, b) => s + b.amount_paid, 0);

  const sess = getSession(req);
  const formState =
    sess.clientFormState?.mode === "update" && sess.clientFormState.user_id === uid
      ? sess.clientFormState
      : null;
  if (formState) delete sess.clientFormState;

  const siteMeta = getClientSiteMeta(uid);
  res.render("users/detail", {
    active_tab: "users",
    user,
    site_meta: siteMeta,
    quotes,
    projects,
    bills,
    total_billed: totalBilled,
    total_paid: totalPaid,
    outstanding: totalBilled - totalPaid,
    drawings_by_project: drawingsByProject,
    form_state: formState,
    client_presets: getClientFormPresets(),
  });
});

export default router;

