import { invoke, listen } from "./tauri.js";

const HUD_HOLD_MS = 1600;
const PANEL_WIDTH = 640;
const PANEL_HEIGHT = 200;
const PANEL_RADIUS = 24;
const COLLAPSED_WIDTH = 200;
const COLLAPSED_HEIGHT = 34;
const COLLAPSED_RADIUS = 14;

const TABS = ["nook", "tray", "sharing", "notif"];
const PANEL_ID = { nook: "nook-panel", tray: "tray-panel", sharing: "sharing-panel", notif: "notif-panel" };
const FEATURE_FOR_TAB = { tray: "tray", sharing: "sharing", notif: "notifications" };
const WIDGET_IDS = ["quicksettings", "sysmon", "calendar", "pomodoro", "lyric", "weather"];

const $ = (id) => document.getElementById(id);
const isSettings = new URLSearchParams(window.location.search).has("settings");

let open = false;
let isLinux = false;
let activeTab = "nook";
let config = null;
let draft = null;
let hudTimer = null;

// Jam: HH:mm, dibaca ulang tiap detik supaya benar setelah tidur.
const clockFmt = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hour12: false });
function tickClock() {
  $("clock").textContent = clockFmt.format(new Date());
}

function showPanel() {
  $("panel").classList.add("is-open");
  $("notch-button").hidden = true;
  $("notch-button").setAttribute("aria-expanded", "true");
}

function hidePanel() {
  $("panel").classList.remove("is-open");
  $("notch-button").hidden = false;
  $("notch-button").setAttribute("aria-expanded", "false");
}

let mounted = false;

// Mount sekali saat panel pertama dibuka; renderers panels.js idempotent,
// widgets/media tidak punya cleanup, jadi tidak di-unmount saat panel ditutup.
// shortcut: polling media 2 detik terus jalan walau notch tertutup, upgrade
// saat renderMedia/renderWidgets punya cleanup seperti panels.js.
async function mountPanels() {
  if (mounted) return;
  mounted = true;
  try {
    const [{ renderMedia }, widgets, panels] = await Promise.all([
      import("./media.js"),
      import("./widgets.js"),
      import("./panels.js"),
    ]);
    const nook = $("nook-panel");
    const mediaBox = document.createElement("div");
    nook.append(mediaBox);
    renderMedia(mediaBox, null);
    const renderWidget = {
      quicksettings: widgets.renderQuickSettings,
      sysmon: widgets.renderSysmon,
      calendar: widgets.renderCalendar,
      pomodoro: widgets.renderPomodoro,
      weather: widgets.renderWeather,
    };
    const order = config?.widgets ?? ["quicksettings", "sysmon", "calendar", "pomodoro", "lyric", "weather"];
    for (const id of order) {
      if (!renderWidget[id]) continue;
      const box = document.createElement("div");
      nook.append(box);
      renderWidget[id](box);
    }
    panels.renderTray($("tray-panel"));
    panels.renderSharing($("sharing-panel"));
    panels.renderNotifications($("notif-panel"));
  } catch {
    // Panel tetap tampil kosong; tiap renderer punya error state sendiri.
  }
}

async function openPanel() {
  if (open) return;
  open = true;
  // Tampilkan dulu, baru panggil native: nunggu invoke sebelum animasi
  // bikin klik terasa telat/kaku.
  showPanel();
  void mountPanels();
  try {
    // set_notch_hit berlaku di Windows dan Linux: ini yang mematikan
    // click-through (WS_EX_TRANSPARENT) supaya panel bisa diklik. v1
    // memanggilnya di kedua platform; v2 sempat hanya di Linux, jadi di
    // Windows panel tetap click-through dan tidak bisa dipencet.
    await invoke("set_notch_hit", { width: PANEL_WIDTH, height: PANEL_HEIGHT, radius: PANEL_RADIUS, clickThrough: false, focus: true });
    if (!isLinux) await invoke("set_panel_open", { open: true });
  } catch {
    // Gagal di native: panel tetap dibuka di webview.
  }
}

