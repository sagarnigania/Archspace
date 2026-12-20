import fs from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { db, type Bill, type ClientUser, type Payment, type PaymentReminder, type Quotation } from "./store.js";
import { amountToWordsInr, fmtMoney } from "./helpers.js";
import { getBillPdfTemplate, getQuotationPdfTemplate, type PdfTemplateId } from "./templates.js";

const FONTS_DIR = path.resolve(process.cwd(), "assets", "fonts");

function registerFonts(doc: PDFKit.PDFDocument) {
  const regular = path.join(FONTS_DIR, "InstrumentSans-Regular.ttf");
  const bold = path.join(FONTS_DIR, "InstrumentSans-Bold.ttf");
  const italic = path.join(FONTS_DIR, "InstrumentSans-Italic.ttf");
  const loraReg = path.join(FONTS_DIR, "Lora-Regular.ttf");
  const loraBold = path.join(FONTS_DIR, "Lora-Bold.ttf");

  const hasSans = fs.existsSync(regular) && fs.existsSync(bold);
  const hasLora = fs.existsSync(loraReg) && fs.existsSync(loraBold);

  if (hasSans) {
    doc.registerFont("Sans", regular);
    doc.registerFont("Sans-Bold", bold);
    if (fs.existsSync(italic)) doc.registerFont("Sans-Italic", italic);
  }
  if (hasLora) {
    doc.registerFont("Serif", loraReg);
    doc.registerFont("Serif-Bold", loraBold);
  }

  return {
    body: hasSans ? "Sans" : "Helvetica",
    bodyBold: hasSans ? "Sans-Bold" : "Helvetica-Bold",
    bodyItalic: hasSans && fs.existsSync(italic) ? "Sans-Italic" : "Helvetica-Oblique",
    serif: hasLora ? "Serif" : "Times-Roman",
    heading: hasLora ? "Serif-Bold" : "Times-Bold",
  };
}

type Fonts = ReturnType<typeof registerFonts>;

// Original Classic palette
const INK = "#171B33";
const GOLD = "#B08D57";
const MUTED = "#64748B";
const BORDER = "#CBD5E1";
const TINT = "#F7F8FC";

interface Theme {
  id: PdfTemplateId;
  ink: string;
  accent: string;
  muted: string;
  border: string;
  tint: string;
  highlightBg: string;
  headerBg: string;
  headerText: string;
  headerMuted: string;
  pageBg?: string;
}

const THEMES: Record<Exclude<PdfTemplateId, "classic">, Theme> = {
  modern: {
    id: "modern",
    ink: "#1D3557",
    accent: "#A67C44",
    muted: "#5A6B7F",
    border: "#DCE3EC",
    tint: "#F4F6F9",
    highlightBg: "#1D3557",
    headerBg: "#1D3557",
    headerText: "#FFFFFF",
    headerMuted: "#CBD5E1",
  },
  editorial: {
    id: "editorial",
    ink: "#1C1917",
    accent: "#9C7540",
    muted: "#6B655D",
    border: "#D8D1C5",
    tint: "#F7F3EC",
    highlightBg: "#FAF6EF",
    headerBg: "#FAF7F1",
    headerText: "#1C1917",
    headerMuted: "#6B655D",
    pageBg: "#FFFEFB",
  },
  blueprint: {
    id: "blueprint",
    ink: "#0F172A",
    accent: "#0F766E",
    muted: "#475569",
    border: "#94A3B8",
    tint: "#F1F5F9",
    highlightBg: "#ECFDF5",
    headerBg: "#1E293B",
    headerText: "#F8FAFC",
    headerMuted: "#CBD5E1",
  },
};

function collectPdf(render: (doc: PDFKit.PDFDocument) => void, margin = 42): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    render(doc);
    doc.end();
  });
}

function withZeroBottomMargin(doc: PDFKit.PDFDocument, fn: () => void) {
  const prevBottom = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  try {
    fn();
  } finally {
    doc.page.margins.bottom = prevBottom;
  }
}

function stripHtml(html: string): string {
  return (html || "")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<\/(p|div|li|br)\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function safeImage(doc: PDFKit.PDFDocument, buf: Buffer, x: number, y: number, opts: PDFKit.Mixins.ImageOption) {
  try {
    doc.image(buf, x, y, opts);
    return true;
  } catch {
    return false;
  }
}

interface SummaryRow {
  label: string;
  value: string;
  bold?: boolean;
  highlight?: boolean;
}

interface DocSectionTable {
  title: string;
  headerLeft: string;
  headerRight: string;
  rows: Array<[string, string]>;
  summary?: SummaryRow[];
}

interface DocModel {
  eyebrow: string;
  title: string;
  docNumber: string;
  statusLabel: string;
  totalLabel: string;
  totalValue: string;
  metaStrip: Array<{ label: string; value: string }>;
  leftTitle: string;
  leftLines: string[];
  rightTitle: string;
  rightLines: string[];
  tables: DocSectionTable[];
  amountInWords?: string;
  terms?: string;
  includePaymentDetails?: boolean;
  subjectLine?: string;
}

/* ============================================================================
 * 1. CLASSIC (ORIGINAL FORMAT — PRESERVED VERBATIM)
 * ============================================================================ */

function drawHeaderClassic(
  doc: PDFKit.PDFDocument,
  fonts: Fonts,
  config: Record<string, string>,
  eyebrow: string,
  title: string
) {
  const logoBlob = db.uploadedBlobs.get("asset:logo");
  const startY = doc.y;
  if (logoBlob) {
    safeImage(doc, logoBlob.buffer, 42, startY, { fit: [64, 48] });
  }
  const textX = logoBlob ? 116 : 42;
  doc.font(fonts.heading).fontSize(15).fillColor(INK).text(config.company_name || "ArchSpace", textX, startY, { width: 280 });
  doc.font(fonts.body).fontSize(8.5).fillColor(MUTED).text(config.company_address || "", textX, doc.y + 2, { width: 280 });
  const contactParts = [config.company_phone, config.company_email, config.company_gstin ? `GSTIN: ${config.company_gstin}` : ""]
    .filter(Boolean)
    .join("  |  ");
  if (contactParts) {
    doc.text(contactParts, textX, doc.y + 2, { width: 280 });
  }

  doc.font(fonts.bodyBold).fontSize(9).fillColor(GOLD).text(eyebrow.toUpperCase(), 380, startY, { width: 173, align: "right" });
  doc.y = Math.max(doc.y, startY + 52) + 10;
  doc.moveTo(42, doc.y).lineTo(553, doc.y).strokeColor(GOLD).lineWidth(1.2).stroke();
  doc.y += 12;

  doc.font(fonts.heading).fontSize(20).fillColor(INK).text(title, 42, doc.y);
  doc.y += 8;
}

function drawFooterClassic(doc: PDFKit.PDFDocument, fonts: Fonts, config: Record<string, string>) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    withZeroBottomMargin(doc, () => {
      const y = doc.page.height - 34;
      doc.moveTo(42, y - 6).lineTo(553, y - 6).strokeColor(GOLD).lineWidth(0.7).stroke();
      doc
        .font(fonts.body)
        .fontSize(8)
        .fillColor(MUTED)
        .text(
          `${config.company_name || "ArchSpace"}  ·  ${config.architect_name || ""} ${config.architect_reg_id ? `(${config.architect_reg_id})` : ""}`.trim(),
          42,
          y,
          { width: 380, lineBreak: false }
        );
      doc.text(`Page ${i + 1} of ${range.count}`, 430, y, { width: 123, align: "right", lineBreak: false });
    });
  }
}

function drawInfoPanelsClassic(
  doc: PDFKit.PDFDocument,
  fonts: Fonts,
  leftTitle: string,
  leftLines: string[],
  rightTitle: string,
  rightLines: string[]
) {
  const topY = doc.y;
  const colW = 248;
  const pad = 10;

  const boxH = Math.max(leftLines.length, rightLines.length) * 13 + 34;
  doc.roundedRect(42, topY, colW, boxH, 4).fillAndStroke(TINT, BORDER);
  doc.roundedRect(305, topY, colW, boxH, 4).fillAndStroke(TINT, BORDER);

  doc.font(fonts.bodyBold).fontSize(8).fillColor(GOLD).text(leftTitle.toUpperCase(), 42 + pad, topY + pad);
  let ly = topY + pad + 14;
  doc.font(fonts.body).fontSize(8.5).fillColor(INK);
  for (const line of leftLines) {
    doc.text(line, 42 + pad, ly, { width: colW - pad * 2, ellipsis: true });
    ly += 13;
  }

  doc.font(fonts.bodyBold).fontSize(8).fillColor(GOLD).text(rightTitle.toUpperCase(), 305 + pad, topY + pad);
  let ry = topY + pad + 14;
  doc.font(fonts.body).fontSize(8.5).fillColor(INK);
  for (const line of rightLines) {
    doc.text(line, 305 + pad, ry, { width: colW - pad * 2, ellipsis: true });
    ry += 13;
  }

  doc.y = topY + boxH + 14;
}

