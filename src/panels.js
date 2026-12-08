// Tray, Sharing and Notifications panels for torchv2.
// Vanilla DOM, no framework. Each renderer builds its panel once per
// container and re-renders from snapshots; repeat calls only refresh, so
// listeners are never attached twice. All data comes from Rust commands;
// nothing here invents peers, files or notifications.
import { invoke, listen } from "./tauri.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function errText(reason) {
  if (reason instanceof Error) return reason.message;
  if (typeof reason === "string" && reason) return reason;
  return "Terjadi kesalahan. Coba lagi.";
}

// Ported from source/src/tray.ts (types stripped, logic unchanged).
function trayDetail(item) {
  if (!item.available) return "Tidak ditemukan";
  if (item.kind === "folder") return "Folder";
  if (item.kind === "text") return "Teks";
  if (item.kind === "link") {
    try { return new URL(item.value).hostname; } catch { return "Tautan"; }
  }
  const type = item.extension ? item.extension.toUpperCase() : "File";
  const bytes = item.sizeBytes;
  if (bytes == null) return type;
  const size = bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024
    ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${type} · ${size}`;
}

// Ported from source/src/sharing.ts (types stripped, logic unchanged).
function sharingBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
function transferFraction(transfer) {
  if (transfer.state === "succeeded") return 1;
  const value = transfer.bytesTotal > 0 ? transfer.bytesDone / transfer.bytesTotal
    : transfer.filesTotal > 0 ? transfer.filesDone / transfer.filesTotal : 0;
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}
const transferBusy = (transfer) => transfer.state === "waiting" || transfer.state === "sending";

// Ported from source/src/notifications.ts (types stripped, logic unchanged).
function notificationAge(createdAtMs, now) {
  const minutes = Math.max(0, Math.floor((now - createdAtMs) / 60000));
  if (minutes < 1) return "baru";
  if (minutes < 60) return `${minutes} mnt`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} jam` : `${Math.floor(hours / 24)} hari`;
}

let panelCounter = 0;

// ---------------------------------------------------------------- Tray ---

const trayPanels = new WeakMap();