async function closePanel() {
  if (!open) return;
  open = false;
  hidePanel();
  try {
    await invoke("set_notch_hit", { width: COLLAPSED_WIDTH, height: COLLAPSED_HEIGHT, radius: COLLAPSED_RADIUS, clickThrough: true });
    if (!isLinux) await invoke("set_panel_open", { open: false });
  } catch {
    // Panel sudah tertutup di webview.
  }
}

function switchTab(tab) {
  if (!TABS.includes(tab)) return;
  const button = $(`tab-${tab}`);
  if (button && button.hidden) return;
  activeTab = tab;
  for (const id of TABS) {
    const tabButton = $(`tab-${id}`);
    const panel = $(PANEL_ID[id]);
    const selected = id === tab;
    tabButton.setAttribute("aria-selected", String(selected));
    tabButton.tabIndex = selected ? 0 : -1;
    panel.hidden = !selected;
  }
}

function visibleTabs() {
  return TABS.filter((id) => !$(`tab-${id}`).hidden);
}

// Sembunyikan tab yang fiturnya dimatikan; Nook selalu ada.
function applyFeatures() {
  if (!config) return;
  for (const [tab, feature] of Object.entries(FEATURE_FOR_TAB)) {
    $(`tab-${tab}`).hidden = config.features[feature] === false;
  }
  if ($(`tab-${activeTab}`).hidden) switchTab("nook");
}

// Persen HUD, dipindah dari hud.ts: volume 0-1, kecerahan 0-100, mute jadi 0.
function hudPercent(kind, level, muted) {
  if (kind === "volume" && muted) return 0;
  const value = kind === "volume" ? level * 100 : level;
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(100, Math.max(0, value)));
}

function showHud(kind, level, muted) {
  if (open) return;
  const percent = hudPercent(kind, level, muted);
  $("hud-label").textContent = kind === "volume" ? (muted ? "Volume dimatikan" : "Volume") : "Kecerahan";
  $("hud-fill").style.width = `${percent}%`;
  $("hud-value").textContent = `${percent}%`;
  $("hud").hidden = false;
  window.clearTimeout(hudTimer);
  hudTimer = window.setTimeout(() => { $("hud").hidden = true; }, HUD_HOLD_MS);
}

async function showMenu(keyboard) {
  try {
    await invoke("show_notch_menu", { keyboard });
  } catch {
    // Menu native tidak tersedia; abaikan.
  }
}

async function loadConfig() {
  try {
    config = await invoke("config_get");
    isLinux = config.platform === "linux";
    $("config-error").hidden = true;
    $("settings-error").hidden = true;
    return true;
  } catch {
    config = null;
    $("config-error").hidden = false;
    $("settings-error").hidden = false;
    return false;
  }
}

function initNotch() {
  tickClock();
  window.setInterval(tickClock, 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) tickClock(); });

  $("notch-button").addEventListener("click", () => { void openPanel(); });
  document.querySelectorAll(".tabbar button").forEach((button) => {
    button.addEventListener("click", () => switchTab(button.dataset.tab));
  });
  document.querySelector(".tabbar").addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const tabs = visibleTabs();
    const at = tabs.indexOf(activeTab);
    const next = event.key === "ArrowRight" ? tabs[at + 1] : tabs[at - 1];
    if (!next) return;
    event.preventDefault();
    switchTab(next);
    $(`tab-${next}`).focus();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && open) void closePanel();
  });
  document.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    void showMenu(false);
  });
  $("config-retry").addEventListener("click", async () => {
    if (await loadConfig()) applyFeatures();
  });

  void listen("notch-click-outside", () => { void closePanel(); });
  void listen("notch-press", () => { void openPanel(); });
  void listen("notch-context", () => { void showMenu(false); });
  void listen("hud-volume", (event) => showHud("volume", event.payload.level, event.payload.muted));
  void listen("hud-brightness", (event) => showHud("brightness", event.payload, false));

  void loadConfig().then((ok) => { if (ok) applyFeatures(); });
}

