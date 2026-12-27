import { db, type AccountRole } from "./store.js";

export type RbacModule =
  | "clients"
  | "quotations"
  | "projects"
  | "bills"
  | "reminders"
  | "reports";

export type AccessLevel = "none" | "read" | "write";

export type PermissionMap = Record<RbacModule, AccessLevel>;

export interface ModuleMeta {
  key: RbacModule;
  label: string;
  shortLabel: string;
  description: string;
  readOnlyOnly?: boolean;
}

export const RBAC_MODULES: ModuleMeta[] = [
  {
    key: "clients",
    label: "Clients Directory",
    shortLabel: "Clients",
    description: "View, add, edit client profiles & site details",
  },
  {
    key: "quotations",
    label: "Quotations",
    shortLabel: "Quotations",
    description: "Create, edit, PDF & share quotations (project conversion requires Projects access)",
  },
  {
    key: "projects",
    label: "Projects & Drawings",
    shortLabel: "Projects",
    description: "Track project stages, milestones & drawing files",
  },
  {
    key: "bills",
    label: "Bills & Receipts",
    shortLabel: "Bills",
    description: "Generate invoices, record payments & issue receipts",
  },
  {
    key: "reminders",
    label: "Payment Reminders",
    shortLabel: "Reminders",
    description: "View, schedule, follow up & mark installment reminders",
  },
  {
    key: "reports",
    label: "Financial & GST Reports",
    shortLabel: "Reports",
    description: "View and export revenue, discount & GST summaries",
    readOnlyOnly: true,
  },
];

export interface RolePreset {
  key: string;
  label: string;
  description: string;
  baseRole: AccountRole;
  perms: PermissionMap;
}

export const ROLE_PRESETS: RolePreset[] = [
  {
    key: "quotation_manager",
    label: "Quotation Only",
    description: "Manage Quotations; view, add & edit Clients (no delete, projects, or billing)",
    baseRole: "editor",
    perms: {
      clients: "write",
      quotations: "write",
      projects: "none",
      bills: "none",
      reminders: "none",
      reports: "none",
    },
  },
  {
    key: "billing_manager",
    label: "Billing & Accounts",
    description: "Manage Bills, Receipts, Reminders, view Clients & Reports",
    baseRole: "editor",
    perms: {
      clients: "read",
      quotations: "none",
      projects: "none",
      bills: "write",
      reminders: "write",
      reports: "read",
    },
  },
  {
    key: "project_coordinator",
    label: "Project Coordinator",
    description: "Manage Projects & Drawings, view Clients & Reminders",
    baseRole: "editor",
    perms: {
      clients: "read",
      quotations: "none",
      projects: "write",
      bills: "none",
      reminders: "read",
      reports: "none",
    },
  },
  {
    key: "editor",
    label: "Editor (All Modules R/W)",
    description: "Create & edit across Clients, Quotes, Projects, Bills & Reminders",
    baseRole: "editor",
    perms: {
      clients: "write",
      quotations: "write",
      projects: "write",
      bills: "write",
      reminders: "write",
      reports: "none",
    },
  },
  {
    key: "viewer",
    label: "Viewer (All Read-Only)",
    description: "Read-only access to studio modules without making edits",
    baseRole: "viewer",
    perms: {
      clients: "read",
      quotations: "read",
      projects: "read",
      bills: "read",
      reminders: "read",
      reports: "none",
    },
  },
  {
    key: "admin",
    label: "Administrator",
    description: "Full studio control including Team, Settings & Backups",
    baseRole: "admin",
    perms: {
      clients: "write",
      quotations: "write",
      projects: "write",
      bills: "write",
      reminders: "write",
      reports: "read",
    },
  },
  {
    key: "custom",
    label: "Custom (Module-Wise)",
    description: "Pick exact access level for each module below",
    baseRole: "editor",
    perms: {
      clients: "read",
      quotations: "none",
      projects: "none",
      bills: "none",
      reminders: "none",
      reports: "none",
    },
  },
];

const CONFIG_KEY = "rbac_permissions";

const LEVEL_RANK: Record<AccessLevel, number> = {
  none: 0,
  read: 1,
  write: 2,
};

export function fullAdminPermissions(): PermissionMap {
  return {
    clients: "write",
    quotations: "write",
    projects: "write",
    bills: "write",
    reminders: "write",
    reports: "write",
  };
}

export function defaultPermissionsForRole(role: AccountRole): PermissionMap {
  if (role === "admin") return fullAdminPermissions();
  if (role === "editor") {
    return {
      clients: "write",
      quotations: "write",
      projects: "write",
      bills: "write",
      reminders: "write",
      reports: "none",
    };
  }
  return {
    clients: "read",
    quotations: "read",
    projects: "read",
    bills: "read",
    reminders: "read",
    reports: "none",
  };
}