export function renderTray(container) {
  const existing = trayPanels.get(container);
  if (existing) { void existing.refresh(); return; }
  const n = ++panelCounter;
  const panel = {
    items: [], revision: -1, loading: true, error: "", notice: "", pending: 0,
  };
  trayPanels.set(container, panel);

  container.innerHTML = `
    <section class="notch-tray" aria-label="Tray">
      <div class="tray-add">
        <label for="tray-text-${n}">Teks baru</label>
        <input id="tray-text-${n}" type="text" data-role="text-input" placeholder="Tulis teks untuk disimpan di Tray">
        <button type="button" data-action="add-text">Tambah teks</button>
        <button type="button" data-action="pick-files">Tambah file</button>
        <button type="button" data-action="paste">Tempel</button>
        <button type="button" data-action="clear">Hapus semua</button>
      </div>
      <div class="tray-status" role="status"></div>
      <ul class="tray-list" aria-label="Item Tray"></ul>
    </section>`;
  const statusEl = container.querySelector(".tray-status");
  const listEl = container.querySelector(".tray-list");
  const textInput = container.querySelector("[data-role=text-input]");

  function accept(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.items)) return;
    if (snapshot.revision < panel.revision) return;
    panel.revision = snapshot.revision;
    panel.items = snapshot.items;
  }
  // Mutation results carry { snapshot, added, skipped }; plain snapshots
  // carry { items, revision }. Both update the list.
  function acceptResult(result, success = "") {
    if (!result || typeof result !== "object") return;
    if ("snapshot" in result) {
      accept(result.snapshot);
      if (typeof result.added === "number") {
        panel.notice = result.added > 0
          ? `${result.added} item ditambahkan${result.skipped ? `, ${result.skipped} dilewati` : ""}`
          : result.skipped > 0 ? "Item sudah ada, tidak tersedia, atau Tray penuh" : success;
      } else if (success) panel.notice = success;
    } else if ("items" in result) {
      accept(result);
      if (success) panel.notice = success;
    }
  }
  function render() {
    container.setAttribute("aria-busy", panel.pending > 0 ? "true" : "false");
    if (panel.loading) {
      statusEl.textContent = "Memuat Tray…";
      listEl.innerHTML = "";
      return;
    }
    if (panel.error) {
      statusEl.innerHTML = `<span role="alert">${esc(panel.error)}</span> <button type="button" data-action="retry">Coba lagi</button>`;
    } else if (panel.notice) {
      statusEl.textContent = panel.notice;
    } else {
      statusEl.textContent = "";
    }
    if (!panel.error && panel.items.length === 0) {
      listEl.innerHTML = `<li class="tray-empty">Tray masih kosong. Tambah teks atau file untuk menyimpannya di sini.</li>`;
      return;
    }
    const dis = panel.pending > 0 ? " disabled" : "";
    listEl.innerHTML = panel.items.map((item) => {
      const missing = !item.available;
      const canOpen = item.available;
      const canReveal = item.available && (item.kind === "file" || item.kind === "folder");
      return `<li class="tray-item" data-missing="${missing}">
        <span class="tray-item-name">${esc(item.name)}</span>
        <span class="tray-item-detail">${esc(trayDetail(item))}</span>
        ${missing ? `<span class="tray-item-missing">Tidak ditemukan</span>` : ""}
        <span class="tray-item-actions">
          <button type="button" data-action="open" data-id="${esc(item.id)}"${canOpen ? "" : " disabled"}${dis}>Buka</button>
          <button type="button" data-action="reveal" data-id="${esc(item.id)}"${canReveal ? "" : " disabled"}${dis}>Tampilkan</button>
          <button type="button" data-action="copy" data-id="${esc(item.id)}"${canOpen ? "" : " disabled"}${dis}>Salin</button>
          <button type="button" data-action="remove" data-id="${esc(item.id)}"${dis}>Hapus</button>
        </span>
      </li>`;
    }).join("");
  }
  async function perform(command, args, success = "") {
    panel.pending += 1; panel.error = ""; panel.notice = ""; render();
    try {
      acceptResult(await invoke(command, args), success);
    } catch (reason) {
      panel.error = errText(reason);
    } finally {
      panel.pending -= 1; render();
    }
  }
  async function refresh() {
    panel.loading = true; panel.error = ""; render();
    try {
      accept(await invoke("tray_snapshot"));
      panel.loading = false;
    } catch (reason) {
      panel.loading = false;
      panel.error = errText(reason);
    }
    render();
  }
  panel.refresh = refresh;

  container.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button || !container.contains(button)) return;
    const action = button.dataset.action;
    const id = button.dataset.id;
    if (action === "retry") { void refresh(); return; }
    if (action === "add-text") {
      const text = textInput.value.trim();
      if (!text) { panel.error = "Tulis teks terlebih dahulu"; render(); return; }
      textInput.value = "";
      void perform("tray_add_text", { text });
      return;
    }
    // tray_pick_files opens the native picker and already adds the chosen
    // paths; tray_add_paths is only for paths a picker returned, which this
    // command handles inside Rust, so it is not called here.
    if (action === "pick-files") { void perform("tray_pick_files"); return; }
    if (action === "paste") { void perform("tray_paste"); return; }
    if (action === "clear") {
      if (!panel.items.length) return;
      if (!window.confirm("Hapus semua item dari Tray?")) return;
      void perform("tray_clear", undefined, "Tray dikosongkan");
      return;
    }
    if (!id) return;
    if (action === "open") {
      const item = panel.items.find((entry) => entry.id === id);
      // Rust rejects opening text items; the source copies them instead.
      if (item?.kind === "text") void perform("tray_copy", { ids: [id] }, "Teks disalin");
      else void perform("tray_open", { id });
      return;
    }
    if (action === "reveal") { void perform("tray_reveal", { id }); return; }
    if (action === "copy") { void perform("tray_copy", { ids: [id] }, "Disalin"); return; }
    if (action === "remove") { void perform("tray_remove", { ids: [id] }); }
  });

  listen("tray-state", ({ payload }) => { accept(payload); render(); });
  void refresh();
}

// ------------------------------------------------------------- Sharing ---

const sharingPanels = new WeakMap();

