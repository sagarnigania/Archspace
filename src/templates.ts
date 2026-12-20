export type PdfTemplateId = "classic" | "modern" | "editorial" | "blueprint";
export type EmailTemplateId = "classic" | "modern" | "editorial" | "slate";

export interface TemplateOption<T extends string> {
  id: T;
  name: string;
  tagline: string;
  description: string;
  isOriginal?: boolean;
  swatch: {
    bg: string;
    header: string;
    accent: string;
    ink: string;
    rule: string;
    tint: string;
  };
}

export const PDF_TEMPLATES: readonly TemplateOption<PdfTemplateId>[] = [
  {
    id: "classic",
    name: "Classic Studio",
    tagline: "Original format",
    description: "The original ArchSpace layout with rounded summary panels, gold rules, and bordered tables.",
    isOriginal: true,
    swatch: {
      bg: "#FFFFFF",
      header: "#FFFFFF",
      accent: "#B08D57",
      ink: "#171B33",
      rule: "#CBD5E1",
      tint: "#F7F8FC",
    },
  },
  {
    id: "modern",
    name: "Studio Modern",
    tagline: "Executive navy banner",
    description: "Full-width deep navy masthead, bronze accent rule, KPI total highlight card, and clean borderless rows.",
    swatch: {
      bg: "#FFFFFF",
      header: "#1D3557",
      accent: "#A67C44",
      ink: "#1D3557",
      rule: "#E2E8F0",
      tint: "#F1F5F9",
    },
  },
  {
    id: "editorial",
    name: "Editorial Atelier",
    tagline: "Minimal serif luxury",
    description: "Generous ivory margins, Lora serif masthead, double bronze hairlines, and airy horizontal-rule tables.",
    swatch: {
      bg: "#FFFEFB",
      header: "#FAF7F1",
      accent: "#9C7540",
      ink: "#1C1917",
      rule: "#D6CFC2",
      tint: "#F6F2EA",
    },
  },
  {
    id: "blueprint",
    name: "Architectural Blueprint",
    tagline: "Drafting title block",
    description: "Framed sheet border with corner ticks, structured technical title block, and teal-slate drafting accents.",
    swatch: {
      bg: "#FFFFFF",
      header: "#1E293B",
      accent: "#0F766E",
      ink: "#0F172A",
      rule: "#94A3B8",
      tint: "#F1F5F9",
    },
  },
] as const;

export const EMAIL_TEMPLATES: readonly TemplateOption<EmailTemplateId>[] = [
  {
    id: "classic",
    name: "Classic Studio",
    tagline: "Original format",
    description: "The original clean white email card with gold divider and simple studio footer.",
    isOriginal: true,
    swatch: {
      bg: "#F8FAFC",
      header: "#FFFFFF",
      accent: "#B08D57",
      ink: "#0F172A",
      rule: "#E2E8F0",
      tint: "#F1F5F9",
    },
  },
  {
    id: "modern",
    name: "Studio Modern",
    tagline: "Navy masthead & card",
    description: "Deep navy studio header, document summary card (Doc #, Amount, Due Date), and attachment notice strip.",
    swatch: {
      bg: "#EEF2F6",
      header: "#1D3557",
      accent: "#A67C44",
      ink: "#1D3557",
      rule: "#CBD5E1",
      tint: "#F8FAFC",
    },
  },
  {
    id: "editorial",
    name: "Editorial Letter",
    tagline: "Warm serif correspondence",
    description: "Refined stationery look with warm alabaster frame, serif masthead, bronze hairline, and calm letter layout.",
    swatch: {
      bg: "#F7F4EE",
      header: "#FFFEFB",
      accent: "#9C7540",
      ink: "#1C1917",
      rule: "#DDD6C8",
      tint: "#FAF7F1",
    },
  },
  {
    id: "slate",
    name: "Dark Executive",
    tagline: "High-contrast slate frame",
    description: "Dark charcoal executive frame with crisp white body pane, bold bronze accents, and structured footer.",
    swatch: {
      bg: "#0F172A",
      header: "#1E293B",
      accent: "#C8A46B",
      ink: "#F8FAFC",
      rule: "#334155",
      tint: "#1E293B",
    },
  },
] as const;

const PDF_IDS = new Set<PdfTemplateId>(PDF_TEMPLATES.map((t) => t.id));
const EMAIL_IDS = new Set<EmailTemplateId>(EMAIL_TEMPLATES.map((t) => t.id));

export function resolvePdfTemplate(value: unknown): PdfTemplateId {
  const s = String(value ?? "").trim().toLowerCase() as PdfTemplateId;
  return PDF_IDS.has(s) ? s : "classic";
}

export function resolveEmailTemplate(value: unknown): EmailTemplateId {
  const s = String(value ?? "").trim().toLowerCase() as EmailTemplateId;
  return EMAIL_IDS.has(s) ? s : "classic";
}

export function getQuotationPdfTemplate(config: Record<string, string>): PdfTemplateId {
  return resolvePdfTemplate(config.quotation_pdf_template);
}

export function getBillPdfTemplate(config: Record<string, string>): PdfTemplateId {
  return resolvePdfTemplate(config.bill_pdf_template);
}

export function getEmailTemplate(config: Record<string, string>): EmailTemplateId {
  return resolveEmailTemplate(config.email_template);
}