function drawTwoColTableClassic(
  doc: PDFKit.PDFDocument,
  fonts: Fonts,
  headerLeft: string,
  headerRight: string,
  rows: Array<[string, string]>,
  summaryRows: SummaryRow[]
) {
  let y = doc.y;
  const x = 42;
  const w = 511;

  doc.rect(x, y, w, 22).fill(INK);
  doc.font(fonts.bodyBold).fontSize(8.5).fillColor("#FFFFFF");
  doc.text(headerLeft, x + 10, y + 6, { width: 350 });
  doc.text(headerRight, x + 360, y + 6, { width: 141, align: "right" });
  y += 22;

  rows.forEach(([desc, amt], idx) => {
    if (y > doc.page.height - 120) {
      doc.addPage();
      y = 42;
    }
    const bg = idx % 2 === 1 ? TINT : "#FFFFFF";
    doc.rect(x, y, w, 20).fillAndStroke(bg, "#E2E8F0");
    doc.font(fonts.body).fontSize(8.5).fillColor(INK);
    doc.text(desc, x + 10, y + 5, { width: 350, ellipsis: true });
    doc.text(amt, x + 360, y + 5, { width: 141, align: "right" });
    y += 20;
  });

  for (const sr of summaryRows) {
    if (y > doc.page.height - 90) {
      doc.addPage();
      y = 42;
    }
    const bg = sr.highlight ? "#FBF6EC" : "#FFFFFF";
    doc.rect(x, y, w, 22).fillAndStroke(bg, sr.highlight ? GOLD : "#E2E8F0");
    doc.font(sr.bold ? fonts.bodyBold : fonts.body).fontSize(sr.highlight ? 9.5 : 8.5).fillColor(INK);
    doc.text(sr.label, x + 10, y + 6, { width: 350, align: "right" });
    doc.text(sr.value, x + 360, y + 6, { width: 141, align: "right" });
    y += 22;
  }

  doc.y = y + 12;
}

function drawPaymentAndSignatureClassic(
  doc: PDFKit.PDFDocument,
  fonts: Fonts,
  config: Record<string, string>,
  terms?: string
) {
  if (doc.y > doc.page.height - 170) doc.addPage();

  if (config.bank_details || config.upi_id) {
    doc.font(fonts.bodyBold).fontSize(9).fillColor(INK).text("Payment & Bank Details", 42, doc.y);
    doc.moveTo(42, doc.y + 2).lineTo(220, doc.y + 2).strokeColor(GOLD).lineWidth(0.8).stroke();
    doc.y += 6;
    doc.font(fonts.body).fontSize(8.5).fillColor(INK);
    if (config.bank_details) doc.text(`Bank: ${config.bank_details}`, 42);
    if (config.bank_branch) doc.text(`Branch: ${config.bank_branch}`, 42);
    if (config.upi_id) doc.font(fonts.bodyBold).text(`UPI ID: ${config.upi_id}`, 42);
    const qrBlob = db.uploadedBlobs.get("asset:upi_qr");
    if (qrBlob) {
      if (safeImage(doc, qrBlob.buffer, 42, doc.y + 4, { fit: [75, 75] })) {
        doc.y += 84;
      }
    }
    doc.y += 8;
  }

  if (terms) {
    const clean = stripHtml(terms);
    if (clean) {
      doc.font(fonts.bodyBold).fontSize(9).fillColor(INK).text("Terms & Conditions", 42, doc.y);
      doc.moveTo(42, doc.y + 2).lineTo(220, doc.y + 2).strokeColor(GOLD).lineWidth(0.8).stroke();
      doc.y += 6;
      doc.font(fonts.body).fontSize(8).fillColor(MUTED).text(clean, 42, doc.y, { width: 360 });
    }
  }

  const sigBlob = db.uploadedBlobs.get("asset:signature");
  const sigY = Math.min(doc.page.height - 110, doc.y + 10);
  if (sigBlob) {
    safeImage(doc, sigBlob.buffer, 430, sigY - 30, { fit: [110, 38] });
  }
  doc.font(fonts.bodyBold).fontSize(8.5).fillColor(INK).text(config.architect_name || "Authorized Signatory", 390, sigY + 12, { width: 163, align: "right" });
  if (config.architect_reg_id) {
    doc.font(fonts.body).fontSize(7.5).fillColor(MUTED).text(`Reg. No: ${config.architect_reg_id}`, 390, sigY + 24, { width: 163, align: "right" });
  }
}

/* ============================================================================
 * 2. STUDIO MODERN (FULL-WIDTH NAVY BANNER + KPI CARD + BORDERLESS ROWS)
 * ============================================================================ */

