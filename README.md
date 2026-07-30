# ArchSpace

A complete Python/Flask business suite for an architecture firm: Client CRM →
Quotations → Projects → Bills/Payments → Analytics Dashboard. Pure Python
stack (Flask + SQLite + ReportLab), no JS build step — Tailwind and Chart.js
load from CDN.

## Premium UI/UX + document redesign (this revision)

- **New visual identity** across the entire app: a deep navy ("ink") +
  muted brass/gold accent palette, paired typography (Lora for headings,
  Inter for UI text), refined nav bar (sticky, glassy dark app-bar with a
  gold underline), softer elevated card shadows, and a consistent
  brand-navy color for every primary button/link (previously plain
  Tailwind blue).
- Dashboard charts recolored to the same navy/gold/emerald palette.
- Login page restyled to match (navy gradient, gold accent, Lora headline).
- **Every generated PDF** (Quotation, Bill, Final GST Bill, Payment
  Receipt) got a full redesign: a letterhead header (company name + a
  right-aligned document-type eyebrow), a large serif document title,
  bordered/tinted "Client" and "Bill/Quotation Info" panels instead of
  plain paragraphs, gold hairlines under every section heading, a
  zebra-striped pricing table with a gold-highlighted total row, and a
  refined footer with a top gold rule and page numbers. Real embedded
  fonts (Lora + Instrument Sans, both open-licensed, bundled under
  `assets/fonts/`) replace the previous default Helvetica.

## Improved payment receipt PDF (this revision)