// Jendela pengaturan (?settings): hanya tampilan pengaturan.
function readDraft() {
  const features = {};
  for (const key of ["media", "tray", "sharing", "notifications", "activity"]) {
    features[key] = $(`feature-${key}`).checked;
  }
  const widgets = WIDGET_IDS.filter((id) => $(`widget-${id}`).checked);
  return {
    features,
    widgets,
    weatherLocation: draft ? draft.weatherLocation : null,
    weatherFollowWindows: draft ? draft.weatherFollowWindows : true,
  };
}

function fillSettingsForm() {
  for (const key of ["media", "tray", "sharing", "notifications", "activity"]) {
    $(`feature-${key}`).checked = config.features[key] !== false;
  }
  for (const id of WIDGET_IDS) {
    $(`widget-${id}`).checked = config.widgets.includes(id);
  }
  draft = {
    weatherLocation: config.weatherLocation ?? null,
    weatherFollowWindows: config.weatherFollowWindows ?? true,
  };
  updateWeatherView();
  updateDirty();
}

function updateWeatherView() {
  $("weather-fieldset").hidden = !$("widget-weather").checked;
  $("weather-chosen").textContent = draft.weatherLocation ? draft.weatherLocation.name : "Belum diatur";
}

function updateDirty() {
  if (!config || !draft) { $("settings-save").disabled = true; return; }
  const current = readDraft();
  const saved = {
    features: config.features,
    widgets: [...config.widgets].sort(),
    weatherLocation: config.weatherLocation ?? null,
    weatherFollowWindows: config.weatherFollowWindows ?? true,
  };
  current.widgets.sort();
  const dirty = JSON.stringify(current) !== JSON.stringify(saved);
  $("settings-save").disabled = !dirty;
  $("settings-status").textContent = dirty ? "Ada perubahan yang belum diterapkan." : "Pengaturan sudah sesuai dengan aplikasi saat ini.";
}

function initSettings() {
  $("notch-app").hidden = true;
  $("settings-view").hidden = false;

  $("settings-form").addEventListener("change", (event) => {
    const target = event.target;
    if (target.id === "feature-tray" && !target.checked) $("feature-sharing").checked = false;
    if (target.id === "feature-sharing" && target.checked) $("feature-tray").checked = true;
    if (target.id === "widget-weather") updateWeatherView();
    updateDirty();
  });
  $("settings-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const saveButton = $("settings-save");
    saveButton.disabled = true;
    $("settings-save-error").hidden = true;
    try {
      await invoke("config_save", { config: readDraft() });
      config = readDraft();
      updateDirty();
    } catch (error) {
      $("settings-save-error").textContent = String(error);
      $("settings-save-error").hidden = false;
      saveButton.disabled = false;
    }
  });
  $("settings-close").addEventListener("click", () => window.close());
  $("settings-retry").addEventListener("click", async () => {
    if (await loadConfig()) fillSettingsForm();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") window.close();
  });

  $("weather-search-button").addEventListener("click", async () => {
    const query = $("weather-city").value.trim();
    const errorEl = $("weather-error");
    const resultsEl = $("weather-results");
    resultsEl.textContent = "";
    errorEl.hidden = true;
    if (query.length < 2) return;
    try {
      const results = await invoke("weather_search", { query });
      if (!results.length) {
        errorEl.textContent = "Kota tidak ditemukan. Coba nama kota dan negara.";
        errorEl.hidden = false;
        return;
      }
      for (const result of results) {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = result.name;
        button.addEventListener("click", () => {
          draft.weatherLocation = result;
          draft.weatherFollowWindows = false;
          resultsEl.textContent = "";
          updateWeatherView();
          updateDirty();
        });
        item.append(button);
        resultsEl.append(item);
      }
    } catch (error) {
      errorEl.textContent = String(error);
      errorEl.hidden = false;
    }
  });

  void loadConfig().then((ok) => { if (ok) fillSettingsForm(); });
}

if (isSettings) initSettings();
else initNotch();
