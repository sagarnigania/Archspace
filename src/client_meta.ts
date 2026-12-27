import { db } from "./store.js";

export const CLIENT_SITE_META_PREFIX = "client_site_meta:";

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

export const EMPTY_SITE_META: ClientSiteMeta = {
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

export const SITE_META_KEYS = Object.keys(EMPTY_SITE_META) as Array<keyof ClientSiteMeta>;

export function getClientSiteMeta(userId: string | null | undefined): ClientSiteMeta {
  if (!userId) return { ...EMPTY_SITE_META };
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

export function saveClientSiteMeta(userId: string, meta: ClientSiteMeta): void {
  const key = `${CLIENT_SITE_META_PREFIX}${userId}`;
  const hasAny = SITE_META_KEYS.some((k) => Boolean(meta[k]));
  if (!hasAny) {
    db.systemConfig.delete(key);
    return;
  }
  db.systemConfig.set(key, JSON.stringify(meta));
}

export function deleteClientSiteMeta(userId: string): void {
  db.systemConfig.delete(`${CLIENT_SITE_META_PREFIX}${userId}`);
}

export function extractSiteMeta(body: Record<string, unknown>): ClientSiteMeta {
  const out: ClientSiteMeta = { ...EMPTY_SITE_META };
  for (const k of SITE_META_KEYS) {
    const limit =
      k === "rooms_spaces" || k === "scope_of_work" || k === "site_landmark" || k === "existing_structure"
        ? 300
        : 120;
    out[k] = String(body[k] ?? "").trim().slice(0, limit);
  }
  return out;
}

function normLabel(label: string): string {
  return String(label || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Builds client-facing Site & Project specification rows for Quotation PDFs
 * and Quotation Detail views. Explicitly excludes internal fields:
 * budget_range, lead_source, site_visit_status, site_visit_date, target_timeline.
 */
export function buildClientSitePdfSpecs(
  userId: string | null | undefined,
  existingLabels: string[] = []
): Array<[string, string]> {
  if (!userId) return [];
  const client = db.users.get(userId);
  if (!client) return [];
  const meta = getClientSiteMeta(userId);

  const taken = new Set(existingLabels.map(normLabel).filter(Boolean));
  const candidates: Array<{ label: string; value: string; aliases?: string[] }> = [
    { label: "Project Type", value: String(client.project_type || "").trim() },
    { label: "Scope of Work", value: meta.scope_of_work, aliases: ["scope", "services"] },
    { label: "Plot Dimensions", value: meta.plot_dimensions, aliases: ["plot size", "dimensions"] },
    {
      label: "Site Footprint Area",
      value: String(client.site_area || "").trim(),
      aliases: ["site area", "plot area", "footprint area", "built up area", "area"],
    },
    { label: "Floors / Levels", value: meta.floors_levels, aliases: ["floors", "levels", "storeys"] },
    {
      label: "Site Facing / Direction",
      value: String(client.site_direction || "").trim(),
      aliases: ["site direction", "facing", "direction", "orientation"],
    },
    { label: "Road Width / Frontage", value: meta.road_width, aliases: ["road width", "frontage"] },
    { label: "Property Status", value: meta.property_status, aliases: ["site status"] },
    { label: "Parking Requirement", value: meta.parking_requirement, aliases: ["parking"] },
    { label: "Rooms / Key Spaces", value: meta.rooms_spaces, aliases: ["rooms", "spaces", "program"] },
    { label: "Site Landmark", value: meta.site_landmark, aliases: ["landmark"] },
    { label: "Existing Structure", value: meta.existing_structure, aliases: ["site condition"] },
  ];

  const out: Array<[string, string]> = [];
  for (const c of candidates) {
    if (!c.value) continue;
    const keysToCheck = [c.label, ...(c.aliases || [])].map(normLabel);
    if (keysToCheck.some((k) => taken.has(k))) continue;
    out.push([c.label, c.value]);
  }
  return out;
}