function renderModernDocument(doc: PDFKit.PDFDocument, fonts: Fonts, config: Record<string, string>, model: DocModel) {
  const th = THEMES.modern;
  const pageW = doc.page.width;
  const x = 42;
  const w = pageW - 84; // 511

  // Edge-to-edge navy masthead
  doc.rect(0, 0, pageW, 118).fill(th.headerBg);
  doc.rect(0, 118, pageW, 4).fill(th.accent);

  const logoBlob = db.uploadedBlobs.get("asset:logo");
  let brandX = x;
  if (logoBlob) {
    doc.roundedRect(x, 26, 62, 62, 6).fill("#FFFFFF");
    safeImage(doc, logoBlob.buffer, x + 6, 32, { fit: [50, 50], align: "center", valign: "center" });
    brandX = x + 76;
  }

  doc
    .font(fonts.heading)
    .fontSize(17)
    .fillColor(th.headerText)
    .text(config.company_name || "ArchSpace", brandX, 28, { width: 255 });
  if (config.company_address) {
    doc
      .font(fonts.body)
      .fontSize(8)
      .fillColor(th.headerMuted)
      .text(config.company_address, brandX, doc.y + 3, { width: 255 });
  }
  const contacts = [config.company_phone, config.company_email].filter(Boolean).join("  ·  ");
  if (contacts) {
    doc.font(fonts.body).fontSize(8).fillColor(th.headerMuted).text(contacts, brandX, doc.y + 2, { width: 255 });
  }
  if (config.company_gstin) {
    doc.font(fonts.body).fontSize(7.5).fillColor("#E2C799").text(`GSTIN: ${config.company_gstin}`, brandX, doc.y + 2, { width: 255 });
  }

  // Right document identifier inside masthead
  doc
    .font(fonts.bodyBold)
    .fontSize(8)
    .fillColor("#E2C799")
    .text(model.eyebrow.toUpperCase(), 370, 28, { width: 183, align: "right" });
  doc
    .font(fonts.bodyBold)
    .fontSize(18)
    .fillColor("#FFFFFF")
    .text(model.docNumber, 370, 42, { width: 183, align: "right" });

  // Status badge pill
  const statusText = model.statusLabel.toUpperCase();
  const badgeW = Math.min(140, Math.max(66, statusText.length * 6.2 + 20));
  doc.roundedRect(553 - badgeW, 74, badgeW, 19, 9.5).fill(th.accent);
  doc
    .font(fonts.bodyBold)
    .fontSize(7.2)
    .fillColor("#FFFFFF")
    .text(statusText, 553 - badgeW, 79.5, { width: badgeW, align: "center" });

  let y = 140;

  // Compact KPI summary strip
  const kpiH = 54;
  doc.roundedRect(x, y, w, kpiH, 6).fill(th.tint);
  const cols = model.metaStrip.slice(0, 3);
  const leftAreaW = 330;
  const colW = leftAreaW / Math.max(1, cols.length);
  cols.forEach((c, idx) => {
    const cx = x + 14 + idx * colW;
    doc.font(fonts.bodyBold).fontSize(7).fillColor(th.muted).text(c.label.toUpperCase(), cx, y + 13, { width: colW - 10 });
    doc.font(fonts.bodyBold).fontSize(9.5).fillColor(th.ink).text(c.value || "-", cx, y + 26, { width: colW - 10, ellipsis: true });
    if (idx > 0) {
      doc.moveTo(cx - 6, y + 12).lineTo(cx - 6, y + kpiH - 12).strokeColor(th.border).lineWidth(0.6).stroke();
    }
  });
  // Highlighted total KPI block on right
  doc.roundedRect(x + w - 168, y + 5, 163, kpiH - 10, 5).fill(th.ink);
  doc.font(fonts.bodyBold).fontSize(7).fillColor("#E2C799").text(model.totalLabel.toUpperCase(), x + w - 156, y + 13, { width: 139, align: "right" });
  doc.font(fonts.bodyBold).fontSize(13).fillColor("#FFFFFF").text(model.totalValue, x + w - 156, y + 25, { width: 139, align: "right" });

  y += kpiH + 18;

  if (model.subjectLine) {
    doc.font(fonts.bodyBold).fontSize(9.5).fillColor(th.ink).text(model.subjectLine, x, y, { width: w });
    y = doc.y + 12;
  }

  // Two open-column info blocks with subtle left accent bar
  const infoH = Math.max(model.leftLines.length, model.rightLines.length) * 13.5 + 20;
  doc.rect(x, y, 2.5, infoH).fill(th.accent);
  doc.font(fonts.bodyBold).fontSize(7.5).fillColor(th.accent).text(model.leftTitle.toUpperCase(), x + 10, y);
  let ly = y + 14;
  model.leftLines.forEach((line, i) => {
    doc
      .font(i === 0 ? fonts.bodyBold : fonts.body)
      .fontSize(i === 0 ? 9.5 : 8.5)
      .fillColor(i === 0 ? th.ink : th.muted)
      .text(line, x + 10, ly, { width: 235, ellipsis: true });
    ly += i === 0 ? 15 : 13;
  });

  const rx = x + 266;
  doc.rect(rx, y, 2.5, infoH).fill(th.ink);
  doc.font(fonts.bodyBold).fontSize(7.5).fillColor(th.ink).text(model.rightTitle.toUpperCase(), rx + 10, y);
  let ry = y + 14;
  model.rightLines.forEach((line) => {
    doc.font(fonts.body).fontSize(8.5).fillColor(th.muted).text(line, rx + 10, ry, { width: 235, ellipsis: true });
    ry += 13;
  });

  y = Math.max(ly, ry) + 18;

  // Tables with clean borderless row striping
  for (const tbl of model.tables) {
    if (y > doc.page.height - 150) {
      doc.addPage();
      y = 48;
    }
    doc.font(fonts.bodyBold).fontSize(10.5).fillColor(th.ink).text(tbl.title, x, y);
    y += 18;

    doc.roundedRect(x, y, w, 24, 3).fill(th.ink);
    doc.font(fonts.bodyBold).fontSize(8).fillColor("#FFFFFF");
    doc.text(tbl.headerLeft.toUpperCase(), x + 12, y + 7.5, { width: 345 });
    doc.text(tbl.headerRight.toUpperCase(), x + 360, y + 7.5, { width: 139, align: "right" });
    y += 26;

    tbl.rows.forEach(([desc, amt], idx) => {
      doc.font(fonts.body).fontSize(8.5);
      const rowH = Math.max(23, doc.heightOfString(desc, { width: 340 }) + 11);
      if (y + rowH > doc.page.height - 96) {
        doc.addPage();
        y = 48;
      }
      if (idx % 2 === 1) {
        doc.rect(x, y, w, rowH).fill(th.tint);
      }
      doc.fillColor(th.ink).text(desc, x + 12, y + 6.5, { width: 340 });
      doc.font(fonts.bodyBold).text(amt, x + 360, y + 6.5, { width: 139, align: "right" });
      doc.moveTo(x, y + rowH).lineTo(x + w, y + rowH).strokeColor("#ECEFF4").lineWidth(0.5).stroke();
      y += rowH;
    });

    if (tbl.summary?.length) {
      y += 6;
      const sumW = 248;
      const sumX = x + w - sumW;
      for (const sr of tbl.summary) {
        if (y > doc.page.height - 86) {
          doc.addPage();
          y = 48;
        }
        if (sr.highlight) {
          doc.roundedRect(sumX, y, sumW, 27, 4).fill(th.highlightBg);
          doc.font(fonts.bodyBold).fontSize(9).fillColor("#E2C799").text(sr.label, sumX + 12, y + 8, { width: 118 });
          doc.font(fonts.bodyBold).fontSize(10.5).fillColor("#FFFFFF").text(sr.value, sumX + 128, y + 7.5, { width: 108, align: "right" });
          y += 30;
        } else {
          doc
            .font(sr.bold ? fonts.bodyBold : fonts.body)
            .fontSize(8.5)
            .fillColor(sr.bold ? th.ink : th.muted)
            .text(sr.label, sumX + 8, y + 5, { width: 122 });
          doc
            .font(sr.bold ? fonts.bodyBold : fonts.body)
            .fontSize(8.5)
            .fillColor(th.ink)
            .text(sr.value, sumX + 130, y + 5, { width: 110, align: "right" });
          y += 19;
          doc.moveTo(sumX + 8, y).lineTo(sumX + sumW - 8, y).strokeColor(th.border).lineWidth(0.5).stroke();
        }
      }
    }
    y += 14;
  }

  if (model.amountInWords) {
    if (y > doc.page.height - 110) {
      doc.addPage();
      y = 48;
    }
    doc.roundedRect(x, y, w, 24, 4).fillAndStroke(th.tint, th.border);
    doc
      .font(fonts.bodyItalic)
      .fontSize(8)
      .fillColor(th.ink)
      .text(`Amount in words: ${model.amountInWords}`, x + 12, y + 7.5, { width: w - 24 });
    y += 36;
  }

  drawFooterBlockThemed(doc, fonts, config, th, model, y);

  // Page numbers & bottom accent bar across all pages
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    withZeroBottomMargin(doc, () => {
      const fy = doc.page.height - 28;
      doc.rect(0, doc.page.height - 6, pageW, 6).fill(th.headerBg);
      doc.moveTo(x, fy - 7).lineTo(x + w, fy - 7).strokeColor(th.border).lineWidth(0.6).stroke();
      doc
        .font(fonts.body)
        .fontSize(7.5)
        .fillColor(th.muted)
        .text(
          `${config.company_name || "ArchSpace"}${config.company_email ? `  ·  ${config.company_email}` : ""}${config.company_phone ? `  ·  ${config.company_phone}` : ""}`,
          x,
          fy,
          { width: 390, lineBreak: false }
        );
      doc.text(`Page ${i + 1} of ${range.count}`, x + 395, fy, { width: 116, align: "right", lineBreak: false });
    });
  }
}

/* ============================================================================
 * 3. EDITORIAL ATELIER (IVORY + LORA SERIF + BRONZE HAIRLINES)
 * ============================================================================ */

