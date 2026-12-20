import nodemailer, { type SendMailOptions } from "nodemailer";
import { db, getConfigObject } from "./store.js";
import { isEmailConfigured, isWhatsappConfigured } from "./helpers.js";
import { getEmailTemplate, resolveEmailTemplate, type EmailTemplateId } from "./templates.js";

export type EmailCategory = "quotation" | "bill" | "receipt" | "reminder" | "project_file" | "test" | "general";

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface SendEmailOptions {
  to: string;
  cc?: string;
  subject: string;
  message: string;
  attachments?: EmailAttachment[];
  category?: EmailCategory;
  refId?: string;
  amountLabel?: string;
  amountValue?: string;
  dueDate?: string;
  clientName?: string;
  templateOverride?: EmailTemplateId;
}

function escapeHtml(s: string): string {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const CATEGORY_LABELS: Record<EmailCategory, { kicker: string; badgeBg: string; badgeInk: string }> = {
  quotation: { kicker: "Architectural Quotation", badgeBg: "#EEF2F6", badgeInk: "#1D3557" },
  bill: { kicker: "Billing Invoice", badgeBg: "#EEF2F6", badgeInk: "#1D3557" },
  receipt: { kicker: "Payment Receipt", badgeBg: "#ECFDF5", badgeInk: "#065F46" },
  reminder: { kicker: "Payment Reminder", badgeBg: "#FEF3C7", badgeInk: "#92400E" },
  project_file: { kicker: "Project Deliverable", badgeBg: "#EEF2FF", badgeInk: "#3730A3" },
  test: { kicker: "System Test Email", badgeBg: "#F1F5F9", badgeInk: "#334155" },
  general: { kicker: "Studio Message", badgeBg: "#EEF2F6", badgeInk: "#1D3557" },
};

export interface RenderEmailContext {
  config: Record<string, string>;
  subject: string;
  message: string;
  logoSrc?: string;
  template?: EmailTemplateId;
  category?: EmailCategory;
  refId?: string;
  amountLabel?: string;
  amountValue?: string;
  dueDate?: string;
  clientName?: string;
  attachmentNames?: string[];
}

function buildSummaryRows(ctx: RenderEmailContext): Array<{ label: string; value: string; highlight?: boolean }> {
  const rows: Array<{ label: string; value: string; highlight?: boolean }> = [];
  if (ctx.refId) rows.push({ label: "Reference", value: ctx.refId });
  if (ctx.clientName) rows.push({ label: "Client", value: ctx.clientName });
  if (ctx.dueDate) rows.push({ label: ctx.category === "receipt" ? "Payment Date" : "Date / Due", value: ctx.dueDate });
  if (ctx.amountValue) {
    rows.push({
      label: ctx.amountLabel || (ctx.category === "receipt" ? "Amount Received" : ctx.category === "reminder" ? "Amount Due" : "Total Amount"),
      value: ctx.amountValue,
      highlight: true,
    });
  }
  return rows;
}

export function renderEmailHtml(ctx: RenderEmailContext): string {
  const { config } = ctx;
  const tpl = ctx.template ? resolveEmailTemplate(ctx.template) : getEmailTemplate(config);
  const firmName = (config.company_name || "ArchSpace").trim();
  const architectName = (config.architect_name || "").trim();
  const regId = (config.architect_reg_id || "").trim();
  const cat = CATEGORY_LABELS[ctx.category || "general"] || CATEGORY_LABELS.general;
  const messageHtml = escapeHtml(ctx.message || "").replace(/\r?\n/g, "<br>");
  const summaryRows = buildSummaryRows(ctx);
  const attNames = (ctx.attachmentNames || []).filter(Boolean);

  const footerParts = [
    config.company_name,
    config.company_address,
    config.company_phone ? `Phone: ${config.company_phone}` : "",
    config.company_email ? `Email: ${config.company_email}` : "",
  ].filter(Boolean);

  // 1. CLASSIC (ORIGINAL FORMAT — PRESERVED VERBATIM)
  if (tpl === "classic") {
    const logoHtml = ctx.logoSrc
      ? `<div style="margin-bottom:14px;"><img src="${escapeHtml(ctx.logoSrc)}" alt="${escapeHtml(firmName)}" style="max-height:56px;width:auto;"></div>`
      : "";
    return `<!DOCTYPE html>
<html>
<body style="font-family:Arial,Helvetica,sans-serif;background:#f8fafc;margin:0;padding:24px;color:#1e293b;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
    <div style="padding:20px 24px;border-bottom:2px solid #B08D57;background:#ffffff;">
      ${logoHtml}
      <div style="font-size:16px;font-weight:700;color:#0f172a;">${escapeHtml(firmName)}</div>
    </div>
    <div style="padding:24px;font-size:14px;line-height:1.6;color:#334155;">
      ${messageHtml}
    </div>
    <div style="padding:14px 24px;background:#f1f5f9;font-size:11px;color:#64748b;line-height:1.5;">
      ${footerParts.map((p) => escapeHtml(p)).join(" · ")}
    </div>
  </div>
</body>
</html>`;
  }

  // 2. STUDIO MODERN (NAVY MASTHEAD + SUMMARY CARD + BRONZE ACCENT)
  if (tpl === "modern") {
    const logoBlock = ctx.logoSrc
      ? `<td style="padding-right:14px;vertical-align:middle;width:54px;">
           <div style="background:#ffffff;border-radius:8px;padding:5px;display:inline-block;">
             <img src="${escapeHtml(ctx.logoSrc)}" alt="${escapeHtml(firmName)}" style="max-height:42px;max-width:44px;display:block;">
           </div>
         </td>`
      : "";

    const summaryCardHtml = summaryRows.length
      ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:20px 0 6px 0;background:#f8fafc;border:1px solid #dce3ec;border-radius:8px;overflow:hidden;">
           <tr>
             ${summaryRows
               .map(
                 (r, i) => `<td style="padding:12px 14px;${i > 0 ? "border-left:1px solid #dce3ec;" : ""}vertical-align:top;">
                   <div style="font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;margin-bottom:4px;">${escapeHtml(r.label)}</div>
                   <div style="font-size:${r.highlight ? "15px" : "13px"};font-weight:700;color:${r.highlight ? "#1D3557" : "#0f172a"};">${escapeHtml(r.value)}</div>
                 </td>`
               )
               .join("")}
           </tr>
         </table>`
      : "";

    const attachmentHtml = attNames.length
      ? `<div style="margin-top:18px;padding:10px 14px;background:#fefaf3;border:1px solid #ead8b8;border-radius:6px;font-size:12px;color:#5a4626;">
           <strong style="color:#8a622a;">Attached ${attNames.length === 1 ? "Document" : "Documents"}:</strong> ${attNames.map((n) => escapeHtml(n)).join(", ")}
         </div>`
      : "";

    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#eef2f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#eef2f6;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" width="600" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #d7dfe9;">
          <tr>
            <td style="background:#1D3557;padding:24px 28px;border-bottom:4px solid #A67C44;">
              <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
                <tr>
                  ${logoBlock}
                  <td style="vertical-align:middle;">
                    <div style="font-size:18px;font-weight:700;color:#ffffff;letter-spacing:-0.01em;">${escapeHtml(firmName)}</div>
                    ${architectName ? `<div style="font-size:11px;color:#cbd5e1;margin-top:2px;">${escapeHtml(architectName)}${regId ? ` · COA ${escapeHtml(regId)}` : ""}</div>` : ""}
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    <span style="display:inline-block;padding:4px 10px;border-radius:4px;background:rgba(166,124,68,0.22);border:1px solid rgba(226,199,153,0.45);font-size:10px;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:#f3dfc1;">
                      ${escapeHtml(cat.kicker)}
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 28px 24px 28px;">
              <div style="font-size:17px;font-weight:700;color:#0f172a;margin-bottom:14px;line-height:1.35;">${escapeHtml(ctx.subject || firmName)}</div>
              <div style="font-size:14px;line-height:1.65;color:#334155;">${messageHtml}</div>
              ${summaryCardHtml}
              ${attachmentHtml}
              <div style="margin-top:24px;padding-top:16px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;line-height:1.5;">
                Please reply directly to this email if you have any questions or would like to discuss next steps.
              </div>
            </td>
          </tr>
          <tr>
            <td style="background:#f8fafc;padding:16px 28px;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;line-height:1.6;">
              <div style="font-weight:700;color:#1D3557;margin-bottom:2px;">${escapeHtml(firmName)}${config.company_gstin ? ` · <span style="font-weight:400;color:#64748b;">GSTIN: ${escapeHtml(config.company_gstin)}</span>` : ""}</div>
              <div>${[config.company_address, config.company_phone, config.company_email].filter(Boolean).map((p) => escapeHtml(p)).join(" · ")}</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  // 3. EDITORIAL LETTER (WARM PAPER + SERIF MASTHEAD + BRONZE HAIRLINES)
  if (tpl === "editorial") {
    const logoHtml = ctx.logoSrc
      ? `<div style="margin-bottom:10px;"><img src="${escapeHtml(ctx.logoSrc)}" alt="${escapeHtml(firmName)}" style="max-height:44px;width:auto;"></div>`
      : "";

    const detailStrip = summaryRows.length
      ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:22px 0;border-left:3px solid #9C7540;background:#faf7f1;">
           <tr>
             <td style="padding:14px 18px;">
               ${summaryRows
                 .map(
                   (r) => `<div style="font-size:12px;line-height:1.8;color:#57534e;">
                     <span style="text-transform:uppercase;letter-spacing:0.08em;font-size:10px;color:#9C7540;font-weight:700;display:inline-block;min-width:110px;">${escapeHtml(r.label)}</span>
                     <span style="color:#1c1917;font-weight:${r.highlight ? "700" : "600"};">${escapeHtml(r.value)}</span>
                   </div>`
                 )
                 .join("")}
             </td>
           </tr>
         </table>`
      : "";

    const attachmentHtml = attNames.length
      ? `<div style="margin-top:16px;font-size:12px;color:#78716c;font-style:italic;">
           Enclosed: ${attNames.map((n) => escapeHtml(n)).join(" · ")}
         </div>`
      : "";

    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f4f0e8;font-family:Georgia,'Times New Roman',serif;color:#1c1917;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#f4f0e8;padding:30px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" width="580" style="max-width:580px;width:100%;background:#fffefb;border:1px solid #dfd8ca;">
          <tr>
            <td style="padding:32px 36px 20px 36px;text-align:center;">
              ${logoHtml}
              <div style="font-size:20px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#1c1917;">${escapeHtml(firmName)}</div>
              <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:10px;letter-spacing:0.18em;text-transform:uppercase;color:#9C7540;margin-top:8px;">
                ${escapeHtml(cat.kicker)}
              </div>
              <div style="border-top:1px solid #9C7540;border-bottom:1px solid #dfd8ca;height:3px;margin:18px auto 0 auto;width:100%;"></div>
            </td>
          </tr>
          <tr>
            <td style="padding:12px 36px 28px 36px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
              <div style="font-family:Georgia,'Times New Roman',serif;font-size:18px;color:#1c1917;margin-bottom:16px;line-height:1.4;">${escapeHtml(ctx.subject || firmName)}</div>
              <div style="font-size:14px;line-height:1.75;color:#44403c;">${messageHtml}</div>
              ${detailStrip}
              ${attachmentHtml}
              <div style="margin-top:28px;border-top:1px solid #e7e1d5;padding-top:14px;text-align:center;font-size:11px;color:#78716c;line-height:1.6;">
                ${architectName ? `<div style="font-family:Georgia,'Times New Roman',serif;color:#1c1917;font-size:12px;margin-bottom:3px;">${escapeHtml(architectName)}${regId ? ` · COA ${escapeHtml(regId)}` : ""}</div>` : ""}
                <div>${footerParts.map((p) => escapeHtml(p)).join(" · ")}</div>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  // 4. DARK EXECUTIVE (SLATE OUTER FRAME + LUMINOUS WHITE PANE + GOLD ACCENTS)
  const logoHtml = ctx.logoSrc
    ? `<td style="padding-right:12px;vertical-align:middle;width:52px;">
         <img src="${escapeHtml(ctx.logoSrc)}" alt="${escapeHtml(firmName)}" style="max-height:40px;max-width:44px;border-radius:4px;background:#ffffff;padding:3px;display:block;">
       </td>`
    : "";

  const summaryTable = summaryRows.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:20px 0 8px 0;background:#0f172a;border-radius:8px;overflow:hidden;">
         <tr>
           ${summaryRows
             .map(
               (r, i) => `<td style="padding:12px 14px;${i > 0 ? "border-left:1px solid #334155;" : ""}vertical-align:top;">
                 <div style="font-size:10px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#c8a46b;margin-bottom:3px;">${escapeHtml(r.label)}</div>
                 <div style="font-size:${r.highlight ? "15px" : "13px"};font-weight:700;color:#ffffff;">${escapeHtml(r.value)}</div>
               </td>`
             )
             .join("")}
         </tr>
       </table>`
    : "";

  const attHtml = attNames.length
    ? `<div style="margin-top:16px;padding:10px 14px;background:#f1f5f9;border-left:3px solid #c8a46b;font-size:12px;color:#334155;">
         <strong>Attachments:</strong> ${attNames.map((n) => escapeHtml(n)).join(", ")}
       </div>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e2e8f0;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:#0f172a;padding:30px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" width="600" style="max-width:600px;width:100%;border-radius:10px;overflow:hidden;border:1px solid #334155;background:#1e293b;">
          <tr>
            <td style="padding:22px 26px;background:#1e293b;border-bottom:3px solid #c8a46b;">
              <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
                <tr>
                  ${logoHtml}
                  <td style="vertical-align:middle;">
                    <div style="font-size:17px;font-weight:700;color:#f8fafc;">${escapeHtml(firmName)}</div>
                    <div style="font-size:10px;letter-spacing:0.12em;text-transform:uppercase;color:#c8a46b;margin-top:2px;">${escapeHtml(cat.kicker)}</div>
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    ${ctx.refId ? `<span style="font-size:11px;font-family:monospace;color:#cbd5e1;background:#0f172a;border:1px solid #334155;padding:4px 8px;border-radius:4px;">${escapeHtml(ctx.refId)}</span>` : ""}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 26px;background:#ffffff;color:#1e293b;">
              <div style="font-size:16px;font-weight:700;color:#0f172a;margin-bottom:14px;">${escapeHtml(ctx.subject || firmName)}</div>
              <div style="font-size:14px;line-height:1.65;color:#334155;">${messageHtml}</div>
              ${summaryTable}
              ${attHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 26px;background:#1e293b;font-size:11px;color:#94a3b8;line-height:1.6;">
              <div style="color:#f8fafc;font-weight:600;margin-bottom:2px;">${escapeHtml(firmName)}${architectName ? ` · ${escapeHtml(architectName)}` : ""}${regId ? ` (${escapeHtml(regId)})` : ""}</div>
              <div>${[config.company_address, config.company_phone, config.company_email].filter(Boolean).map((p) => escapeHtml(p)).join(" · ")}</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendEmailWithConfig(opts: SendEmailOptions): Promise<void> {
  const config = getConfigObject();
  if (!isEmailConfigured(config)) {
    throw new Error("SMTP is not configured. Save your SMTP host, username, and password in Settings → Email & WhatsApp.");
  }

  const to = String(opts.to || "").trim();
  if (!to) {
    throw new Error("Recipient email address is required.");
  }

  const port = Number(config.smtp_port || 587) || 587;
  const useSecure = port === 465;
  const useTls = config.smtp_use_tls !== "0";

  const transporter = nodemailer.createTransport({
    host: config.smtp_host.trim(),
    port,
    secure: useSecure,
    requireTLS: !useSecure && useTls,
    auth: {
      user: config.smtp_username.trim(),
      pass: config.smtp_password,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });

  const fromEmail = (config.smtp_from_email || config.company_email || config.smtp_username).trim();
  const firmName = (config.company_name || "ArchSpace").trim();
  const fromHeader = firmName ? `"${firmName.replace(/"/g, "")}" <${fromEmail}>` : fromEmail;

  const attachments: NonNullable<SendMailOptions["attachments"]> = [];
  if (opts.attachments?.length) {
    for (const att of opts.attachments) {
      attachments.push({
        filename: att.filename,
        content: att.content,
        contentType: att.contentType,
      });
    }
  }

  const emailLogoBlob = db.uploadedBlobs.get("asset:email_logo") || db.uploadedBlobs.get("asset:logo");
  let logoSrc: string | undefined;
  if (emailLogoBlob) {
    attachments.push({
      filename: emailLogoBlob.originalname || "logo.png",
      content: emailLogoBlob.buffer,
      contentType: emailLogoBlob.mimetype,
      cid: "archspace_firm_logo",
    });
    logoSrc = "cid:archspace_firm_logo";
  }

  const subject = opts.subject || `Message from ${firmName}`;
  const html = renderEmailHtml({
    config,
    subject,
    message: opts.message || "",
    logoSrc,
    template: opts.templateOverride,
    category: opts.category,
    refId: opts.refId,
    amountLabel: opts.amountLabel,
    amountValue: opts.amountValue,
    dueDate: opts.dueDate,
    clientName: opts.clientName,
    attachmentNames: opts.attachments?.map((a) => a.filename),
  });

  await transporter.sendMail({
    from: fromHeader,
    to,
    cc: opts.cc?.trim() || undefined,
    subject,
    text: opts.message || "",
    html,
    attachments,
  });
}

export interface SendWhatsappOptions {
  to: string;
  message: string;
  attachment?: {
    filename: string;
    content: Buffer;
    mimeType: string;
  };
}

export async function sendWhatsappWithConfig(opts: SendWhatsappOptions): Promise<void> {
  const config = getConfigObject();
  if (!isWhatsappConfigured(config)) {
    throw new Error(
      "WhatsApp Cloud API is not configured. Save your Phone Number ID and Access Token in Settings → Email & WhatsApp."
    );
  }

  const digits = String(opts.to || "").replace(/[^\d]/g, "");
  if (!digits) {
    throw new Error("Recipient phone number (with country code) is required.");
  }

  const phoneNumberId = config.whatsapp_phone_number_id.trim();
  const accessToken = config.whatsapp_access_token.trim();
  const baseUrl = `https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}`;

  if (opts.attachment) {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", opts.attachment.mimeType);
    const blob = new Blob([new Uint8Array(opts.attachment.content)], { type: opts.attachment.mimeType });
    form.append("file", blob, opts.attachment.filename);

    const mediaRes = await fetch(`${baseUrl}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
      body: form,
    });
    const mediaJson = (await mediaRes.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
    if (!mediaRes.ok || !mediaJson.id) {
      throw new Error(mediaJson.error?.message || `WhatsApp media upload failed (${mediaRes.status}).`);
    }

    const isImage = opts.attachment.mimeType.startsWith("image/");
    const msgPayload = isImage
      ? {
          messaging_product: "whatsapp",
          to: digits,
          type: "image",
          image: { id: mediaJson.id, caption: opts.message || opts.attachment.filename },
        }
      : {
          messaging_product: "whatsapp",
          to: digits,
          type: "document",
          document: {
            id: mediaJson.id,
            filename: opts.attachment.filename,
            caption: opts.message || opts.attachment.filename,
          },
        };

    const msgRes = await fetch(`${baseUrl}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(msgPayload),
    });
    const msgJson = (await msgRes.json().catch(() => ({}))) as { error?: { message?: string } };
    if (!msgRes.ok) {
      throw new Error(msgJson.error?.message || `WhatsApp message send failed (${msgRes.status}).`);
    }
    return;
  }

  const msgRes = await fetch(`${baseUrl}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: digits,
      type: "text",
      text: { body: opts.message || "Hello from ArchSpace" },
    }),
  });
  const msgJson = (await msgRes.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!msgRes.ok) {
    throw new Error(msgJson.error?.message || `WhatsApp send failed (${msgRes.status}).`);
  }
}
