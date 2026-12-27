# ArchSpace

A complete business suite for architecture and interior design studios: **Client CRM → Quotations → Projects → Bills & Payments → Payment Receipts → Reminders → Reports & Analytics Dashboard**.

Built with **Node.js, TypeScript, Express, EJS, PDFKit, ExcelJS, and PostgreSQL (Drizzle ORM)**. Runs smoothly both hosted and **locally/offline** on your own computer.

---

## Key Features

### 1. Client CRM & Expanded Site / Project Intake
- Structured 3-section client form (**Contact Information**, **Site & Project Details**, and **Requirements & Site Reference**) with inline client-side & server-side validation, live mobile digit counter, duplicate mobile warnings, and site photo upload with instant preview/remove controls.
- Rich **Site & Project Details** organized into three clear subsections:
  - **Project Scope & Program:** Project Type, multi-select Scope of Work, Floors / Levels, Parking Requirement, and Rooms / Key Spaces.
  - **Site Specifications & Location:** Footprint Area, Plot Dimensions (`W × D`), Site Facing / Direction, Road Width / Frontage, Property Status, Site Location, Landmark / Access Notes, and Existing Structure / Condition.
  - **Budget, Timeline & Site Visit:** Client Budget Range (approx.), Target Timeline, Site Visit Status, Preferred / Scheduled Site Visit Date, and Lead / Referral Source.
- **Customizable Quick-Select Presets:** Every chip-based field ships with practical studio defaults and an inline **`+ Add`** button to save new reusable presets (stored safely in `system_config` for full backup/restore compatibility).
- **Automatic Sync to Quotations & Projects:**
  - Client-facing Site & Project Details flow automatically into **Quotation Detail** and **Quotation PDFs** (deduplicated against manual specs). Internal fields (`Budget Range`, `Lead Source`, `Site Visit Status`, `Visit Date`, `Target Timeline`) are kept **off** client-facing PDFs.
  - Linked **Project Detail** pages display a **Site & Project Profile** card (including Scope/Room tags, site specifications, visit status badge, target timeline, landmark, existing structure, and site reference photo) and support searching projects by project type, scope, landmark, and rooms/spaces.
- **Directory Controls & Exports:** Pagination, search across extended fields, filters, sorting, and Admin **Excel (`.xlsx`) / PDF** directory exports.

### 2. Quotations, Approvals & PDF Generation
- Custom line-item specifications + pricing breakdown, percent/flat **discounts**, **GST-inclusive** reverse calculation, and Amount in Words.
- Status workflow (`draft → sent → accepted / rejected / expired`) with optional admin send-approval requests.
- **PDF Templates** (customizable in Settings → Templates) with embedded open-licensed fonts (`assets/fonts/`) and built-in **PDF.js** preview support.
- One-tap **PDF (opens in new tab)**, **Share** (native Web Share API on mobile), **Email**, and **WhatsApp** actions (Email and WhatsApp buttons appear automatically only when enabled in Settings).
- **Convert Accepted Quotation → Project** (enforced both in UI and server-side; requires `projects` write access).

### 3. Projects, Milestones & Drawings
- Progress tracking (`0–100%`) auto-updated as milestones are checked off.
- Categorized **Drawings & Project Files** uploads (`Interior`, `Exterior`, `Electrical`, `Plumbing`, `Structural`, `Govt Approval`, `Raw DWG`, plus custom categories), rolled up on both the Project and Client detail pages.
- Full **Financial Summary** linking quoted subtotal/discount/GST, progress invoices, total received, outstanding balance, and Final GST Bill settlement workflow.

### 4. Billing, Payments, Receipts & Reminders
- Short daily invoice IDs (`INV-YYMMDD-NNN`) with automatic quotation pricing breakdown when untouched or clean progress billing details when customized.
- Partial payment recording with optional **payment proof screenshots** and auto-generated **Receipt PDFs** for every installment.
- **Final GST Bill** workflow once full quoted amount is received, consolidating the quotation breakdown and all project payments.
- Dedicated **Reminders** tab and dashboard alerts for upcoming and overdue payment installments, plus a persistent **Notification Center** where **Clear / Mark as Read** stays cleared across page reloads and devices.

### 5. Modular Role-Based Access Control (RBAC)
- Manage team accounts from **Team** with module-level permissions (`None`, `Read`, `Read / Write`) across Clients, Quotations, Projects, Bills, Reports, Settings, Team, and Backup.
- **Quotation Only** preset:
  - Can view, create, and edit Clients (**cannot delete** Clients).
  - Hides `Projects` and `Outstanding` columns, KPIs, filters (`With Active Projects`, `With Dues`, `No Projects`), and related sorts on Clients.
  - Cannot convert quotations into projects (blocked in both UI and server).
  - Hides quotation total amounts on the main **Quotations** list and keeps monetary amounts hidden on the **Dashboard**.