export function renderSharing(container) {
  const existing = sharingPanels.get(container);
  if (existing) { void existing.refresh(); return; }
  const n = ++panelCounter;
  const panel = {
    snapshot: null, revision: -1, loading: true, error: "", pending: 0,
    files: [], selected: new Set(), peerId: "",
  };
  sharingPanels.set(container, panel);

  container.innerHTML = `
    <section class="notch-sharing" aria-label="Berbagi dengan LocalSend">
      <div class="sharing-top">
        <label><input type="checkbox" data-role="active"> Berbagi aktif</label>
        <span class="sharing-alias"></span>
        <button type="button" data-action="refresh">Cari perangkat</button>
      </div>
      <div class="sharing-status" role="status"></div>
      <div class="sharing-transfer"></div>
      <div class="sharing-files">
        <span>File dari Tray</span>
        <ul class="sharing-file-list"></ul>
      </div>
      <div class="sharing-peers">
        <span>Perangkat sekitar</span>
        <ul class="sharing-peer-list"></ul>
        <label for="sharing-peer-${n}">Perangkat tujuan</label>
        <select id="sharing-peer-${n}" data-role="peer"></select>
        <button type="button" data-action="send">Kirim</button>
      </div>
      <div class="sharing-add-peer">
        <label for="sharing-ip-${n}">Alamat IP perangkat</label>
        <input id="sharing-ip-${n}" type="text" data-role="peer-address" placeholder="192.168.1.50:53317">
        <button type="button" data-action="add-peer">Tambah perangkat</button>
      </div>
    </section>`;
  const statusEl = container.querySelector(".sharing-status");
  const transferEl = container.querySelector(".sharing-transfer");
  const fileListEl = container.querySelector(".sharing-file-list");
  const peerListEl = container.querySelector(".sharing-peer-list");
  const peerSelect = container.querySelector("[data-role=peer]");
  const aliasEl = container.querySelector(".sharing-alias");
  const activeBox = container.querySelector("[data-role=active]");
  const addressInput = container.querySelector("[data-role=peer-address]");

  function accept(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.peers)) return;
    if (snapshot.revision < panel.revision) return;
    panel.revision = snapshot.revision;
    panel.snapshot = snapshot;
    if (panel.peerId && !snapshot.peers.some((peer) => peer.id === panel.peerId)) {
      panel.peerId = "";
    }
  }
  function acceptTray(tray) {
    if (!tray || !Array.isArray(tray.items)) return;
    panel.files = tray.items.filter((item) => item.kind === "file");
    const ids = new Set(panel.files.map((item) => item.id));
    // New files are selected by default; removed files drop out.
    for (const item of panel.files) if (item.available) panel.selected.add(item.id);
    for (const id of [...panel.selected]) if (!ids.has(id)) panel.selected.delete(id);
  }
  function transferText(transfer) {
    if (transfer.state === "waiting") return "Menunggu persetujuan penerima…";
    if (transfer.state === "sending") return transfer.currentFile || "Mengirim file…";
    if (transfer.state === "succeeded") return transfer.message || "File terkirim";
    if (transfer.state === "failed") return transfer.message || "Transfer gagal";
    if (transfer.state === "cancelled") return transfer.message || "Pengiriman dibatalkan";
    return transfer.message || "";
  }
  function render() {
    const snap = panel.snapshot;
    const transfer = snap?.transfer;
    container.setAttribute("aria-busy", panel.pending > 0 ? "true" : "false");
    activeBox.checked = !!snap?.serverRunning;
    activeBox.disabled = panel.pending > 0;
    aliasEl.textContent = snap?.alias ? `Nama perangkat ini: ${snap.alias}` : "";
    if (panel.loading) {
      statusEl.textContent = "Memuat Sharing…";
    } else if (panel.error) {
      statusEl.innerHTML = `<span role="alert">${esc(panel.error)}</span> <button type="button" data-action="retry">Coba lagi</button>`;
    } else if (snap?.discovering) {
      statusEl.textContent = "Mencari perangkat…";
    } else if (snap?.diagnostic) {
      statusEl.textContent = snap.diagnostic;
    } else {
      statusEl.textContent = "";
    }
    if (transfer && transfer.state !== "idle") {
      const busy = transferBusy(transfer);
      const fraction = transferFraction(transfer);
      transferEl.innerHTML = `<div class="sharing-transfer-state" data-state="${esc(transfer.state)}">
        <span>${esc(transfer.peerName)}</span>
        <span>${esc(transferText(transfer))}</span>
        <progress max="100" value="${Math.round(fraction * 100)}">${Math.round(fraction * 100)}%</progress>
        <span>${esc(sharingBytes(transfer.bytesDone))} / ${esc(sharingBytes(transfer.bytesTotal))}</span>
        ${busy ? `<button type="button" data-action="cancel">Batal</button>` : ""}
      </div>`;
    } else {
      transferEl.innerHTML = "";
    }
    const available = panel.files.filter((item) => item.available);
    if (!panel.loading && available.length === 0) {
      fileListEl.innerHTML = `<li class="sharing-file-empty">Belum ada file di Tray</li>`;
    } else {
      fileListEl.innerHTML = available.map((item) => `<li>
        <label><input type="checkbox" data-file-id="${esc(item.id)}"${panel.selected.has(item.id) ? " checked" : ""}> ${esc(item.name)} <small>${esc(sharingBytes(item.sizeBytes ?? 0))}</small></label>
      </li>`).join("");
    }
    const peers = snap?.peers ?? [];
    if (!panel.loading && peers.length === 0 && !snap?.discovering) {
      peerListEl.innerHTML = `<li class="sharing-peer-empty">Belum ada perangkat. Buka LocalSend di Wi-Fi yang sama.</li>`;
    } else {
      peerListEl.innerHTML = peers.map((peer) => `<li>${esc(peer.alias)} <small>${esc(peer.ipAddress)}</small></li>`).join("");
    }
    peerSelect.innerHTML = `<option value="">Pilih perangkat</option>` + peers.map((peer) =>
      `<option value="${esc(peer.id)}"${peer.id === panel.peerId ? " selected" : ""}>${esc(peer.alias)} (${esc(peer.ipAddress)})</option>`).join("");
    peerSelect.disabled = panel.pending > 0 || transferBusy(transfer ?? { state: "idle" });
  }
  async function perform(command, args) {
    panel.pending += 1; panel.error = ""; render();
    try {
      const result = await invoke(command, args);
      if (result && typeof result === "object" && "peers" in result) accept(result);
    } catch (reason) {
      panel.error = errText(reason);
    } finally {
      panel.pending -= 1; render();
    }
  }
  async function refresh() {
    panel.loading = true; panel.error = ""; render();
    try {
      const [snapshot, tray] = await Promise.all([invoke("sharing_snapshot"), invoke("tray_snapshot")]);
      accept(snapshot);
      acceptTray(tray);
      panel.loading = false;
    } catch (reason) {
      panel.loading = false;
      panel.error = errText(reason);
    }
    render();
  }
  panel.refresh = refresh;

  container.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button || !container.contains(button)) return;
    const action = button.dataset.action;
    if (action === "retry") { void refresh(); return; }
    if (action === "refresh") { void perform("sharing_refresh"); return; }
    if (action === "cancel") { void perform("sharing_cancel"); return; }
    if (action === "add-peer") {
      const address = addressInput.value.trim();
      if (!address) { panel.error = "Tulis alamat IP perangkat terlebih dahulu"; render(); return; }
      addressInput.value = "";
      void perform("sharing_add_peer", { address });
      return;
    }
    if (action === "send") {
      if (!panel.peerId) { panel.error = "Pilih perangkat tujuan"; render(); return; }
      const available = panel.files.filter((item) => item.available).map((item) => item.id);
      const chosen = available.filter((id) => panel.selected.has(id));
      if (!chosen.length) { panel.error = "Pilih minimal satu file dari Tray"; render(); return; }
      // All files selected is the same as no filter: Rust treats null as all.
      const trayIds = chosen.length === available.length ? null : chosen;
      void perform("sharing_send", { peerId: panel.peerId, trayIds });
    }
  });
  container.addEventListener("change", (event) => {
    const target = event.target;
    if (target.matches("[data-file-id]")) {
      if (target.checked) panel.selected.add(target.dataset.fileId);
      else panel.selected.delete(target.dataset.fileId);
      return;
    }
    if (target === activeBox) {
      void perform("sharing_active", { active: target.checked });
      return;
    }
    if (target === peerSelect) panel.peerId = target.value;
  });

  listen("sharing-state", ({ payload }) => { accept(payload); render(); });
  listen("tray-state", ({ payload }) => { acceptTray(payload); render(); });
  // Mirror the source hook: sharing starts when this panel is shown.
  void (async () => {
    try { accept(await invoke("sharing_active", { active: true })); } catch { /* refresh surfaces it */ }
    await refresh();
  })();
}