function renderEditorialDocument(doc: PDFKit.PDFDocument, fonts: Fonts, config: Record<string, string>, model: DocModel) {
  const th = THEMES.editorial;
  const pageW = doc.page.width;
  const x = 48;
  const w = pageW - 96; // 499

  // Subtle warm alabaster page header tint
  doc.rect(0, 0, pageW, 134).fill(th.headerBg);

  const logoBlob = db.uploadedBlobs.get("asset:logo");
  let headerY = 30;
  if (logoBlob) {
    safeImage(doc, logoBlob.buffer, (pageW - 44) / 2, headerY, { fit: [44, 34], align: "center" });
    headerY += 40;
  }

  doc
    .font(fonts.heading)
    .fontSize(20)
    .fillColor(th.ink)
    .text((config.company_name || "ArchSpace").toUpperCase(), x, headerY, { width: w, align: "center", characterSpacing: 1.5 });
  const subParts = [config.company_address, config.company_phone, config.company_email].filter(Boolean).join("   ·   ");
  if (subParts) {
    doc
      .font(fonts.body)
      .fontSize(7.5)
      .fillColor(th.muted)
      .text(subParts, x, doc.y + 4, { width: w, align: "center" });
  }
  if (config.company_gstin) {
    doc
      .font(fonts.body)
      .fontSize(7)
      .fillColor(th.accent)
      .text(`GSTIN ${config.company_gstin}${config.architect_reg_id ? `   |   COA ${config.architect_reg_id}` : ""}`, x, doc.y + 3, {
        width: w,
        align: "center",
      });
  }

  // Double bronze hairline divider
  doc.moveTo(x, 126).lineTo(x + w, 126).strokeColor(th.accent).lineWidth(1).stroke();
  doc.moveTo(x, 129.5).lineTo(x + w, 129.5).strokeColor(th.border).lineWidth(0.5).stroke();

  let y = 148;

  // Document title & serif number
  doc.font(fonts.bodyBold).fontSize(7.5).fillColor(th.accent).text(model.eyebrow.toUpperCase(), x, y, { width: 290, characterSpacing: 1.8 });
  doc.font(fonts.heading).fontSize(22).fillColor(th.ink).text(model.title, x, y + 12, { width: 320 });

  doc.font(fonts.body).fontSize(7).fillColor(th.muted).text("STATUS", x + 340, y, { width: 159, align: "right", characterSpacing: 1.4 });
  doc.font(fonts.serif).fontSize(12).fillColor(th.accent).text(model.statusLabel.toUpperCase(), x + 340, y + 12, { width: 159, align: "right" });

  y = Math.max(doc.y, y + 40) + 12;

  // Minimal hairline-separated metadata strip
  const metaItems = [...model.metaStrip, { label: model.totalLabel, value: model.totalValue }].slice(0, 4);
  doc.moveTo(x, y).lineTo(x + w, y).strokeColor(th.border).lineWidth(0.5).stroke();
  const mw = w / metaItems.length;
  metaItems.forEach((m, i) => {
    const mx = x + i * mw;
    if (i > 0) doc.moveTo(mx, y + 8).lineTo(mx, y + 36).strokeColor(th.border).lineWidth(0.5).stroke();
    doc.font(fonts.bodyBold).fontSize(6.8).fillColor(th.muted).text(m.label.toUpperCase(), mx + (i === 0 ? 0 : 10), y + 9, { width: mw - 14, characterSpacing: 1 });
    doc
      .font(i === metaItems.length - 1 ? fonts.heading : fonts.bodyBold)
      .fontSize(i === metaItems.length - 1 ? 10.5 : 9)
      .fillColor(i === metaItems.length - 1 ? th.accent : th.ink)
      .text(m.value || "-", mx + (i === 0 ? 0 : 10), y + 21, { width: mw - 14, ellipsis: true });
  });
  y += 44;
  doc.moveTo(x, y).lineTo(x + w, y).strokeColor(th.border).lineWidth(0.5).stroke();
  y += 18;

  if (model.subjectLine) {
    doc.font(fonts.serif).fontSize(10).fillColor(th.ink).text(model.subjectLine, x, y, { width: w });
    y = doc.y + 12;
  }

  // Airy unboxed party blocks
  doc.font(fonts.bodyBold).fontSize(7).fillColor(th.accent).text(model.leftTitle.toUpperCase(), x, y, { width: 230, characterSpacing: 1.4 });
  doc.font(fonts.bodyBold).fontSize(7).fillColor(th.accent).text(model.rightTitle.toUpperCase(), x + 260, y, { width: 239, characterSpacing: 1.4 });
  y += 13;

  let ly = y;
  model.leftLines.forEach((line, i) => {
    doc
      .font(i === 0 ? fonts.heading : fonts.body)
      .fontSize(i === 0 ? 10.5 : 8.5)
      .fillColor(i === 0 ? th.ink : th.muted)
      .text(line, x, ly, { width: 235, ellipsis: true });
    ly += i === 0 ? 15 : 13;
  });
  let ry = y;
  model.rightLines.forEach((line) => {
    doc.font(fonts.body).fontSize(8.5).fillColor(th.muted).text(line, x + 260, ry, { width: 239, ellipsis: true });
    ry += 13;
  });
  y = Math.max(ly, ry) + 20;

  // Editorial tables (horizontal hairlines only)
  for (const tbl of model.tables) {
    if (y > doc.page.height - 150) {
      doc.addPage();
      y = 52;
    }
    doc.font(fonts.heading).fontSize(11).fillColor(th.ink).text(tbl.title, x, y);
    y += 18;
    doc.moveTo(x, y).lineTo(x + w, y).strokeColor(th.ink).lineWidth(1).stroke();
    doc.font(fonts.bodyBold).fontSize(7.2).fillColor(th.muted);
    doc.text(tbl.headerLeft.toUpperCase(), x, y + 6, { width: 350, characterSpacing: 1.1 });
    doc.text(tbl.headerRight.toUpperCase(), x + 355, y + 6, { width: 144, align: "right", characterSpacing: 1.1 });
    y += 21;
    doc.moveTo(x, y).lineTo(x + w, y).strokeColor(th.border).lineWidth(0.5).stroke();

    for (const [desc, amt] of tbl.rows) {
      doc.font(fonts.body).fontSize(8.8);
      const rowH = Math.max(24, doc.heightOfString(desc, { width: 345 }) + 12);
      if (y + rowH > doc.page.height - 100) {
        doc.addPage();
        y = 52;
      }
      doc.fillColor(th.ink).text(desc, x, y + 7, { width: 345 });
      doc.font(fonts.body).text(amt, x + 355, y + 7, { width: 144, align: "right" });
      y += rowH;
      doc.moveTo(x, y).lineTo(x + w, y).strokeColor("#E7E2D8").lineWidth(0.45).stroke();
    }

    if (tbl.summary?.length) {
      y += 8;
      const sumX = x + w - 255;
      const sumW = 255;
      for (const sr of tbl.summary) {
        if (y > doc.page.height - 90) {
          doc.addPage();
          y = 52;
        }
        if (sr.highlight) {
          y += 4;
          doc.rect(sumX, y, sumW, 30).fill(th.highlightBg);
          doc.moveTo(sumX, y).lineTo(sumX + sumW, y).strokeColor(th.accent).lineWidth(1).stroke();
          doc.moveTo(sumX, y + 30).lineTo(sumX + sumW, y + 30).strokeColor(th.accent).lineWidth(1).stroke();
          doc.font(fonts.bodyBold).fontSize(8).fillColor(th.accent).text(sr.label.toUpperCase(), sumX + 10, y + 10.5, { width: 120, characterSpacing: 0.8 });
          doc.font(fonts.heading).fontSize(12).fillColor(th.ink).text(sr.value, sumX + 125, y + 8, { width: 120, align: "right" });
          y += 35;
        } else {
          doc
            .font(sr.bold ? fonts.bodyBold : fonts.body)
            .fontSize(8.5)
            .fillColor(th.muted)
            .text(sr.label, sumX + 6, y + 4, { width: 125 });
          doc
            .font(sr.bold ? fonts.bodyBold : fonts.body)
            .fontSize(8.5)
            .fillColor(th.ink)
            .text(sr.value, sumX + 135, y + 4, { width: 114, align: "right" });
          y += 18;
        }
      }
    }
    y += 16;
  }

  if (model.amountInWords) {
    if (y > doc.page.height - 110) {
      doc.addPage();
      y = 52;
    }
    doc.font(fonts.serif).fontSize(8.5).fillColor(th.muted).text(`In words: ${model.amountInWords}`, x, y, { width: w });
    y = doc.y + 18;
  }

  drawFooterBlockThemed(doc, fonts, config, th, model, y, x, w);

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    withZeroBottomMargin(doc, () => {
      const fy = doc.page.height - 32;
      doc.moveTo(x, fy - 8).lineTo(x + w, fy - 8).strokeColor(th.accent).lineWidth(0.5).stroke();
      doc
        .font(fonts.serif)
        .fontSize(7.5)
        .fillColor(th.muted)
        .text(
          `${config.company_name || "ArchSpace"}${config.architect_name ? `  —  ${config.architect_name}` : ""}`,
          x,
          fy,
          { width: 380, lineBreak: false }
        );
      doc.font(fonts.body).text(`${i + 1} / ${range.count}`, x + 390, fy, { width: 109, align: "right", lineBreak: false });
    });
  }
}

/* ============================================================================
 * 4. ARCHITECTURAL BLUEPRINT (DRAFTING SHEET FRAME + TITLE BLOCK + TEAL/SLATE)
 * ============================================================================ */