### 6. Dashboard, Privacy & Appearance
- Date-range filters (`7 / 30 / 90 days`, `YTD`, `12 months`, `All Time`, custom range) with revenue trends, payment methods, quotation funnel, and bill status insights.
- **Light / Dark / System** theme toggle and an **Eye (privacy blur)** toggle to mask financial figures in shared spaces, with firm-wide defaults in Settings.

### 7. Backup & Restore (Local ZIP + Optional Google Drive)
- Full **ZIP Backup & Restore** compatible with both legacy and current backups (preserves database records, firm branding assets, client site photos, project drawings, RBAC rules, notification dismissals, custom client presets, and extended client site metadata).
- Optional **Google Drive Backup** (least-privilege `drive.file` scope) with both **scheduled auto-backup** and an on-the-fly **Back Up Now to Drive** button.

---

## Tech Stack

- **Runtime:** Node.js 20+ (TypeScript, ESM)
- **Web Server & Views:** Express 4, EJS templates, `express-session` (PostgreSQL session store)
- **Database:** PostgreSQL 14+ with Drizzle ORM (`drizzle-orm/node-postgres`, `drizzle-kit`)
- **Documents & Files:** PDFKit, `pdfjs-dist` (bundled locally), ExcelJS, AdmZip, Multer
- **Auth & Security:** `bcryptjs` password hashing, server-side sessions, modular RBAC middleware
- **Optional Integrations:** Nodemailer (SMTP Email), WhatsApp links/API, Google Drive API (`drive.file`)

---

## Project Layout

```text
archspace/
├── server.ts                    # Express server, static/font/PDF.js mounts, routes
├── package.json
├── tsconfig.json
├── .env.example                 # Template for local/offline environment variables
├── assets/fonts/                # Bundled open-licensed PDF fonts (Lora, Instrument Sans)
├── public/                      # Static public assets
├── static/js/                   # Client-side scripts (picker, share, Drive backup, etc.)
├── views/                       # EJS templates (dashboard, users, quotations, projects, bills, admin, team)
└── src/
    ├── client_meta.ts           # Extended Client Site & Project metadata + PDF spec builder
    ├── store.ts                 # In-memory typed store synced to PostgreSQL
    ├── rbac.ts                  # Modular role presets & permission helpers
    ├── middleware.ts            # Auth, session, RBAC, and template locals
    ├── notifications.ts         # Persistent notification feed & per-account clear state
    ├── pdf.ts                   # Quotation, Bill, Final GST Bill, Receipt & Directory PDFs
    ├── excel.ts                 # Excel (.xlsx) export builders
    ├── backup.ts                # Backward-compatible ZIP/JSON/CSV backup & restore
    ├── gdrive.ts                # Optional Google Drive backup integration
    ├── comms.ts                 # Email (SMTP) & WhatsApp messaging helpers
    ├── helpers.ts               # Formatting, validation, badges, activity logging
    ├── pagination.ts            # Shared pagination & date-range helpers
    ├── templates.ts             # PDF & Email template registry
    ├── db/
    │   ├── index.ts             # PostgreSQL connection pool & Drizzle instance
    │   ├── schema.ts            # PostgreSQL schema definition
    │   ├── drizzle.config.ts    # Drizzle Kit configuration
    │   ├── session-store.ts     # PostgreSQL Express session store
    │   └── sync.ts              # DB hydration & incremental persistence middleware
    └── routes/
        ├── auth.ts
        ├── dashboard.ts
        ├── users.ts
        ├── quotations.ts
        ├── projects.ts
        ├── bills.ts
        ├── reminders.ts
        ├── reports.ts
        ├── accounts.ts
        └── admin.ts
```

---

## Running Offline in a Local Environment

### Quick Start (1 Command — Zero Setup, No Database Needed)

After downloading or cloning the project (with **Node.js 20+** installed), start everything with **one command**:

- **Windows:** double-click **`start.bat`** (or run `start.bat` in Command Prompt / PowerShell)
- **macOS / Linux:** run **`./start.sh`**
- **Any OS (terminal):** run **`npm run local`** (or `node start.mjs`)

The launcher automatically:
1. Checks your Node.js version.
2. Runs `npm install` on first launch if `node_modules/` is missing.
3. Creates `.env` with a secure random `SECRET_KEY` if missing.
4. Builds the app (`npm run build`) if needed.
5. Starts ArchSpace in **Local Offline Mode** (saving all records, sessions, uploads, and branding files automatically inside `./data/` — no PostgreSQL installation required).
6. Opens **http://127.0.0.1:3000** in your default browser.

> Use `npm run local -- --build` (or `./start.sh --build`) to force a fresh rebuild after pulling code updates.
> Set `NO_OPEN=1` to skip auto-opening the browser.

### Optional: Running with Local PostgreSQL