// ------------------------------------------------------- Notifications ---

const notificationPanels = new WeakMap();

export function renderNotifications(container) {
  const existing = notificationPanels.get(container);
  if (existing) { void existing.refresh(); return; }
  const panel = {
    snapshot: null, revision: -1, loading: true, error: "", pending: 0,
  };
  notificationPanels.set(container, panel);

  container.innerHTML = `
    <section class="notch-notifications" aria-label="Notifikasi sistem">
      <div class="notification-actions">
        <button type="button" data-action="refresh">Muat ulang</button>
        <button type="button" data-action="request-access">Minta akses</button>
        <button type="button" data-action="clear">Hapus semua</button>
      </div>
      <div class="notification-status" role="status"></div>
      <ul class="notification-list" aria-label="Notifikasi"></ul>
    </section>`;
  const statusEl = container.querySelector(".notification-status");
  const listEl = container.querySelector(".notification-list");
  const accessButton = container.querySelector("[data-action=request-access]");
  const clearButton = container.querySelector("[data-action=clear]");

  function accept(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.items)) return;
    if (snapshot.revision < panel.revision) return;
    panel.revision = snapshot.revision;
    panel.snapshot = snapshot;
  }
  function render() {
    const snap = panel.snapshot;
    const items = snap?.items ?? [];
    const access = snap?.access ?? "unknown";
    container.setAttribute("aria-busy", panel.pending > 0 ? "true" : "false");
    // Access is missing when the snapshot says unknown or denied.
    accessButton.hidden = !(access === "unknown" || access === "denied");
    accessButton.disabled = panel.pending > 0;
    clearButton.disabled = panel.pending > 0 || items.length === 0;
    if (panel.loading) {
      statusEl.textContent = "Memuat notifikasi…";
      listEl.innerHTML = "";
      return;
    }
    if (panel.error) {
      statusEl.innerHTML = `<span role="alert">${esc(panel.error)}</span> <button type="button" data-action="retry">Coba lagi</button>`;
    } else if (snap?.message) {
      statusEl.textContent = snap.message;
    } else {
      statusEl.textContent = "";
    }
    if (access === "allowed" && items.length === 0) {
      listEl.innerHTML = `<li class="notification-empty">Belum ada notifikasi.</li>`;
      return;
    }
    const now = Date.now();
    const dis = panel.pending > 0 ? " disabled" : "";
    listEl.innerHTML = items.map((item) => `<li class="notification-item">
      <span class="notification-app">${esc(item.appName)}</span>
      <span class="notification-title">${esc(item.title || item.appName)}</span>
      ${item.body ? `<span class="notification-body">${esc(item.body)}</span>` : ""}
      <time>${esc(notificationAge(item.createdAtMs, now))}</time>
      <span class="notification-item-actions">
        <button type="button" data-action="open" data-id="${esc(item.id)}"${dis}>Buka</button>
        <button type="button" data-action="dismiss" data-id="${esc(item.id)}"${dis}>Tutup</button>
      </span>
    </li>`).join("");
  }
  async function perform(command, args) {
    panel.pending += 1; panel.error = ""; render();
    try {
      const result = await invoke(command, args);
      if (result && typeof result === "object" && "items" in result) accept(result);
    } catch (reason) {
      panel.error = errText(reason);
    } finally {
      panel.pending -= 1; render();
    }
  }
  async function refresh() {
    panel.loading = true; panel.error = ""; render();
    try {
      accept(await invoke("notifications_snapshot"));
      panel.loading = false;
    } catch (reason) {
      panel.loading = false;
      panel.error = errText(reason);
    }
    render();
  }
  panel.refresh = refresh;

  container.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button || !container.contains(button)) return;
    const action = button.dataset.action;
    const id = button.dataset.id;
    if (action === "retry") { void refresh(); return; }
    if (action === "refresh") { void perform("notifications_refresh"); return; }
    if (action === "request-access") { void perform("notifications_request_access"); return; }
    if (action === "clear") {
      const ids = (panel.snapshot?.items ?? []).map((item) => item.id);
      if (ids.length) void perform("notifications_clear", { ids });
      return;
    }
    if (!id) return;
    const numericId = Number(id);
    if (action === "open") { void perform("notifications_open", { id: numericId }); return; }
    if (action === "dismiss") { void perform("notifications_dismiss", { id: numericId }); }
  });

  // Rust emits this snapshot on every inbox change; refresh on it.
  listen("notifications-state", ({ payload }) => { accept(payload); render(); });
  void refresh();
}