function drawBlueprintFrame(doc: PDFKit.PDFDocument) {
  const m = 24;
  const fw = doc.page.width - m * 2;
  const fh = doc.page.height - m * 2;
  const th = THEMES.blueprint;

  doc.rect(m, m, fw, fh).strokeColor("#1E293B").lineWidth(0.9).stroke();
  doc.rect(m + 3, m + 3, fw - 6, fh - 6).strokeColor("#CBD5E1").lineWidth(0.4).stroke();

  // Registration corner ticks
  const t = 7;
  const corners: Array<[number, number, number, number]> = [
    [m, m, -1, -1],
    [m + fw, m, 1, -1],
    [m, m + fh, -1, 1],
    [m + fw, m + fh, 1, 1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    doc.moveTo(cx, cy).lineTo(cx + dx * t, cy).strokeColor(th.accent).lineWidth(1).stroke();
    doc.moveTo(cx, cy).lineTo(cx, cy + dy * t).strokeColor(th.accent).lineWidth(1).stroke();
  }
}

function renderBlueprintDocument(doc: PDFKit.PDFDocument, fonts: Fonts, config: Record<string, string>, model: DocModel) {
  const th = THEMES.blueprint;
  const x = 38;
  const w = doc.page.width - 76; // 519

  // Structured technical title block header
  let y = 38;
  const tbH = 74;
  doc.rect(x, y, w, tbH).fillAndStroke(th.tint, "#1E293B");
  doc.rect(x, y, 6, tbH).fill(th.accent);

  const logoBlob = db.uploadedBlobs.get("asset:logo");
  let bx = x + 16;
  if (logoBlob) {
    safeImage(doc, logoBlob.buffer, bx, y + 13, { fit: [48, 48] });
    bx += 58;
  }

  doc.font(fonts.bodyBold).fontSize(13).fillColor(th.ink).text((config.company_name || "ArchSpace").toUpperCase(), bx, y + 12, { width: 255 });
  doc.font(fonts.body).fontSize(7.5).fillColor(th.muted).text(config.company_address || "", bx, doc.y + 2, { width: 255 });
  const contactStr = [config.company_phone, config.company_email].filter(Boolean).join(" | ");
  if (contactStr) doc.text(contactStr, bx, doc.y + 2, { width: 255 });
  if (config.company_gstin) doc.font(fonts.bodyBold).fontSize(7).fillColor(th.accent).text(`GSTIN: ${config.company_gstin}`, bx, doc.y + 2, { width: 255 });

  // Right title block grid
  const gx = x + w - 186;
  doc.moveTo(gx, y).lineTo(gx, y + tbH).strokeColor("#1E293B").lineWidth(0.8).stroke();
  doc.rect(gx, y, 186, 22).fill(th.headerBg);
  doc.font(fonts.bodyBold).fontSize(7.5).fillColor("#FFFFFF").text(model.eyebrow.toUpperCase(), gx + 8, y + 7, { width: 170, align: "center", characterSpacing: 1 });

  doc.moveTo(gx, y + 48).lineTo(gx + 186, y + 48).strokeColor("#94A3B8").lineWidth(0.6).stroke();
  doc.moveTo(gx + 96, y + 22).lineTo(gx + 96, y + tbH).strokeColor("#94A3B8").lineWidth(0.6).stroke();

  doc.font(fonts.bodyBold).fontSize(6.2).fillColor(th.muted).text("SHEET / DOC NO.", gx + 7, y + 26);
  doc.font(fonts.bodyBold).fontSize(8.5).fillColor(th.ink).text(model.docNumber, gx + 7, y + 35, { width: 84, ellipsis: true });

  doc.font(fonts.bodyBold).fontSize(6.2).fillColor(th.muted).text("STATUS", gx + 103, y + 26);
  doc.font(fonts.bodyBold).fontSize(8.2).fillColor(th.accent).text(model.statusLabel.toUpperCase(), gx + 103, y + 35, { width: 78, ellipsis: true });

  doc.font(fonts.bodyBold).fontSize(6.2).fillColor(th.muted).text(model.metaStrip[1]?.label?.toUpperCase() || "DATE", gx + 7, y + 52);
  doc.font(fonts.bodyBold).fontSize(8).fillColor(th.ink).text(model.metaStrip[1]?.value || "-", gx + 7, y + 61, { width: 84, ellipsis: true });

  doc.font(fonts.bodyBold).fontSize(6.2).fillColor(th.muted).text(model.totalLabel.toUpperCase(), gx + 103, y + 52);
  doc.font(fonts.bodyBold).fontSize(8).fillColor(th.ink).text(model.totalValue, gx + 103, y + 61, { width: 78, ellipsis: true });

  y += tbH + 14;

  // Sheet title line
  doc.font(fonts.bodyBold).fontSize(13).fillColor(th.ink).text(model.title, x, y, { width: w });
  doc.moveTo(x, y + 18).lineTo(x + w, y + 18).strokeColor(th.accent).lineWidth(1.5).stroke();
  y += 28;

  if (model.subjectLine) {
    doc.font(fonts.bodyBold).fontSize(8.5).fillColor(th.accent).text(model.subjectLine, x, y, { width: w });
    y = doc.y + 10;
  }

  // Technical 2-box info grid
  const boxH = Math.max(model.leftLines.length, model.rightLines.length) * 12.5 + 26;
  const colW = (w - 10) / 2;
  doc.rect(x, y, colW, boxH).strokeColor(th.border).lineWidth(0.7).stroke();
  doc.rect(x, y, colW, 15).fill("#E2E8F0");
  doc.font(fonts.bodyBold).fontSize(7).fillColor(th.ink).text(`A  ·  ${model.leftTitle.toUpperCase()}`, x + 8, y + 4.5);

  let ly = y + 21;
  model.leftLines.forEach((line, i) => {
    doc.font(i === 0 ? fonts.bodyBold : fonts.body).fontSize(8).fillColor(th.ink).text(line, x + 8, ly, { width: colW - 16, ellipsis: true });
    ly += 12.5;
  });

  const rx = x + colW + 10;
  doc.rect(rx, y, colW, boxH).strokeColor(th.border).lineWidth(0.7).stroke();
  doc.rect(rx, y, colW, 15).fill("#E2E8F0");
  doc.font(fonts.bodyBold).fontSize(7).fillColor(th.ink).text(`B  ·  ${model.rightTitle.toUpperCase()}`, rx + 8, y + 4.5);

  let ry = y + 21;
  model.rightLines.forEach((line) => {
    doc.font(fonts.body).fontSize(8).fillColor(th.ink).text(line, rx + 8, ry, { width: colW - 16, ellipsis: true });
    ry += 12.5;
  });

  y += boxH + 16;

  // Drafting tables with crisp ruled cells
  model.tables.forEach((tbl, tIdx) => {
    if (y > doc.page.height - 150) {
      doc.addPage();
      y = 44;
    }
    doc.font(fonts.bodyBold).fontSize(8.5).fillColor(th.accent).text(`0${tIdx + 1}  /  ${tbl.title.toUpperCase()}`, x, y, { characterSpacing: 0.7 });
    y += 14;

    doc.rect(x, y, w, 20).fillAndStroke(th.headerBg, "#1E293B");
    doc.font(fonts.bodyBold).fontSize(7.5).fillColor("#FFFFFF");
    doc.text("#", x + 6, y + 6, { width: 20 });
    doc.text(tbl.headerLeft.toUpperCase(), x + 28, y + 6, { width: 340 });
    doc.text(tbl.headerRight.toUpperCase(), x + 372, y + 6, { width: 138, align: "right" });
    y += 20;

    tbl.rows.forEach(([desc, amt], idx) => {
      doc.font(fonts.body).fontSize(8);
      const rowH = Math.max(19, doc.heightOfString(desc, { width: 334 }) + 9);
      if (y + rowH > doc.page.height - 96) {
        doc.addPage();
        y = 44;
      }
      doc.rect(x, y, w, rowH).fillAndStroke(idx % 2 === 1 ? th.tint : "#FFFFFF", "#CBD5E1");
      doc.moveTo(x + 24, y).lineTo(x + 24, y + rowH).strokeColor("#E2E8F0").lineWidth(0.5).stroke();
      doc.moveTo(x + 368, y).lineTo(x + 368, y + rowH).strokeColor("#E2E8F0").lineWidth(0.5).stroke();
      doc.fillColor(th.muted).text(String(idx + 1).padStart(2, "0"), x + 6, y + 5, { width: 16 });
      doc.fillColor(th.ink).text(desc, x + 28, y + 5, { width: 334 });
      doc.font(fonts.bodyBold).fillColor(th.ink).text(amt, x + 372, y + 5, { width: 138, align: "right" });
      y += rowH;
    });

    if (tbl.summary?.length) {
      for (const sr of tbl.summary) {
        if (y > doc.page.height - 90) {
          doc.addPage();
          y = 44;
        }
        const h = sr.highlight ? 23 : 19;
        doc.rect(x, y, w, h).fillAndStroke(sr.highlight ? th.highlightBg : "#FFFFFF", sr.highlight ? th.accent : "#CBD5E1");
        doc.moveTo(x + 368, y).lineTo(x + 368, y + h).strokeColor(sr.highlight ? th.accent : "#CBD5E1").lineWidth(0.5).stroke();
        doc
          .font(sr.bold || sr.highlight ? fonts.bodyBold : fonts.body)
          .fontSize(sr.highlight ? 8.8 : 8)
          .fillColor(sr.highlight ? th.accent : th.ink)
          .text(sr.label, x + 12, y + (sr.highlight ? 7 : 5), { width: 348, align: "right" });
        doc
          .font(sr.bold || sr.highlight ? fonts.bodyBold : fonts.body)
          .fontSize(sr.highlight ? 9.2 : 8)
          .fillColor(th.ink)
          .text(sr.value, x + 372, y + (sr.highlight ? 6.5 : 5), { width: 138, align: "right" });
        y += h;
      }
    }
    y += 14;
  });

  if (model.amountInWords) {
    if (y > doc.page.height - 115) {
      doc.addPage();
      y = 44;
    }
    doc.rect(x, y, w, 21).fillAndStroke(th.tint, th.border);
    doc.font(fonts.bodyBold).fontSize(7).fillColor(th.accent).text("WORDS:", x + 8, y + 7);
    doc.font(fonts.bodyItalic).fontSize(8).fillColor(th.ink).text(model.amountInWords, x + 46, y + 6.5, { width: w - 54 });
    y += 32;
  }

  drawFooterBlockThemed(doc, fonts, config, th, model, y, x, w);

  // Drafting frame & technical footer strip on every page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    withZeroBottomMargin(doc, () => {
      drawBlueprintFrame(doc);
      const fy = doc.page.height - 38;
      doc.moveTo(x, fy - 5).lineTo(x + w, fy - 5).strokeColor("#CBD5E1").lineWidth(0.5).stroke();
      doc
        .font(fonts.body)
        .fontSize(7)
        .fillColor(th.muted)
        .text(
          `DWG: ${model.docNumber}  |  ${config.company_name || "ArchSpace"}${config.architect_reg_id ? `  |  COA: ${config.architect_reg_id}` : ""}`,
          x,
          fy,
          { width: 390, lineBreak: false }
        );
      doc.font(fonts.bodyBold).fillColor(th.ink).text(`SHEET ${i + 1} OF ${range.count}`, x + 395, fy, { width: 124, align: "right", lineBreak: false });
    });
  }
}

/* ============================================================================
 * SHARED PAYMENT / QR / TERMS / SIGNATORY BLOCK FOR MODERN, EDITORIAL, BLUEPRINT
 * ============================================================================ */