If you prefer PostgreSQL instead of the built-in `./data/` local offline store, fill in `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME` in `.env` — ArchSpace automatically switches to PostgreSQL whenever `SQL_HOST` and `SQL_DB_NAME` are set.

### Prerequisites (PostgreSQL Mode)
- **Node.js 20+** (`node -v`) — recommended because `server.ts` loads `.env` natively via `process.loadEnvFile()`.
- **PostgreSQL 14+** running locally (`psql --version`).

### 1. Create a Local PostgreSQL Database
Connect to your local PostgreSQL server and create a database (and optionally a dedicated user):

```sql
CREATE DATABASE archspace;
```

*(Using the default `postgres` superuser works fine for single-machine offline setups.)*

### 2. Install Dependencies
Run this once while online (or copy an already-installed `node_modules/` folder for fully air-gapped machines):

```bash
npm install
```

### 3. Configure `.env`
Copy `.env.example` to `.env` and fill in your local PostgreSQL details:

```bash
cp .env.example .env
```

Example `.env` for local offline use:

```env
PORT=3000
SECRET_KEY=replace-with-a-long-random-secret-string

# Runtime PostgreSQL connection
SQL_HOST=127.0.0.1
SQL_USER=postgres
SQL_PASSWORD=your_local_pg_password
SQL_DB_NAME=archspace

# Used only when pushing schema with drizzle-kit
SQL_ADMIN_USER=postgres
SQL_ADMIN_PASSWORD=your_local_pg_password
```

> **Tip:** Generate a strong `SECRET_KEY` locally with:
> `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

### 4. Push the Database Schema (First Time Only)
Create all required tables in your local PostgreSQL database:

```bash
npx drizzle-kit push --config=src/db/drizzle.config.ts
```

*(On subsequent runs, you only need to re-run this if `src/db/schema.ts` changes.)*

### 5. Start the App

**Development mode:**
```bash
npm run dev
```

**Production / daily office mode (faster & compiled):**
```bash
npm run build
npm start
```

Open **http://127.0.0.1:3000** in your browser.
To access it from phones/tablets on the same office Wi-Fi, open `http://<your-computer-local-ip>:3000`.

### 6. Default Login Credentials
- **Username:** `admin`
- **Password:** `ArchSpace@2026`

Change the password immediately after first login under **Settings → Login Credentials** (and add team accounts under **Team**).

---

### Offline Notes & Optional Internet Features
- **Core features work 100% offline:** Login, Client CRM, customizable presets, Quotations, Projects, Drawings, Bills, Payments, Receipts, Reminders, Notifications, PDF generation, PDF.js preview, Excel exports, and local ZIP Backup & Restore all run locally without external APIs.
- **Bundled local assets:** PDF fonts (`assets/fonts/`) and `pdfjs-dist` viewer files are served locally from the server—no internet is needed for PDF rendering or previews.
- **Features that require internet (optional):**
  - Sending Email via external SMTP
  - Sending WhatsApp messages / opening `wa.me` links
  - Google Drive Auto-Backup / On-the-Fly Drive uploads
- **Migrating existing data to offline local:** Download a **ZIP Backup** from your hosted instance and upload it under **Backup & Restore** on your local instance—all clients, site details, custom presets, quotations, projects, drawings, bills, payments, branding assets, and team roles restore seamlessly.

### Quick Troubleshooting
- **`SQL_HOST` / `SQL_ADMIN_USER` error during `drizzle-kit push`:** Confirm `.env` exists in the project root and contains `SQL_HOST`, `SQL_DB_NAME`, `SQL_ADMIN_USER`, and `SQL_ADMIN_PASSWORD`.
- **Database connection refused:** Ensure the local PostgreSQL service is running (`sudo systemctl status postgresql` on Linux, `brew services list` on macOS, or **Services** on Windows) and `SQL_HOST=127.0.0.1`.
- **Port 3000 already in use:** Set `PORT=3001` in `.env` and restart.
- **Session logged out on restart:** Always set a fixed `SECRET_KEY` in `.env` so sessions persist across server restarts.

---

## Suggested First Steps

1. Sign in as `admin`, change your password, and fill in company details, GSTIN, bank info, logo, and signature in **Settings**.
2. Add a **Client** with their **Site & Project Details** (tap presets or save custom ones with **`+ Add`**).
3. Build a **Quotation**—relevant client site specs are pulled in automatically on the Quotation page and its PDF.
4. Mark it **Sent → Accepted**, then click **→ Convert to Project**.
5. Manage milestones, drawings, and synced **Site & Project Profile** details on the Project page, then generate bills, record payments, schedule **Reminders**, and download **Receipt PDFs**.
6. Configure **Team** roles if other staff need restricted access (such as **Quotation Only**).
7. Take regular **ZIP Backups** (locally or optionally to Google Drive).