export function normalizePermissions(raw: Partial<Record<string, unknown>> | null | undefined, fallbackRole: AccountRole): PermissionMap {
  const base = defaultPermissionsForRole(fallbackRole);
  if (fallbackRole === "admin") return fullAdminPermissions();
  if (!raw || typeof raw !== "object") return base;
  const out: PermissionMap = { ...base };
  for (const mod of RBAC_MODULES) {
    const val = String(raw[mod.key] ?? "").toLowerCase();
    if (val === "none" || val === "read" || val === "write") {
      out[mod.key] = mod.readOnlyOnly && val === "write" ? "read" : (val as AccessLevel);
    }
  }
  return out;
}

function loadPermissionStore(): Record<string, PermissionMap> {
  const raw = db.systemConfig.get(CONFIG_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, PermissionMap>;
  } catch {
    return {};
  }
}

function savePermissionStore(store: Record<string, PermissionMap>) {
  db.systemConfig.set(CONFIG_KEY, JSON.stringify(store));
}

export function getAccountPermissions(accountId: string | null | undefined, role: AccountRole): PermissionMap {
  if (role === "admin") return fullAdminPermissions();
  if (!accountId) return defaultPermissionsForRole(role);
  const store = loadPermissionStore();
  const custom = store[accountId];
  if (!custom) return defaultPermissionsForRole(role);
  return normalizePermissions(custom, role);
}

export function setAccountPermissions(accountId: string, role: AccountRole, perms: PermissionMap) {
  const store = loadPermissionStore();
  if (role === "admin") {
    delete store[accountId];
  } else {
    store[accountId] = normalizePermissions(perms, role);
  }
  savePermissionStore(store);
}

export function deleteAccountPermissions(accountId: string) {
  const store = loadPermissionStore();
  if (accountId in store) {
    delete store[accountId];
    savePermissionStore(store);
  }
}

export function checkLevel(granted: AccessLevel, required: "read" | "write"): boolean {
  return LEVEL_RANK[granted] >= LEVEL_RANK[required];
}

export function deriveBaseRoleFromPermissions(perms: PermissionMap): AccountRole {
  const hasAnyWrite = RBAC_MODULES.some((m) => !m.readOnlyOnly && perms[m.key] === "write");
  return hasAnyWrite ? "editor" : "viewer";
}

export function detectPresetKey(role: AccountRole, perms: PermissionMap): string {
  if (role === "admin") return "admin";
  for (const preset of ROLE_PRESETS) {
    if (preset.key === "admin" || preset.key === "custom") continue;
    const match = RBAC_MODULES.every((m) => {
      const pVal = perms[m.key] === "write" && m.readOnlyOnly ? "read" : perms[m.key];
      const tVal = preset.perms[m.key] === "write" && m.readOnlyOnly ? "read" : preset.perms[m.key];
      return pVal === tVal;
    });
    if (match) return preset.key;
  }
  return "custom";
}

export function parsePermissionsFromBody(body: Record<string, unknown>, baseRole: AccountRole): PermissionMap {
  if (baseRole === "admin") return fullAdminPermissions();
  const presetKey = String(body.preset || "").trim();
  const preset = ROLE_PRESETS.find((p) => p.key === presetKey && p.key !== "custom");
  if (preset && String(body.use_custom_matrix || "") !== "1") {
    return { ...preset.perms };
  }
  const result: Partial<Record<string, unknown>> = {};
  for (const mod of RBAC_MODULES) {
    const val = body[`perm_${mod.key}`];
    if (val !== undefined) result[mod.key] = String(val);
    else result[mod.key] = "none";
  }
  return normalizePermissions(result, baseRole);
}

export function summarizePermissions(role: AccountRole, perms: PermissionMap): {
  label: string;
  chips: Array<{ module: RbacModule; label: string; level: AccessLevel }>;
  canAnyWrite: boolean;
} {
  if (role === "admin") {
    return {
      label: "Full Admin Access",
      chips: RBAC_MODULES.map((m) => ({ module: m.key, label: m.shortLabel, level: m.readOnlyOnly ? "read" : "write" })),
      canAnyWrite: true,
    };
  }
  const presetKey = detectPresetKey(role, perms);
  const preset = ROLE_PRESETS.find((p) => p.key === presetKey);
  const chips = RBAC_MODULES.filter((m) => perms[m.key] !== "none").map((m) => ({
    module: m.key,
    label: m.shortLabel,
    level: perms[m.key],
  }));
  return {
    label: preset ? preset.label : "Custom Access",
    chips,
    canAnyWrite: chips.some((c) => c.level === "write"),
  };
}

export function firstAllowedPath(role: AccountRole, perms: PermissionMap): string {
  if (role === "admin") return "/";
  if (perms.quotations !== "none") return "/quotations";
  if (perms.bills !== "none") return "/bills";
  if (perms.projects !== "none") return "/projects";
  if (perms.reminders !== "none") return "/reminders";
  if (perms.clients !== "none") return "/users";
  if (perms.reports !== "none") return "/reports/financial";
  return "/";
}