function drawFooterBlockThemed(
  doc: PDFKit.PDFDocument,
  fonts: Fonts,
  config: Record<string, string>,
  th: Theme,
  model: DocModel,
  startY: number,
  x = 42,
  w = 511
) {
  let y = startY;
  const maxContentY = doc.page.height - 54;
  const cleanTermsPreview = model.terms ? stripHtml(model.terms) : "";
  const estimatedPaymentH = model.includePaymentDetails && (config.bank_details || config.upi_id || db.uploadedBlobs.has("asset:upi_qr"))
    ? (db.uploadedBlobs.has("asset:upi_qr") ? 86 : 56)
    : 0;
  const estimatedTermsH = cleanTermsPreview ? 32 : 0;
  const neededH = Math.max(92, estimatedPaymentH + estimatedTermsH);
  if (y + neededH > maxContentY && y > 180) {
    doc.addPage();
    y = 48;
  }

  const leftW = w - 180;
  const sigX = x + leftW + 18;
  const sigW = 162;

  let leftBottom = y;

  if (model.includePaymentDetails && (config.bank_details || config.upi_id || db.uploadedBlobs.has("asset:upi_qr"))) {
    doc.font(fonts.bodyBold).fontSize(7.5).fillColor(th.accent).text("PAYMENT DETAILS", x, leftBottom, { characterSpacing: 0.9 });
    doc.moveTo(x, leftBottom + 11).lineTo(x + leftW, leftBottom + 11).strokeColor(th.border).lineWidth(0.5).stroke();
    leftBottom += 16;

    const qrBlob = db.uploadedBlobs.get("asset:upi_qr");
    const textW = qrBlob ? leftW - 72 : leftW;
    if (qrBlob) {
      safeImage(doc, qrBlob.buffer, x + leftW - 64, leftBottom, { fit: [58, 58] });
    }
    doc.font(fonts.body).fontSize(7.8).fillColor(th.ink);
    const payTop = leftBottom;
    if (config.bank_details) {
      doc.text(`Bank: ${config.bank_details}`, x, leftBottom, { width: textW });
      leftBottom = doc.y + 2;
    }
    if (config.bank_branch) {
      doc.fillColor(th.muted).text(`Branch: ${config.bank_branch}`, x, leftBottom, { width: textW });
      leftBottom = doc.y + 2;
    }
    if (config.upi_id) {
      doc.font(fonts.bodyBold).fillColor(th.ink).text(`UPI: ${config.upi_id}`, x, leftBottom, { width: textW });
      leftBottom = doc.y + 2;
    }
    if (qrBlob) leftBottom = Math.max(leftBottom, payTop + 62);
    leftBottom += 8;
  }

  const cleanTerms = model.terms ? stripHtml(model.terms) : "";
  if (cleanTerms) {
    doc.font(fonts.bodyBold).fontSize(7.5).fillColor(th.accent).text("TERMS & CONDITIONS", x, leftBottom, { characterSpacing: 0.9 });
    doc.moveTo(x, leftBottom + 11).lineTo(x + leftW, leftBottom + 11).strokeColor(th.border).lineWidth(0.5).stroke();
    leftBottom += 16;
    doc.font(fonts.body).fontSize(7.5).fillColor(th.muted).text(cleanTerms, x, leftBottom, { width: leftW });
    leftBottom = doc.y;
  }

  // Right signatory card
  const sigTop = y;
  const sigH = 88;
  if (th.id === "blueprint") {
    doc.rect(sigX, sigTop, sigW, sigH).strokeColor(th.border).lineWidth(0.7).stroke();
    doc.rect(sigX, sigTop, sigW, 14).fill("#E2E8F0");
    doc.font(fonts.bodyBold).fontSize(6.5).fillColor(th.ink).text("AUTHORIZED SIGNATORY", sigX + 6, sigTop + 4, { width: sigW - 12, align: "center" });
  } else if (th.id === "modern") {
    doc.roundedRect(sigX, sigTop, sigW, sigH, 5).fillAndStroke(th.tint, th.border);
    doc.font(fonts.bodyBold).fontSize(6.5).fillColor(th.muted).text("FOR " + (config.company_name || "ARCHSPACE").toUpperCase(), sigX + 10, sigTop + 8, { width: sigW - 20, align: "center", ellipsis: true });
  } else {
    doc.font(fonts.bodyBold).fontSize(6.8).fillColor(th.muted).text("AUTHORIZED BY", sigX + 8, sigTop + 6, { width: sigW - 16, align: "right", characterSpacing: 1 });
  }

  const sigBlob = db.uploadedBlobs.get("asset:signature");
  if (sigBlob) {
    safeImage(doc, sigBlob.buffer, sigX + 26, sigTop + 21, { fit: [110, 34], align: "center" });
  }

  const lineY = sigTop + 58;
  doc.moveTo(sigX + 14, lineY).lineTo(sigX + sigW - 14, lineY).strokeColor(th.accent).lineWidth(0.7).stroke();
  const align = th.id === "editorial" ? "right" : "center";
  doc
    .font(fonts.bodyBold)
    .fontSize(8)
    .fillColor(th.ink)
    .text(config.architect_name || "Authorized Signatory", sigX + 8, lineY + 5, { width: sigW - 16, align });
  if (config.architect_reg_id) {
    doc
      .font(fonts.body)
      .fontSize(6.8)
      .fillColor(th.muted)
      .text(`COA Reg: ${config.architect_reg_id}`, sigX + 8, lineY + 16, { width: sigW - 16, align });
  }

  doc.y = Math.max(leftBottom, sigTop + sigH) + 12;
}

function renderThemed(doc: PDFKit.PDFDocument, fonts: Fonts, config: Record<string, string>, template: Exclude<PdfTemplateId, "classic">, model: DocModel) {
  if (template === "modern") renderModernDocument(doc, fonts, config, model);
  else if (template === "editorial") renderEditorialDocument(doc, fonts, config, model);
  else renderBlueprintDocument(doc, fonts, config, model);
}

/* ============================================================================
 * PUBLIC BUILDERS
 * ============================================================================ */

export function buildQuotationPdfBuffer(
  config: Record<string, string>,
  quote: Quotation,
  specs: Array<[string, string]>,
  pricing: Array<[string, string]>,
  templateOverride?: PdfTemplateId
): Promise<Buffer> {
  const template = templateOverride || getQuotationPdfTemplate(config);

  const summary: SummaryRow[] = [];
  if (quote.discount_amount > 0) {
    summary.push({
      label: `Discount ${quote.discount_type === "percent" ? `(${quote.discount_value}%)` : ""}`.trim(),
      value: `- INR ${fmtMoney(quote.discount_amount)}`,
    });
  }
  summary.push({ label: "Subtotal", value: `INR ${fmtMoney(quote.subtotal)}`, bold: true });
  summary.push({
    label: `GST (${quote.gst_rate}%)${quote.gst_inclusive ? " (included)" : ""}`,
    value: `INR ${fmtMoney(quote.gst_amount)}`,
  });
  summary.push({
    label: "TOTAL AMOUNT",
    value: `INR ${fmtMoney(quote.total_amount)}`,
    bold: true,
    highlight: true,
  });

  if (template === "classic") {
    return collectPdf((doc) => {
      const fonts = registerFonts(doc);
      drawHeaderClassic(doc, fonts, config, "Architectural Quotation", `Quotation ${quote.quote_id}`);

      drawInfoPanelsClassic(
        doc,
        fonts,
        "Client",
        [
          quote.client_name,
          quote.client_address || "-",
          quote.client_phone ? `Ph: ${quote.client_phone}` : "",
          quote.client_email || "",
          quote.client_site ? `Site: ${quote.client_site}` : "",
        ].filter(Boolean),
        "Quotation Info",
        [
          `Quotation #: ${quote.quote_id}`,
          `Date Issued: ${quote.quote_date}`,
          `Valid Until: ${quote.valid_until || "-"}`,
          `Status: ${quote.status.toUpperCase()}`,
        ]
      );

      if (specs.length) {
        doc.font(fonts.bodyBold).fontSize(10).fillColor(INK).text("Project Specifications", 42, doc.y);
        doc.moveTo(42, doc.y + 2).lineTo(220, doc.y + 2).strokeColor(GOLD).lineWidth(0.8).stroke();
        doc.y += 8;
        drawTwoColTableClassic(doc, fonts, "Specification", "Details", specs, []);
      }

      doc.font(fonts.bodyBold).fontSize(10).fillColor(INK).text("Pricing Breakdown", 42, doc.y);
      doc.moveTo(42, doc.y + 2).lineTo(220, doc.y + 2).strokeColor(GOLD).lineWidth(0.8).stroke();
      doc.y += 8;

      drawTwoColTableClassic(
        doc,
        fonts,
        "Description",
        "Amount (INR)",
        pricing.map(([d, a]) => [d, `INR ${a}`]),
        summary
      );

      doc.font(fonts.bodyItalic).fontSize(8.5).fillColor(MUTED).text(`Amount in words: ${amountToWordsInr(quote.total_amount)}`, 42, doc.y);
      doc.y += 14;

      drawPaymentAndSignatureClassic(doc, fonts, config, config.terms_conditions);
      drawFooterClassic(doc, fonts, config);
    });
  }

  const tables: DocSectionTable[] = [];
  if (specs.length) {
    tables.push({ title: "Project Specifications", headerLeft: "Specification", headerRight: "Details", rows: specs });
  }
  tables.push({
    title: "Pricing Breakdown",
    headerLeft: "Description",
    headerRight: "Amount (INR)",
    rows: pricing.map(([d, a]) => [d, `INR ${a}`]),
    summary,
  });

  const model: DocModel = {
    eyebrow: "Architectural Quotation",
    title: `Quotation ${quote.quote_id}`,
    docNumber: quote.quote_id,
    statusLabel: quote.status,
    totalLabel: "Total Estimate",
    totalValue: `INR ${fmtMoney(quote.total_amount)}`,
    metaStrip: [
      { label: "Quotation #", value: quote.quote_id },
      { label: "Date Issued", value: quote.quote_date },
      { label: "Valid Until", value: quote.valid_until || "-" },
    ],
    leftTitle: "Prepared For",
    leftLines: [
      quote.client_name,
      quote.client_address || "-",
      quote.client_phone ? `Ph: ${quote.client_phone}` : "",
      quote.client_email || "",
      quote.client_site ? `Site: ${quote.client_site}` : "",
    ].filter(Boolean),
    rightTitle: "Quotation Summary",
    rightLines: [
      `Quotation #: ${quote.quote_id}`,
      `Date Issued: ${quote.quote_date}`,
      `Valid Until: ${quote.valid_until || "-"}`,
      `GST Rate: ${quote.gst_rate}%${quote.gst_inclusive ? " (inclusive)" : ""}`,
      `Status: ${quote.status.toUpperCase()}`,
    ],
    tables,
    amountInWords: amountToWordsInr(quote.total_amount),
    terms: config.terms_conditions,
    includePaymentDetails: true,
  };

  return collectPdf((doc) => {
    const fonts = registerFonts(doc);
    renderThemed(doc, fonts, config, template, model);
  });
}

