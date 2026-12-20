import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

function bootstrap() {
  const el = document.getElementById("asDriveBootstrap");
  if (!el) return null;
  try {
    return JSON.parse(el.textContent || "{}");
  } catch {
    return null;
  }
}

const config = bootstrap();

const els = {
  checking: document.getElementById("driveStateChecking"),
  signedOut: document.getElementById("driveStateSignedOut"),
  connected: document.getElementById("driveStateConnected"),
  signInBtn: document.getElementById("driveSignInBtn"),
  disconnectBtn: document.getElementById("driveDisconnectBtn"),
  backupNowBtns: Array.from(document.querySelectorAll(".js-drive-backup-now")),
  refreshBtn: document.getElementById("driveRefreshBtn"),
  authNotice: document.getElementById("driveAuthNotice"),
  userEmail: document.getElementById("driveUserEmail"),
  userName: document.getElementById("driveUserName"),
  folderLink: document.getElementById("driveFolderLink"),
  autoStatus: document.getElementById("driveAutoBanner"),
  modeHint: document.getElementById("driveModeHint"),
  filesLoading: document.getElementById("driveFilesLoading"),
  filesEmpty: document.getElementById("driveFilesEmpty"),
  filesError: document.getElementById("driveFilesError"),
  filesList: document.getElementById("driveFilesList"),
  lastBackupAt: document.getElementById("driveLastBackupAt"),
  lastBackupName: document.getElementById("driveLastBackupName"),
  lastBackupMeta: document.getElementById("driveLastBackupMeta"),
  settingsForm: document.getElementById("driveSettingsForm"),
  settingsEnabled: document.getElementById("driveAutoEnabled"),
  settingsInterval: document.getElementById("driveAutoInterval"),
  settingsKeep: document.getElementById("driveKeepCount"),
  settingsSaveBtn: document.getElementById("driveSettingsSaveBtn"),
};

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso) {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function isSafeDriveUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "drive.google.com" || parsed.hostname === "docs.google.com")
    );
  } catch {
    return false;
  }
}

function showState(state) {
  if (els.checking) els.checking.classList.toggle("hidden", state !== "checking");
  if (els.signedOut) els.signedOut.classList.toggle("hidden", state !== "signedOut");
  if (els.connected) els.connected.classList.toggle("hidden", state !== "connected");
}

function showNotice(msg, tone = "info") {
  if (!els.authNotice) return;
  if (!msg) {
    els.authNotice.classList.add("hidden");
    els.authNotice.textContent = "";
    return;
  }
  els.authNotice.textContent = msg;
  els.authNotice.className =
    "mt-3 text-xs font-medium rounded-lg px-3 py-2.5 " +
    (tone === "error"
      ? "as-alert-error"
      : tone === "warning"
      ? "as-alert-warning"
      : "as-alert-info");
  els.authNotice.classList.remove("hidden");
}

function showAutoBanner(msg, tone = "info") {
  if (!els.autoStatus) return;
  if (!msg) {
    els.autoStatus.classList.add("hidden");
    els.autoStatus.textContent = "";
    return;
  }
  els.autoStatus.textContent = msg;
  els.autoStatus.className =
    "mt-3 text-xs font-medium rounded-lg px-3.5 py-2.5 " +
    (tone === "success"
      ? "as-alert-success"
      : tone === "error"
      ? "as-alert-error"
      : tone === "warning"
      ? "as-alert-warning"
      : "as-alert-info");
  els.autoStatus.classList.remove("hidden");
}

function toast(msg, tone) {
  if (typeof window.asToast === "function") window.asToast(msg, tone);
}