- Every payment receipt now opens with a **Subject line** ("Payment received
  against Bill INV-… for Project PRJ-…") and a Receipt No / Receipt Date
  header.
- The client/bill details are now a proper **bordered field-value table**
  (Received From, Address, Phone, Bill #, Project, Payment Method,
  Reference) instead of plain text.
- The payment amount, Total Paid to Date, and Balance Due are now one
  unified **tabular Payment Details table** (same header-row styling used
  on bills and quotations), with Amount in Words underneath.
- This applies to every receipt generated per partial payment, so a bill
  paid across several installments gets a consistently formatted receipt
  for each one.

## Full quotation breakdown on untouched bills (this revision)

- When you generate a bill and leave the auto-filled line item exactly as
  prefilled ("Project Contract Amount (balance as per Quotation …)"), the
  bill now shows the **quotation's own itemised pricing breakdown**
  (line items → Items Total → Discount → Subtotal → GST → TOTAL AMOUNT) —
  both on the bill's PDF and its detail page — instead of that one generic
  line. This applies automatically, no extra step needed.
- If you edit the line item into a custom partial description (e.g.
  "Advance payment - 40%"), the bill keeps the simple, GST-free "Billing
  Details" table as before — that distinction is what tells ArchSpace which
  view to use.
- The Final GST Bill is unaffected — it already showed this same breakdown.

## Per-payment receipts + quotation reference on bills (this revision)

- The **Generate New Bill** page and the **bill detail page** (for regular,
  non-final bills too now) both show a **Quotation Reference** panel —
  Subtotal, Discount, GST, and Total Amount straight from the linked
  quotation — for context, without adding any of that onto the bill's own
  total.
- **Every payment now gets its own Receipt PDF**, generated automatically
  the moment it's recorded. If a bill is paid across several installments,
  each installment has its own downloadable receipt (Amount Received in
  words, running Total Paid to Date / Balance Due for that bill) alongside
  the uploaded screenshot. Payment History now has separate "Screenshot" and
  "Receipt PDF" columns.
- The Final GST Bill continues to reproduce the full quotation pricing
  breakdown plus the consolidated payment history for the whole project.

## Bill PDF restructuring (this revision)

- **No Due Date anywhere on a bill** — removed from the PDF entirely (it was
  already gone from the web form).
- **Progress bills** no longer show a "Bill Breakdown" / GST table in the
  PDF. Instead there's a simple "Billing Details" table — just the line
  item(s) you typed (e.g. "Advance payment") and a TOTAL AMOUNT row, no
  GST/Subtotal — followed by an **Amount in Words** line, then Payment
  History, then Total Paid to Date / Balance Due.
- **The Final GST Bill** is the one place that still shows a full "Bill
  Breakdown", and it now reproduces the *exact* pricing table from the
  linked quotation (items, Items Total, Discount, Subtotal, GST, TOTAL
  AMOUNT) — same layout as the quotation PDF itself — with Amount in Words,
  then the **consolidated Payment History for every payment across the
  whole project**, then Total Paid to Date / Balance Due (₹0.00).
- Quotation PDFs also gained an Amount in Words line under the pricing
  table.

## Billing refinements (this revision)

- **Invoice IDs** are now short and meaningful: `INV-YYMMDD-Count`, e.g.
  `INV-260719-001`, `INV-260719-002` — a running count that resets each day.
- **Project Financial Summary** now shows the quotation's own Subtotal,
  Discount, and GST lines above Quoted Amount / Total Billed / the numbered
  Payment list / Total Received / Outstanding.
- **Generate New Bill**: the prefilled line item (description *and* amount)
  is fully editable again — nothing is locked. A read-only "Quotation
  Reference" panel (Subtotal / Discount / GST / Total Amount) is shown above
  it for context, and the GST Rate field is gone entirely when a
  quotation/project is linked, since GST is already accounted for there.
- **Bill Breakdown, restructured:**
  - Regular (progress) bills no longer show a Bill Breakdown card. Instead,
    the top of the page shows a prominent **Amount Received** card
    (paid / total, with a progress bar and balance) next to Record a
    Payment, followed by Payment History with a Sum of Payments row, and a
    closing Total Paid to Date / Bill Amount / Balance Due summary.
  - The **Final GST Bill** is the only place that still shows a full Bill
    Breakdown (Amount, Subtotal, Discount, GST, Total Amount — pulled from
    the quotation), followed by the **consolidated Payment History for the
    whole project** (every payment from every progress bill), and a closing
    Total Paid to Date / Balance Due (₹0.00) summary.

## Earlier enhancement batch

- **Login screen.** Default username `admin` / password `ArchSpace@2026`.
  Change it any time from **Settings → Login Credentials** (works on a live
  database). The very first defaults live in `db.py`
  (`DEFAULT_ADMIN_USERNAME` / `DEFAULT_ADMIN_PASSWORD`) but only take effect
  before the database has ever been created — after that, use Settings.
- **Client export** (Settings → Clients page → Export ▾) as `.xlsx` or `.pdf`,
  with every client's contact info, project type, quote/project counts and
  outstanding balance.
- **Client detail page** now shows a full "Site & Project Requirement
  Details" panel (everything captured at client creation), a "Client Since"
  date, and a "Created" column on the client list.
- **Drawings & Project Files** now roll up onto the client page too, grouped
  project-by-project, in addition to living on each project's own page.
- **Quotation version field removed** from the form, detail view and PDF.
- **Discounts** (percent or flat amount) on quotations, applied before GST
  and shown as its own line on the quotation and its PDF.
- **GST-inclusive checkbox** on quotations — check it and the number you
  type is treated as the final, tax-inclusive total; subtotal & GST are
  reverse-calculated from it.
- **Financial Summary redesign** on the project page: Quoted Amount, Total
  Billed (always equal to the quoted amount), each invoice listed as
  "Payment 1 / Payment 2 / …", Total Received, and Outstanding.
- **Billing line items are no longer typed in by hand** when a bill is
  raised against a project/quotation — the amount is read-only and pulled
  from the remaining quoted balance (enforced server-side too). The Due
  Date field was removed from the bill form.
- **Final GST Bill workflow.** Once a project's full quoted amount has been
  invoiced *and* received, a "Review & Generate Final GST Bill" button
  appears on the project page — review the consolidated numbers, then
  generate the final tax invoice.
- **Payment screenshots.** Recording a payment now accepts a screenshot of
  the transaction; the bill's Payment History has a "View" link per payment
  that opens it.
- **Search** by client name or ID added to the Quotations Ledger, Projects,
  and Bills & Invoices list pages.
- **New ID formats:** Quotations `QTDDMMYYHHMMSS`, Projects
  `PRJDDMMYYHHMMSS`, Clients `CL<mobile number>`, Invoices
  `INV-HHMMSSYYMMMDD`.
- **Dashboard overhaul:** the Financial Year filter is gone, replaced by a
  date-range picker (7/30/90 days, YTD, 12 months, all-time, or a custom
  range) plus Monthly Revenue Trend, Yearly Revenue, Monthly Average,
  Payment Methods, Quotation Funnel, and Bill Status charts.
- **Light / Dark / System theme toggle** (top right) with a firm-wide
  default settable in Settings → Dashboard Defaults.
- **"Eye" toggle** (top right, 👁️) to blur all revenue/payment figures across
  the app for privacy in shared spaces — with a firm-wide default (shown or
  hidden) also in Settings → Dashboard Defaults.

## What's new in this revision

- **Per-client folder structure.** Creating a client immediately creates a
  folder for them on disk (`Name_ClientID`), with `Quotations/`, `Bills/`,
  and `Projects/` subfolders. Every quotation PDF, bill PDF, and project file
  is saved inside that client's own folder tree — nothing lives in one big
  flat dump anymore.
- **Project drawing uploads.** Each project has a Drawings section with
  categories (Interior, Exterior, Electrical, Plumbing, Structural, Govt
  Approval, Raw DWG — plus you can add your own category on the fly). Upload
  multiple files at once per category; view, download, or delete them from
  the project page. Files are stored under
  `client_data/<Client>/Projects/<ProjectID>/Drawings/<Category>/`.
  Uploaded images are validated with Pillow so a corrupt file can't crash
  anything.
- **Searchable client picker.** The quotation and bill forms now use a
  type-ahead combobox instead of a giant dropdown — shows your most
  recently added clients by default, live-searches by name/mobile/ID as you
  type.
- **Timestamp-based quotation IDs** — `QT-DDMMYY-HHMMSS`, e.g.
  `QT-170726-143205`. *(Superseded above — quotation IDs are now
  `QTDDMMYYHHMMSS` with no separators.)*
- **Quotation → Project → Bill money flow.** When you raise a bill against a
  project, it now pulls the full contract amount straight from the linked
  quotation and pre-fills it as a single line item with GST set to 0% (the
  quotation already included GST, so it isn't re-applied). You can still
  edit the amount before saving. Record payments against it over time —
  each one reduces the balance due and appears in the bill's payment
  history and PDF. Once the balance hits zero the bill's status flips to
  **Paid** and its PDF becomes the final receipt, with every payment listed.
- **Payment reminders.** On any unpaid bill, schedule an expected
  installment (amount + due date + note). Reminders show up on the main
  dashboard sorted by due date (overdue ones highlighted), and you can
  change the date, mark one received, or cancel it — payments made through
  the normal "record a payment" flow also auto-clear matching pending
  reminders.
- **Dashboard: Project Collections + period filters.** A new table shows,
  per project, the quoted amount vs. billed vs. collected vs. pending — so
  you can see at a glance which projects still have money outstanding. A
  filter bar lets you switch between All Time, a specific Financial Year
  (Apr–Mar), or a specific month, and the revenue/quotation/bill/new-client
  counters update accordingly; the revenue chart always shows the relevant
  financial year's 12 months.
- **Client photo zoom.** Clicking the uploaded site photo on a client's page
  opens the full-size image in a new tab.
- **Cross-linking.** Every quotation now has its own detail page, and the
  client profile's Quotations/Projects/Bills stat cards and table rows link
  straight to the matching record.
- **PDF wording** — quotations say "Client:" and bills say "Invoice To:"
  instead of "Bill To:" on both.
- **Rebranded to ArchSpace**, with a small inline SVG logo in the header
  that links back to the dashboard.

## Bug fixes

- **Settings "Save" button not working properly.** The old settings page had
  the "Remove logo" / "Remove signature" buttons inside their own
  `<form>` elements *nested inside* the main settings `<form>`. Nested
  forms aren't valid HTML — browsers silently close the outer form when
  they hit the inner one, which meant the final Save button ended up
  outside the form it was supposed to submit and did nothing. Fixed by
  removing those nested forms entirely; logo/signature removal is now a
  small AJAX call from a plain button, and the Save button submits its own
  single, un-nested form correctly.
- **Long folder/file names breaking on unzip (Windows).** The project root
  is now a short name (`archspace/` instead of `architecture_firm_suite/`),
  client folder names are capped and slugified (`FirstLast_ClientID`,
  ~30 chars), drawing category folder names are similarly capped, and
  uploaded filenames are sanitized and shortened before saving. Combined,
  this keeps every path in the project well under Windows' ~260-character
  path limit even several folders deep.

## Tech stack

- **Backend:** Flask (blueprints per module), SQLite (via stdlib `sqlite3`)
- **PDFs:** ReportLab
- **Frontend:** Jinja2 templates + Tailwind CDN + Chart.js CDN (no build step)
- **Image validation:** Pillow

## Project layout

```
archspace/
├── app.py                     # App factory, firm-asset routes, entrypoint
├── config.py                   # Paths & upload limits
├── db.py                       # Connection helper, schema init, ID generation
├── schema.sql                   # Full DB schema
├── requirements.txt
├── blueprints/
│   ├── dashboard.py             # Analytics + FY/month filters
│   ├── users.py                 # Client CRM + folder tree + search API
│   ├── quotations.py            # Builder + workflow + detail page + conversion
│   ├── projects.py              # Tracking + milestones + drawing files
│   ├── bills.py                  # Billing + payments + reminders
│   └── admin.py                   # Firm settings
├── utils/
│   ├── helpers.py                # Formatting, status badges, FY/month math
│   ├── storage.py                 # Per-client folder tree, filename safety
│   ├── pdf_common.py              # Shared PDF styles/footer/watermark
│   ├── pdf_quotation.py           # Quotation PDF renderer
│   └── pdf_bill.py                 # Bill PDF renderer
├── templates/                     # Jinja2 templates (Tailwind classes)
├── static/js/client_picker.js      # Searchable client combobox widget
├── instance/                        # SQLite DB lives here (created at runtime)
├── assets/                           # Firm logo / signature
└── client_data/                       # Every client's Quotations/Bills/Projects
    └── _unassigned/                    # Quotations not linked to a CRM client
```

## Setup

```bash
cd archspace
python3 -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
python app.py
```

Then open **http://127.0.0.1:5000**. The SQLite database, default settings,
and folder structure are created automatically on first run.

## Suggested first steps

1. Go to **Settings** and fill in your company name, GSTIN, bank details,
   and upload your logo + signature.
2. Add a **Client** — their folder tree is created immediately.
3. Build a **Quotation** for them, mark it **Sent**, then **Accepted**.
4. Click **→ Convert to Project**. Default milestones are ready to check
   off, and you can start uploading drawings by category.
5. From the project page, click **New Bill** — the full quoted amount
   pre-fills automatically. Record payments as they come in; schedule
   payment reminders for planned installments.
6. Check the **Dashboard** — filter by financial year or month, and see
   the Project Collections table and upcoming reminders.

## Notes & design decisions

- No authentication layer, per request — this runs as a single internal
  workspace tool. Put it behind a reverse proxy with basic auth (or add
  `flask-login`) before exposing it beyond your own machine.
- A client's folder is created once, at signup, and stays fixed even if you
  edit their name later (only the displayed name in the UI changes) — this
  avoids having to rewrite every stored file path if a name is corrected.
- Deletion is intentionally guarded: you can't delete a client with
  projects/bills, a project with bills, a bill with recorded payments, or a
  quotation that's already been converted. Files on disk are left in place
  even after deleting a database record, in case you need them back.
- All money fields are stored as plain `REAL` in SQLite and formatted with
  Python on display; there's no currency/locale conversion beyond the ₹
  symbol used in templates.