export function buildBillPdfBuffer(
  config: Record<string, string>,
  bill: Bill,
  client: ClientUser,
  items: Array<[string, string]>,
  payments: Payment[],
  options: {
    is_final?: boolean;
    quote?: Quotation | null;
    quote_pricing_items?: Array<[string, string]> | null;
    show_quote_breakdown?: boolean;
    template?: PdfTemplateId;
  } = {}
): Promise<Buffer> {
  const template = options.template || getBillPdfTemplate(config);
  const isFinal = Boolean(options.is_final);
  const title = isFinal ? `Final GST Tax Invoice ${bill.bill_id}` : `Invoice ${bill.bill_id}`;
  const eyebrow = isFinal ? "Final GST Tax Invoice" : "Billing Invoice";
  const quote = options.quote;
  const totalForWords = isFinal && quote ? quote.total_amount : bill.total_amount;

  const tables: DocSectionTable[] = [];
  if ((isFinal || options.show_quote_breakdown) && quote && options.quote_pricing_items) {
    const summary: SummaryRow[] = [];
    if (quote.discount_amount > 0) summary.push({ label: "Discount", value: `- INR ${fmtMoney(quote.discount_amount)}` });
    summary.push({ label: "Subtotal", value: `INR ${fmtMoney(quote.subtotal)}`, bold: true });
    summary.push({ label: `GST (${quote.gst_rate}%)`, value: `INR ${fmtMoney(quote.gst_amount)}` });
    summary.push({ label: "TOTAL AMOUNT", value: `INR ${fmtMoney(quote.total_amount)}`, bold: true, highlight: true });
    tables.push({
      title: "Bill Breakdown",
      headerLeft: "Description",
      headerRight: "Price (INR)",
      rows: options.quote_pricing_items.map(([d, a]) => [d, `INR ${a}`]),
      summary,
    });
  } else {
    const summary: SummaryRow[] = [];
    if (!bill.quote_id && bill.gst_rate > 0) {
      summary.push({ label: "Subtotal", value: `INR ${fmtMoney(bill.subtotal)}` });
      summary.push({ label: `GST (${bill.gst_rate}%)`, value: `INR ${fmtMoney(bill.gst_amount)}` });
    }
    summary.push({ label: "TOTAL AMOUNT", value: `INR ${fmtMoney(bill.total_amount)}`, bold: true, highlight: true });
    tables.push({
      title: "Billing Details",
      headerLeft: "Description",
      headerRight: "Amount (INR)",
      rows: items.map(([d, a]) => [d, `INR ${a}`]),
      summary,
    });
  }

  const totalPaid = payments.reduce((s, p) => s + p.amount, 0);
  const balanceDue = Math.max(0, bill.total_amount - (isFinal ? totalPaid : bill.amount_paid));
  if (payments.length) {
    tables.push({
      title: "Payment History",
      headerLeft: "Payment Date & Method",
      headerRight: "Amount Paid",
      rows: payments.map((p) => [
        `${p.payment_date} · ${p.method || "Payment"}${p.reference_note ? ` (${p.reference_note})` : ""}`,
        `INR ${fmtMoney(p.amount)}`,
      ]),
      summary: [
        { label: "Total Paid to Date", value: `INR ${fmtMoney(isFinal ? totalPaid : bill.amount_paid)}`, bold: true },
        { label: "Balance Due", value: `INR ${fmtMoney(balanceDue)}`, bold: true, highlight: true },
      ],
    });
  }

  if (template === "classic") {
    return collectPdf((doc) => {
      const fonts = registerFonts(doc);
      drawHeaderClassic(doc, fonts, config, eyebrow, title);

      drawInfoPanelsClassic(
        doc,
        fonts,
        "Invoice To",
        [
          `${client.first_name} ${client.last_name}`,
          client.address || "-",
          client.mobile ? `Ph: ${client.mobile}` : "",
          client.email || "",
        ].filter(Boolean),
        "Bill Info",
        [
          `Invoice #: ${bill.bill_id}`,
          `Bill Date: ${bill.bill_date}`,
          bill.project_id ? `Project #: ${bill.project_id}` : "",
          bill.quote_id ? `Quotation #: ${bill.quote_id}` : "",
          `Status: ${bill.status.toUpperCase()}`,
        ].filter(Boolean)
      );

      for (const tbl of tables) {
        doc.font(fonts.bodyBold).fontSize(10).fillColor(INK).text(tbl.title, 42, doc.y);
        doc.moveTo(42, doc.y + 2).lineTo(220, doc.y + 2).strokeColor(GOLD).lineWidth(0.8).stroke();
        doc.y += 8;
        drawTwoColTableClassic(doc, fonts, tbl.headerLeft, tbl.headerRight, tbl.rows, tbl.summary || []);
        if (tbl.title !== "Payment History") {
          doc.font(fonts.bodyItalic).fontSize(8.5).fillColor(MUTED).text(`Amount in words: ${amountToWordsInr(totalForWords)}`, 42, doc.y);
          doc.y += 14;
        }
      }

      drawPaymentAndSignatureClassic(doc, fonts, config, config.bill_terms_conditions);
      drawFooterClassic(doc, fonts, config);
    });
  }

  const model: DocModel = {
    eyebrow,
    title,
    docNumber: bill.bill_id,
    statusLabel: bill.status,
    totalLabel: payments.length && balanceDue > 0 ? "Balance Due" : "Invoice Total",
    totalValue: `INR ${fmtMoney(payments.length && balanceDue > 0 ? balanceDue : totalForWords)}`,
    metaStrip: [
      { label: "Invoice #", value: bill.bill_id },
      { label: "Bill Date", value: bill.bill_date },
      { label: bill.project_id ? "Project #" : "Quotation #", value: bill.project_id || bill.quote_id || "-" },
    ],
    leftTitle: "Invoice To",
    leftLines: [
      `${client.first_name} ${client.last_name}`,
      client.address || "-",
      client.mobile ? `Ph: ${client.mobile}` : "",
      client.email || "",
    ].filter(Boolean),
    rightTitle: "Invoice Info",
    rightLines: [
      `Invoice #: ${bill.bill_id}`,
      `Bill Date: ${bill.bill_date}`,
      bill.project_id ? `Project #: ${bill.project_id}` : "",
      bill.quote_id ? `Quotation #: ${bill.quote_id}` : "",
      `Status: ${bill.status.toUpperCase()}`,
    ].filter(Boolean),
    tables,
    amountInWords: amountToWordsInr(totalForWords),
    terms: config.bill_terms_conditions,
    includePaymentDetails: true,
  };

  return collectPdf((doc) => {
    const fonts = registerFonts(doc);
    renderThemed(doc, fonts, config, template, model);
  });
}