if (!config || !config.firebaseConfig || !config.firebaseConfig.apiKey) {
  showState("signedOut");
  showNotice("Google Drive configuration is unavailable on this instance.", "warning");
  if (els.signInBtn) els.signInBtn.disabled = true;
  els.backupNowBtns.forEach((b) => { b.disabled = true; });
} else {
  const app = initializeApp(config.firebaseConfig);
  const auth = getAuth(app);

  const provider = new GoogleAuthProvider();
  const scopes = Array.isArray(config.scopes) && config.scopes.length
    ? config.scopes
    : ["https://www.googleapis.com/auth/drive.file"];
  scopes.forEach((s) => provider.addScope(s));

  // Strictly in-memory OAuth access token cache (never written to localStorage or sessionStorage)
  let cachedAccessToken = null;
  let isSigningIn = false;
  let isUploading = false;
  let autoTimer = null;
  let driveSettings = config.driveSettings || {
    enabled: false,
    interval: "daily",
    keepCount: 0,
    lastBackupAt: null,
  };
  let driveAutoDue = Boolean(config.driveAutoDue);

  function stopAutoTimer() {
    if (autoTimer) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
  }

  function startAutoTimer() {
    stopAutoTimer();
    autoTimer = setInterval(() => {
      if (cachedAccessToken && isAutoDueClient()) {
        runBackupUpload("auto");
      }
    }, 15 * 60 * 1000);
  }

  function isAutoDueClient() {
    if (!driveSettings || !driveSettings.enabled) return false;
    if (!driveSettings.lastBackupAt) return true;
    const lastMs = Date.parse(driveSettings.lastBackupAt);
    if (!Number.isFinite(lastMs)) return true;
    const intervalMs =
      driveSettings.interval === "weekly"
        ? 7 * 24 * 60 * 60 * 1000
        : driveSettings.interval === "monthly"
        ? 30 * 24 * 60 * 60 * 1000
        : 24 * 60 * 60 * 1000;
    return Date.now() - lastMs >= intervalMs;
  }

  function handleExpiredToken(message) {
    cachedAccessToken = null;
    stopAutoTimer();
    showState("signedOut");
    showNotice(
      message || "Your Google Drive session expired. Please sign in again to continue.",
      "warning"
    );
  }

  function updateLastBackupDisplay(file, iso, mode) {
    if (els.lastBackupAt) els.lastBackupAt.textContent = formatDateTime(iso);
    if (els.lastBackupName) els.lastBackupName.textContent = file?.name || "—";
    if (els.lastBackupMeta) {
      const sizeStr = file?.size ? formatBytes(file.size) : "";
      const modeStr = mode === "auto" ? "Automatic backup" : "Manual backup";
      els.lastBackupMeta.textContent = sizeStr ? `${modeStr} · ${sizeStr}` : modeStr;
    }
  }

  function setFilesView(mode, errorText) {
    if (els.filesLoading) els.filesLoading.classList.toggle("hidden", mode !== "loading");
    if (els.filesEmpty) els.filesEmpty.classList.toggle("hidden", mode !== "empty");
    if (els.filesError) {
      els.filesError.classList.toggle("hidden", mode !== "error");
      if (mode === "error") els.filesError.textContent = errorText || "Failed to load Drive backups.";
    }
    if (els.filesList) els.filesList.classList.toggle("hidden", mode !== "list");
  }

  function renderFiles(files, folder) {
    if (els.folderLink) {
      if (folder && isSafeDriveUrl(folder.webViewLink)) {
        els.folderLink.href = folder.webViewLink;
        els.folderLink.classList.remove("hidden");
      } else {
        els.folderLink.classList.add("hidden");
      }
    }

    if (!els.filesList) return;
    els.filesList.replaceChildren();

    if (!files || !files.length) {
      setFilesView("empty");
      return;
    }

    files.forEach((f) => {
      const row = document.createElement("div");
      row.className =
        "flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 bg-white dark:bg-slate-900/40 dark:border-slate-700/70";

      const info = document.createElement("div");
      info.className = "min-w-0 flex-1";

      const nameRow = document.createElement("div");
      nameRow.className = "flex items-center gap-2 min-w-0";

      const nameEl = document.createElement("span");
      nameEl.className = "text-xs sm:text-sm font-semibold text-slate-900 truncate font-mono";
      nameEl.textContent = f.name || "backup.zip";
      nameRow.appendChild(nameEl);

      const meta = document.createElement("p");
      meta.className = "text-[11px] text-slate-500 mt-0.5 tabular-nums";
      meta.textContent = `${formatDateTime(f.createdTime)} · ${formatBytes(f.size)}`;

      info.appendChild(nameRow);
      info.appendChild(meta);

      const actions = document.createElement("div");
      actions.className = "flex items-center gap-1.5 flex-wrap shrink-0";

      if (isSafeDriveUrl(f.webViewLink)) {
        const openLink = document.createElement("a");
        openLink.href = f.webViewLink;
        openLink.target = "_blank";
        openLink.rel = "noopener noreferrer";
        openLink.className = "as-btn-secondary !min-h-[34px] !px-2.5 !py-1.5 !text-xs";
        openLink.textContent = "Open in Drive";
        actions.appendChild(openLink);
      }

      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "as-btn-secondary !min-h-[34px] !px-2.5 !py-1.5 !text-xs";
      restoreBtn.textContent = "Restore";
      restoreBtn.addEventListener("click", () => handleRestoreFile(f));
      actions.appendChild(restoreBtn);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className =
        "inline-flex items-center justify-center min-h-[34px] px-2.5 py-1.5 rounded-[10px] border border-red-200 text-red-700 hover:bg-red-50 text-xs font-semibold cursor-pointer";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", () => handleDeleteFile(f));
      actions.appendChild(delBtn);

      row.appendChild(info);
      row.appendChild(actions);
      els.filesList.appendChild(row);
    });

    setFilesView("list");
  }

  async function fetchDriveFiles() {
    if (!cachedAccessToken) return;
    setFilesView("loading");
    try {
      const res = await fetch("/admin/backup/drive/files", {
        credentials: "same-origin",
        headers: {
          Authorization: `Bearer ${cachedAccessToken}`,
          "X-Requested-With": "fetch",
        },
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || data.needsAuth) {
        handleExpiredToken(data.error);
        return;
      }
      if (!res.ok || !data.ok) {
        setFilesView("error", data.error || "Unable to list backups from Google Drive.");
        return;
      }
      renderFiles(data.files || [], data.folder || null);
    } catch {
      setFilesView("error", "Network error while contacting Google Drive.");
    }
  }

  function setBackupButtonsBusy(busy, label) {
    els.backupNowBtns.forEach((btn) => {
      btn.disabled = busy;
      const span = btn.querySelector(".js-drive-backup-label");
      if (span) span.textContent = label || "Back Up Now to Drive";
      else btn.textContent = label || "Back Up Now to Drive";
    });
  }

  async function runBackupUpload(mode = "manual") {
    if (!cachedAccessToken || isUploading) return;
    isUploading = true;
    setBackupButtonsBusy(true, mode === "auto" ? "Running Auto-Backup…" : "Creating .zip & Uploading…");
    showAutoBanner(
      mode === "auto"
        ? "Scheduled backup is due — uploading a fresh .zip archive to Google Drive…"
        : "Creating a fresh studio .zip backup and uploading it to Google Drive…",
      "info"
    );

    try {
      const res = await fetch("/admin/backup/drive/upload", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          Authorization: `Bearer ${cachedAccessToken}`,
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        body: JSON.stringify({ mode }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || data.needsAuth) {
        handleExpiredToken(data.error);
        return;
      }
      if (!res.ok || !data.ok) {
        const msg = data.error || "Failed to upload backup to Google Drive.";
        toast(msg, "error");
        showAutoBanner(`Backup failed: ${msg}`, "error");
        return;
      }

      driveSettings.lastBackupAt = data.last_backup_at;
      driveSettings.lastBackupFileName = data.file?.name || null;
      driveAutoDue = false;
      updateLastBackupDisplay(data.file, data.last_backup_at, mode);

      const prunedNote = data.pruned ? ` (${data.pruned} older backup${data.pruned === 1 ? "" : "s"} cleaned up)` : "";
      const successMsg =
        mode === "auto"
          ? `Auto-backup saved to Google Drive: ${data.file.name}${prunedNote}`
          : `Backup saved to Google Drive: ${data.file.name}${prunedNote}`;
      toast(successMsg);
      showAutoBanner(successMsg, "success");
      await fetchDriveFiles();
    } catch {
      const msg = "Network error while uploading backup to Google Drive.";
      toast(msg, "error");
      showAutoBanner(msg, "error");
    } finally {
      isUploading = false;
      setBackupButtonsBusy(false, "Back Up Now to Drive");
    }
  }

  async function handleRestoreFile(file) {
    if (!cachedAccessToken || !file?.id) return;
    const ok = await window.asConfirm({
      title: "Restore backup from Google Drive?",
      message: `This will replace all current studio data (clients, quotations, projects, bills, payments, reminders, files, and settings) with "${file.name}". This cannot be undone.`,
      confirmLabel: "Restore This Backup",
      cancelLabel: "Cancel",
      danger: true,
    });
    if (!ok) return;

    toast("Downloading & restoring backup from Google Drive…");
    try {
      const res = await fetch("/admin/backup/drive/restore", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          Authorization: `Bearer ${cachedAccessToken}`,
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        body: JSON.stringify({ fileId: file.id, confirm_restore: "yes" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || data.needsAuth) {
        handleExpiredToken(data.error);
        return;
      }
      if (!res.ok || !data.ok) {
        toast(data.error || "Restore failed.", "error");
        return;
      }
      toast(`Restored ${file.name}. Reloading…`);
      setTimeout(() => window.location.reload(), 900);
    } catch {
      toast("Network error while restoring from Google Drive.", "error");
    }
  }

  async function handleDeleteFile(file) {
    if (!cachedAccessToken || !file?.id) return;
    const ok = await window.asConfirm({
      title: "Delete backup from Google Drive?",
      message: `Permanently delete "${file.name}" (${formatBytes(file.size)}) from your Google Drive folder "${config.folderName || "ArchSpace Backups"}"?`,
      confirmLabel: "Delete Backup",
      cancelLabel: "Cancel",
      danger: true,
    });
    if (!ok) return;

    try {
      const res = await fetch(`/admin/backup/drive/files/${encodeURIComponent(file.id)}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: {
          Authorization: `Bearer ${cachedAccessToken}`,
          "X-Requested-With": "fetch",
          "X-Confirm-Delete": "yes",
        },
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || data.needsAuth) {
        handleExpiredToken(data.error);
        return;
      }
      if (!res.ok || !data.ok) {
        toast(data.error || "Could not delete backup file.", "error");
        return;
      }
      toast(`Deleted ${file.name} from Google Drive.`);
      await fetchDriveFiles();
    } catch {
      toast("Network error while deleting backup file.", "error");
    }
  }

  function enterConnectedState(user, skipAutoCheck = false) {
    if (els.userName) els.userName.textContent = user?.displayName || "Google Account";
    if (els.userEmail) els.userEmail.textContent = user?.email || "";
    showNotice("");
    showState("connected");
    startAutoTimer();
    if (!skipAutoCheck) {
      fetchDriveFiles().then(() => {
        if (driveSettings.enabled && (driveAutoDue || isAutoDueClient())) {
          runBackupUpload("auto");
        }
      });
    }
  }

  async function connectGoogleAndMaybeBackup(backupImmediately = false) {
    if (isSigningIn) return;
    isSigningIn = true;
    if (els.signInBtn) els.signInBtn.disabled = true;
    if (backupImmediately) setBackupButtonsBusy(true, "Connecting Google Drive…");
    showNotice("");
    try {
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (!credential?.accessToken) {
        throw new Error("Google did not return a Drive access token. Please try again.");
      }
      cachedAccessToken = credential.accessToken;
      if (backupImmediately) {
        enterConnectedState(result.user, true);
        await runBackupUpload("manual");
      } else {
        enterConnectedState(result.user, false);
      }
    } catch (err) {
      cachedAccessToken = null;
      const code = err?.code || "";
      if (code === "auth/popup-blocked") {
        showNotice("Pop-up was blocked by your browser. Please allow pop-ups and try again.", "warning");
      } else if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
        showNotice("Google sign-in was cancelled. Click the button again to connect Google Drive.", "info");
      } else {
        showNotice(err?.message || "Could not connect Google Drive. Please try again.", "error");
      }
      showState("signedOut");
    } finally {
      isSigningIn = false;
      if (els.signInBtn) els.signInBtn.disabled = false;
      if (!isUploading) setBackupButtonsBusy(false, "Back Up Now to Drive");
    }
  }

  onAuthStateChanged(auth, (user) => {
    if (user && cachedAccessToken) {
      enterConnectedState(user);
    } else if (!isSigningIn) {
      cachedAccessToken = null;
      stopAutoTimer();
      showState("signedOut");
    }
  });

  if (els.signInBtn) {
    els.signInBtn.addEventListener("click", () => connectGoogleAndMaybeBackup(false));
  }

  if (els.disconnectBtn) {
    els.disconnectBtn.addEventListener("click", async () => {
      try {
        await signOut(auth);
      } catch {
        // Ignore sign-out errors and still clear memory cache
      }
      cachedAccessToken = null;
      stopAutoTimer();
      showAutoBanner("");
      showState("signedOut");
      toast("Disconnected Google Drive.");
    });
  }

  els.backupNowBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (cachedAccessToken) {
        runBackupUpload("manual");
      } else {
        connectGoogleAndMaybeBackup(true);
      }
    });
  });

  if (els.settingsEnabled && els.modeHint) {
    const syncHint = () => {
      els.modeHint.textContent = els.settingsEnabled.checked
        ? "Uploads automatically whenever due while connected."
        : "Off — using manual on-the-fly backups only.";
    };
    els.settingsEnabled.addEventListener("change", syncHint);
    syncHint();
  }

  if (els.refreshBtn) {
    els.refreshBtn.addEventListener("click", () => fetchDriveFiles());
  }

  if (els.settingsForm) {
    els.settingsForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const enabled = els.settingsEnabled ? els.settingsEnabled.checked : false;
      const interval = els.settingsInterval ? els.settingsInterval.value : "daily";
      const keepCount = Number.parseInt(els.settingsKeep ? els.settingsKeep.value : "0", 10) || 0;

      if (keepCount > 0 && keepCount !== Number(driveSettings.keepCount || 0)) {
        const ok = await window.asConfirm({
          title: "Enable automatic backup cleanup?",
          message: `When new backups upload to Google Drive, older backups beyond the newest ${keepCount} files in "${config.folderName || "ArchSpace Backups"}" will be automatically deleted. Continue?`,
          confirmLabel: "Save Schedule",
          cancelLabel: "Cancel",
          danger: true,
        });
        if (!ok) return;
      }

      if (els.settingsSaveBtn) {
        els.settingsSaveBtn.disabled = true;
        els.settingsSaveBtn.textContent = "Saving…";
      }
      try {
        const res = await fetch("/admin/backup/drive/settings", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "fetch",
          },
          body: JSON.stringify({
            drive_auto_backup_enabled: enabled ? "1" : "0",
            drive_auto_backup_interval: interval,
            drive_backup_keep_count: String(keepCount),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          toast(data.error || "Could not save schedule settings.", "error");
          return;
        }
        driveSettings = data.drive_settings || driveSettings;
        driveAutoDue = Boolean(data.drive_auto_due);
        toast("Auto-backup schedule saved.");
        if (enabled && cachedAccessToken && driveAutoDue) {
          runBackupUpload("auto");
        }
      } catch {
        toast("Network error while saving schedule.", "error");
      } finally {
        if (els.settingsSaveBtn) {
          els.settingsSaveBtn.disabled = false;
          els.settingsSaveBtn.textContent = "Save Schedule";
        }
      }
    });
  }
}
