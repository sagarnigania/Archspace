import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import session from "express-session";
import { db } from "./src/store.js";
import { injectLocals, requireLogin } from "./src/middleware.js";
import { isPostgresConfigured } from "./src/db/index.js";
import { PostgresSessionStore } from "./src/db/session-store.js";
import { dbSyncMiddleware } from "./src/db/sync.js";
import { LocalSessionStore, localDbSyncMiddleware } from "./src/db/local-store.js";
import authRouter from "./src/routes/auth.js";
import dashboardRouter from "./src/routes/dashboard.js";
import usersRouter from "./src/routes/users.js";
import quotationsRouter from "./src/routes/quotations.js";
import projectsRouter from "./src/routes/projects.js";
import billsRouter from "./src/routes/bills.js";
import remindersRouter from "./src/routes/reminders.js";
import reportsRouter from "./src/routes/reports.js";
import accountsRouter from "./src/routes/accounts.js";
import adminRouter from "./src/routes/admin.js";

if (fs.existsSync(path.resolve(process.cwd(), ".env")) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile();
}

const USE_POSTGRES = isPostgresConfigured();
const app = express();
const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SECRET_KEY?.trim() || crypto.randomBytes(32).toString("hex");

app.set("view engine", "ejs");
app.set("views", path.resolve(process.cwd(), "views"));
app.set("trust proxy", 1);

app.use("/static", express.static(path.resolve(process.cwd(), "static")));
app.use("/static/bundled-fonts", express.static(path.resolve(process.cwd(), "assets/fonts")));
app.use(
  "/static/pdfjs",
  express.static(path.resolve(process.cwd(), "node_modules/pdfjs-dist/build"), {
    setHeaders(res, filePath) {
      if (filePath.endsWith(".mjs")) {
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      }
    },
  })
);
app.use(express.static(path.resolve(process.cwd(), "public")));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));
app.use(express.json({ limit: "25mb" }));

const sessionStore = USE_POSTGRES ? new PostgresSessionStore() : new LocalSessionStore();

app.use(
  session({
    store: sessionStore,
    secret: SESSION_SECRET,
    proxy: true,
    resave: false,
    saveUninitialized: false,
    cookie: {
      maxAge: 14 * 24 * 60 * 60 * 1000,
      httpOnly: true,
      sameSite: "lax",
    },
  })
);

app.use((req, _res, next) => {
  const proto = req.get("x-forwarded-proto");
  const isHttps = req.secure || (typeof proto === "string" && proto.split(",")[0].trim() === "https");
  const cookie = req.session.cookie as session.Cookie & { partitioned?: boolean };
  if (isHttps) {
    cookie.secure = true;
    cookie.sameSite = "none";
    cookie.partitioned = true;
  } else {
    cookie.secure = false;
    cookie.sameSite = "lax";
    cookie.partitioned = false;
  }
  next();
});

app.use(USE_POSTGRES ? dbSyncMiddleware : localDbSyncMiddleware);
app.use(requireLogin);
app.use(injectLocals);

// Firm-level branding assets
function serveAsset(blobKey: string, missingMsg: string) {
  return (_req: express.Request, res: express.Response) => {
    const blob = db.uploadedBlobs.get(blobKey);
    if (!blob) return res.status(404).send(missingMsg);
    res.setHeader("Content-Type", blob.mimetype);
    return res.send(blob.buffer);
  };
}

app.get("/assets/logo", serveAsset("asset:logo", "No logo uploaded"));
app.get("/assets/signature", serveAsset("asset:signature", "No signature uploaded"));
app.get("/assets/qr", serveAsset("asset:upi_qr", "No UPI QR code uploaded"));
app.get("/assets/email-logo", serveAsset("asset:email_logo", "No email logo uploaded"));

app.use("/", authRouter);
app.use("/", dashboardRouter);
app.use("/users", usersRouter);
app.use("/quotations", quotationsRouter);
app.use("/projects", projectsRouter);
app.use("/bills", billsRouter);
app.use("/reminders", remindersRouter);
app.use("/reports", reportsRouter);
app.use("/team", accountsRouter);
app.use("/admin", adminRouter);

app.use((_req, res) => {
  res.status(404).render("404");
});

app.listen(PORT, "0.0.0.0", () => {
  const mode = USE_POSTGRES ? "PostgreSQL" : `Local Offline (data dir: ${process.env.LOCAL_DATA_DIR?.trim() || path.resolve(process.cwd(), "data")})`;
  console.log(`ArchSpace server running on http://127.0.0.1:${PORT} [${mode}]`);
});