export function buildPaymentReceiptPdfBuffer(
  config: Record<string, string>,
  bill: Bill,
  client: ClientUser,
  payment: Payment,
  totalPaidToDate: number,
  balanceDue: number,
  templateOverride?: PdfTemplateId
): Promise<Buffer> {
  const template = templateOverride || getBillPdfTemplate(config);
  const receiptNo = `RCP-${bill.bill_id}-${payment.payment_id}`;

  if (template === "classic") {
    return collectPdf((doc) => {
      const fonts = registerFonts(doc);
      drawHeaderClassic(doc, fonts, config, "Payment Receipt", `Receipt ${receiptNo}`);

      doc
        .font(fonts.bodyBold)
        .fontSize(9.5)
        .fillColor(INK)
        .text(
          `Subject: Payment received against Bill ${bill.bill_id}${bill.project_id ? ` for Project ${bill.project_id}` : ""}`,
          42,
          doc.y
        );
      doc.y += 10;

      drawInfoPanelsClassic(
        doc,
        fonts,
        "Received From",
        [
          `${client.first_name} ${client.last_name}`,
          client.address || "-",
          `Ph: ${client.mobile}`,
        ],
        "Receipt Details",
        [
          `Receipt No: ${receiptNo}`,
          `Receipt Date: ${payment.payment_date}`,
          `Bill #: ${bill.bill_id}`,
          `Method: ${payment.method || "-"}`,
          payment.reference_note ? `Reference: ${payment.reference_note}` : "",
        ].filter(Boolean)
      );

      drawTwoColTableClassic(
        doc,
        fonts,
        "Payment Description",
        "Amount (INR)",
        [[`Installment received on ${payment.payment_date}`, `INR ${fmtMoney(payment.amount)}`]],
        [
          { label: "Total Paid to Date", value: `INR ${fmtMoney(totalPaidToDate)}`, bold: true },
          { label: "Balance Due", value: `INR ${fmtMoney(balanceDue)}`, bold: true, highlight: true },
        ]
      );

      doc.font(fonts.bodyItalic).fontSize(8.5).fillColor(MUTED).text(`Amount in words: ${amountToWordsInr(payment.amount)}`, 42, doc.y);
      doc.y += 18;
      drawPaymentAndSignatureClassic(doc, fonts, config);
      drawFooterClassic(doc, fonts, config);
    });
  }

  const model: DocModel = {
    eyebrow: "Payment Receipt",
    title: `Receipt ${receiptNo}`,
    docNumber: receiptNo,
    statusLabel: "Received",
    totalLabel: "Amount Received",
    totalValue: `INR ${fmtMoney(payment.amount)}`,
    subjectLine: `Subject: Payment received against Bill ${bill.bill_id}${bill.project_id ? ` for Project ${bill.project_id}` : ""}`,
    metaStrip: [
      { label: "Receipt Date", value: payment.payment_date },
      { label: "Bill #", value: bill.bill_id },
      { label: "Method", value: payment.method || "-" },
    ],
    leftTitle: "Received From",
    leftLines: [`${client.first_name} ${client.last_name}`, client.address || "-", `Ph: ${client.mobile}`],
    rightTitle: "Receipt Details",
    rightLines: [
      `Receipt No: ${receiptNo}`,
      `Receipt Date: ${payment.payment_date}`,
      `Bill #: ${bill.bill_id}`,
      `Method: ${payment.method || "-"}`,
      payment.reference_note ? `Reference: ${payment.reference_note}` : "",
    ].filter(Boolean),
    tables: [
      {
        title: "Payment Confirmation",
        headerLeft: "Payment Description",
        headerRight: "Amount (INR)",
        rows: [[`Installment received on ${payment.payment_date}${payment.reference_note ? ` (${payment.reference_note})` : ""}`, `INR ${fmtMoney(payment.amount)}`]],
        summary: [
          { label: "Total Paid to Date", value: `INR ${fmtMoney(totalPaidToDate)}`, bold: true },
          { label: "Balance Due", value: `INR ${fmtMoney(balanceDue)}`, bold: true, highlight: true },
        ],
      },
    ],
    amountInWords: amountToWordsInr(payment.amount),
    includePaymentDetails: false,
  };

  return collectPdf((doc) => {
    const fonts = registerFonts(doc);
    renderThemed(doc, fonts, config, template, model);
  });
}

export function buildPaymentReminderPdfBuffer(
  config: Record<string, string>,
  bill: Bill,
  client: ClientUser,
  reminder: PaymentReminder,
  templateOverride?: PdfTemplateId
): Promise<Buffer> {
  const template = templateOverride || getBillPdfTemplate(config);

  if (template === "classic") {
    return collectPdf((doc) => {
      const fonts = registerFonts(doc);
      drawHeaderClassic(doc, fonts, config, "Payment Reminder", `Payment Reminder · ${bill.bill_id}`);

      drawInfoPanelsClassic(
        doc,
        fonts,
        "Client",
        [`${client.first_name} ${client.last_name}`, client.address || "-", `Ph: ${client.mobile}`],
        "Reminder Details",
        [
          `Bill #: ${bill.bill_id}`,
          `Scheduled Due Date: ${reminder.due_date}`,
          `Reminder Amount: INR ${fmtMoney(reminder.amount)}`,
          reminder.note ? `Note: ${reminder.note}` : "",
        ].filter(Boolean)
      );

      drawTwoColTableClassic(
        doc,
        fonts,
        "Scheduled Installment",
        "Amount (INR)",
        [[reminder.note || `Installment against Bill ${bill.bill_id}`, `INR ${fmtMoney(reminder.amount)}`]],
        [
          { label: "Bill Total", value: `INR ${fmtMoney(bill.total_amount)}` },
          { label: "Already Paid", value: `INR ${fmtMoney(bill.amount_paid)}` },
          { label: "Installment Due", value: `INR ${fmtMoney(reminder.amount)}`, bold: true, highlight: true },
        ]
      );

      drawPaymentAndSignatureClassic(doc, fonts, config, config.bill_terms_conditions);
      drawFooterClassic(doc, fonts, config);
    });
  }

  const model: DocModel = {
    eyebrow: "Payment Reminder",
    title: `Payment Reminder · ${bill.bill_id}`,
    docNumber: bill.bill_id,
    statusLabel: "Due Soon",
    totalLabel: "Installment Due",
    totalValue: `INR ${fmtMoney(reminder.amount)}`,
    metaStrip: [
      { label: "Bill #", value: bill.bill_id },
      { label: "Due Date", value: reminder.due_date },
      { label: "Already Paid", value: `INR ${fmtMoney(bill.amount_paid)}` },
    ],
    leftTitle: "Client",
    leftLines: [`${client.first_name} ${client.last_name}`, client.address || "-", `Ph: ${client.mobile}`],
    rightTitle: "Reminder Details",
    rightLines: [
      `Bill #: ${bill.bill_id}`,
      `Scheduled Due Date: ${reminder.due_date}`,
      `Reminder Amount: INR ${fmtMoney(reminder.amount)}`,
      reminder.note ? `Note: ${reminder.note}` : "",
    ].filter(Boolean),
    tables: [
      {
        title: "Scheduled Installment",
        headerLeft: "Description",
        headerRight: "Amount (INR)",
        rows: [[reminder.note || `Installment against Bill ${bill.bill_id}`, `INR ${fmtMoney(reminder.amount)}`]],
        summary: [
          { label: "Bill Total", value: `INR ${fmtMoney(bill.total_amount)}` },
          { label: "Already Paid", value: `INR ${fmtMoney(bill.amount_paid)}` },
          { label: "Installment Due", value: `INR ${fmtMoney(reminder.amount)}`, bold: true, highlight: true },
        ],
      },
    ],
    amountInWords: amountToWordsInr(reminder.amount),
    terms: config.bill_terms_conditions,
    includePaymentDetails: true,
  };

  return collectPdf((doc) => {
    const fonts = registerFonts(doc);
    renderThemed(doc, fonts, config, template, model);
  });
}

export function buildClientsDirectoryPdfBuffer(
  rows: Array<{
    user_id: string;
    first_name: string;
    last_name: string;
    mobile: string;
    email: string;
    project_type: string;
    quote_count: number;
    project_count: number;
    outstanding: number;
    created_at: string;
  }>
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", layout: "landscape", margin: 30 });
    const chunks: Buffer[] = [];
    doc.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const fonts = registerFonts(doc);
    doc.font(fonts.heading).fontSize(14).fillColor(INK).text("ArchSpace — Client Directory Export", 30, 30);
    doc.y += 10;

    const cols = [
      { label: "Client ID", w: 85 },
      { label: "Name", w: 120 },
      { label: "Mobile", w: 85 },
      { label: "Email", w: 135 },
      { label: "Project Type", w: 95 },
      { label: "Quotes", w: 45 },
      { label: "Projects", w: 50 },
      { label: "Outstanding (INR)", w: 75 },
      { label: "Since", w: 62 },
    ];
    let y = doc.y;
    let x = 30;
    doc.rect(30, y, 732, 20).fill("#1A365D");
    doc.font(fonts.bodyBold).fontSize(8).fillColor("#FFFFFF");
    for (const c of cols) {
      doc.text(c.label, x + 4, y + 6, { width: c.w - 8, ellipsis: true });
      x += c.w;
    }
    y += 20;

    for (const r of rows) {
      if (y > doc.page.height - 45) {
        doc.addPage();
        y = 30;
      }
      doc.rect(30, y, 732, 18).stroke("#CBD5E0");
      x = 30;
      doc.font(fonts.body).fontSize(7.5).fillColor(INK);
      const vals = [
        r.user_id,
        `${r.first_name} ${r.last_name}`,
        r.mobile || "-",
        r.email || "-",
        r.project_type || "-",
        String(r.quote_count),
        String(r.project_count),
        fmtMoney(r.outstanding),
        (r.created_at || "").slice(0, 10),
      ];
      vals.forEach((v, idx) => {
        doc.text(v, x + 4, y + 5, { width: cols[idx].w - 8, ellipsis: true });
        x += cols[idx].w;
      });
      y += 18;
    }

    doc.end();
  });
}
