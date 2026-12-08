// Widgets: pure logic ported from source quicksettings.ts, pomodoro.ts,
// weather.ts and nook.ts (types stripped, behaviour kept), plus the DOM
// widgets. The Tauri bridge is imported lazily so this module loads before
// tauri.js exists.
let bridgePromise = null;
function bridge() {
  if (!bridgePromise) bridgePromise = import("./tauri.js");
  return bridgePromise;
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function cleanError(error) {
  return String(error).replace(/^Error: /, "");
}

// ---------------------------------------------------------------------------
// quicksettings.ts (ported)
// ---------------------------------------------------------------------------

const clampLevel = (level) => (Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0);

/** What a slider movement asks Windows to do. Reaching zero mutes the endpoint. */
export function volumeCommand(level) {
  const clamped = clampLevel(level);
  return { level: clamped, muted: clamped <= 0 };
}

/** Where the thumb sits, as the 0–100 the slider speaks. */
export function volumePercent(level) {
  return Math.round(clampLevel(level) * 100);
}

export function volumeLabel(level, muted) {
  return muted ? "Mute" : `${volumePercent(level)}%`;
}

/** The panel has nothing honest to show when the display cannot report itself. */
export function brightnessLabel(value, supported) {
  return supported ? `${Math.round(value)}%` : "-";
}

// ---------------------------------------------------------------------------
// pomodoro.ts (ported)
// ---------------------------------------------------------------------------

export const POMODORO_MODES = [
  { id: "focus", label: "Fokus", seconds: 25 * 60 },
  { id: "short", label: "Istirahat singkat", seconds: 5 * 60 },
  { id: "long", label: "Istirahat panjang", seconds: 15 * 60 },
];

export function initialPomodoro(mode = POMODORO_MODES[0]) {
  return { mode, remaining: mode.seconds, running: false, finished: false, deadline: null, feedbackUntil: null };
}

function tick(state, now) {
  if (!state.running || state.deadline === null) {
    return state.feedbackUntil !== null && now >= state.feedbackUntil
      ? { ...state, feedbackUntil: null }
      : state;
  }
  const remaining = Math.max(0, Math.ceil((state.deadline - now) / 1000));
  if (remaining === 0) {
    return { ...state, remaining: 0, running: false, finished: true, deadline: null, feedbackUntil: now + 3000 };
  }
  return remaining === state.remaining ? state : { ...state, remaining };
}

/** Wall-clock deadlines survive collapse, slow frames and sleep/resume. */
export function pomodoroReducer(state, action) {
  if (action.type === "reset") return initialPomodoro(state.mode);
  if (action.type === "next-mode") {
    const next = (POMODORO_MODES.findIndex((mode) => mode.id === state.mode.id) + 1) % POMODORO_MODES.length;
    return initialPomodoro(POMODORO_MODES[next]);
  }
  if (action.type === "tick") return tick(state, action.now);
  if (state.running) {
    const current = tick(state, action.now);
    return current.finished ? current : { ...current, running: false, deadline: null };
  }
  const current = state.finished ? initialPomodoro(state.mode) : state;
  return { ...current, running: true, deadline: action.now + current.remaining * 1000, feedbackUntil: null };
}

export function pomodoroIndicator(state) {
  if (state.feedbackUntil !== null) return "finished";
  if (state.running) return "running";
  if (!state.finished && state.remaining < state.mode.seconds) return "paused";
  return null;
}

export function pomodoroTime(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// weather.ts (ported)
// ---------------------------------------------------------------------------

export const WEATHER_REFRESH_MS = 15 * 60_000;
export const WEATHER_STALE_MS = 30 * 60_000;

export function weatherCondition(code, day) {
  const conditions = {
    0: day ? "Cerah" : "Malam cerah", 1: "Umumnya cerah", 2: "Cerah berawan", 3: "Mendung",
    45: "Berkabut", 48: "Kabut beku", 51: "Gerimis ringan", 53: "Gerimis", 55: "Gerimis lebat",
    56: "Gerimis beku", 57: "Gerimis beku lebat", 61: "Hujan ringan", 63: "Hujan", 65: "Hujan lebat",
    66: "Hujan beku", 67: "Hujan beku lebat", 71: "Salju ringan", 73: "Salju", 75: "Salju lebat", 77: "Butiran salju",
    80: "Hujan lokal ringan", 81: "Hujan lokal", 82: "Hujan lokal lebat", 85: "Salju lokal", 86: "Salju lokal lebat",
    95: "Badai petir", 96: "Petir dan hujan es", 97: "Badai petir lebat", 99: "Petir dan hujan es lebat",
  };
  return conditions[code] ?? "Kondisi tidak diketahui";
}

function temperature(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= -100 && value <= 70;
}

export function weatherTime(at, timezone) {
  return new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }).format(at);
}

export function parseWeather(value, now = Date.now()) {
  const data = value;
  const current = data?.current;
  if (!temperature(current?.temperature_2m) || !Number.isFinite(current?.time)
    || current.time <= 0 || current.time * 1000 > now + 10 * 60_000 || typeof current?.weather_code !== "number") {
    throw new Error("Data cuaca yang diterima tidak lengkap.");
  }
  const timezone = data.timezone ?? "UTC";
  weatherTime(current.time * 1000, timezone);
  const hourly = (data.hourly?.time ?? []).flatMap((at, index) => {
    const degrees = data.hourly?.temperature_2m?.[index];
    if (typeof at !== "number" || !Number.isFinite(at) || at * 1000 <= now || !temperature(degrees)) return [];
    return [{ at: at * 1000, label: weatherTime(at * 1000, timezone), temperature: Math.round(degrees) }];
  }).sort((a, b) => a.at - b.at).slice(0, 4);
  return { temperature: Math.round(current.temperature_2m), condition: weatherCondition(current.weather_code, current.is_day !== 0), currentAt: current.time * 1000, timezone, hourly };
}

export function createWeatherLoader(request) {
  let cache = null;
  let flight = null;
  return (location, followWindows, force = false) => {
    const key = JSON.stringify([location, followWindows]);
    if (flight?.key === key) return flight.promise;
    if (!force && cache?.key === key && cache.until > Date.now()) return Promise.resolve(cache.data);
    const promise = request(location, followWindows).then((value) => {
      const data = parseWeather(value);
      cache = { key, data, until: Date.now() + WEATHER_REFRESH_MS };
      return data;
    }).finally(() => { if (flight?.promise === promise) flight = null; });
    flight = { key, promise };
    return promise;
  };
}

// ---------------------------------------------------------------------------
// nook.ts calendar bits (ported)
// ---------------------------------------------------------------------------

export const DAY_SHORT = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"];
export const MONTH_ID = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
];
export const MONTH_SHORT_ID = [
  "Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
  "Jul", "Agu", "Sep", "Okt", "Nov", "Des",
];
export const WEEKDAY_ID = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
export const calendarTitle = (date) => `${MONTH_ID[date.getMonth()]} ${date.getFullYear()}`;
export const compactMonth = (date) => MONTH_SHORT_ID[date.getMonth()];
export const weekdayLong = (date) => WEEKDAY_ID[date.getDay()];

function isoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// ---------------------------------------------------------------------------
// Quick Settings
// ---------------------------------------------------------------------------

export function renderQuickSettings(container) {
  const root = el("div", "notch-qs-widget");
  const errorEl = el("p", "notch-widget-notice");
  errorEl.setAttribute("role", "alert");
  errorEl.hidden = true;

  const volRow = el("div", "notch-qs-row");
  volRow.append(el("label", "notch-qs-field-label", "Volume"));
  const volSlider = document.createElement("input");
  volSlider.type = "range";
  volSlider.min = "0";
  volSlider.max = "100";
  volSlider.value = "50";
  volSlider.setAttribute("aria-label", "Volume");
  const volValue = el("span", "notch-qs-value", "50%");
  volRow.append(volSlider, volValue);

  const brightRow = el("div", "notch-qs-row");
  brightRow.append(el("label", "notch-qs-field-label", "Kecerahan"));
  const brightSlider = document.createElement("input");
  brightSlider.type = "range";
  brightSlider.min = "0";
  brightSlider.max = "100";
  brightSlider.value = "50";
  brightSlider.setAttribute("aria-label", "Kecerahan layar");
  const brightValue = el("span", "notch-qs-value", "-");
  brightRow.append(brightSlider, brightValue);

  const actions = el("div", "notch-qs-actions");
  const muteBtn = el("button", "notch-qs-btn", "Mute");
  muteBtn.type = "button";
  muteBtn.setAttribute("aria-label", "Senyapkan audio");
  muteBtn.setAttribute("aria-pressed", "false");
  const dndBtn = el("button", "notch-qs-btn", "DND");
  dndBtn.type = "button";
  dndBtn.setAttribute("aria-label", "Aktifkan DND");
  dndBtn.setAttribute("aria-pressed", "false");
  const lockBtn = el("button", "notch-qs-btn", "Kunci");
  lockBtn.type = "button";
  lockBtn.setAttribute("aria-label", "Kunci Layar");
  const sleepBtn = el("button", "notch-qs-btn", "Tidur");
  sleepBtn.type = "button";
  sleepBtn.setAttribute("aria-label", "Sleep");
  const hibernateBtn = el("button", "notch-qs-btn", "Hibernasi");
  hibernateBtn.type = "button";
  hibernateBtn.setAttribute("aria-label", "Hibernasi");
  const shutdownBtn = el("button", "notch-qs-btn", "Matikan");
  shutdownBtn.type = "button";
  shutdownBtn.setAttribute("aria-label", "Matikan komputer");
  actions.append(muteBtn, dndBtn, lockBtn, sleepBtn, hibernateBtn, shutdownBtn);
  root.append(errorEl, volRow, brightRow, actions);
  container.append(root);

  let closed = false;
  let vol = { level: 0.5, muted: false };
  let bright = 50;
  let brightSupported = true;
  let dnd = false;
  let dndSupported = true;
  let brightTimer = null;
  let brightInFlight = false;
  let latestBright = null;

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  function paintVolume() {
    volSlider.value = String(volumePercent(vol.level));
    volValue.textContent = volumeLabel(vol.level, vol.muted);
    muteBtn.textContent = vol.muted ? "Bunyikan" : "Mute";
    muteBtn.setAttribute("aria-label", vol.muted ? "Bunyikan audio" : "Senyapkan audio");
    muteBtn.setAttribute("aria-pressed", String(vol.muted));
  }

  function paintBrightness() {
    brightSlider.value = String(bright);
    brightSlider.disabled = !brightSupported;
    brightValue.textContent = brightnessLabel(bright, brightSupported);
  }

  function paintDnd() {
    dndBtn.disabled = !dndSupported;
    dndBtn.setAttribute("aria-pressed", String(dnd));
    dndBtn.setAttribute("aria-label", dnd ? "Nonaktifkan DND" : "Aktifkan DND");
  }

  function reReadVolume() {
    bridge().then(({ invoke }) => invoke("volume_get")).then((res) => {
      if (!closed) { vol = res; paintVolume(); }
    }).catch(() => {});
  }

  function flushBrightness() {
    brightTimer = null;
    if (brightInFlight) return;
    const value = latestBright;
    latestBright = null;
    if (value === null) return;
    brightInFlight = true;
    bridge().then(({ invoke }) => invoke("brightness_set", { value })).then(() => {
      brightInFlight = false;
      if (latestBright !== null) brightTimer = setTimeout(flushBrightness, 0);
    }).catch(() => {
      brightInFlight = false;
      // The display is the only authority on what it accepted; re-read it.
      bridge().then(({ invoke }) => invoke("quicksettings_get")).then((qs) => {
        if (closed) return;
        bright = qs.brightness;
        brightSupported = qs.brightnessSupported;
        paintBrightness();
      }).catch(() => {
        brightSupported = false;
        paintBrightness();
      });
    });
  }

  volSlider.addEventListener("input", () => {
    const next = volumeCommand(Number(volSlider.value) / 100);
    vol = next;
    paintVolume();
    bridge().then(({ invoke }) => invoke("volume_set", next)).catch(() => reReadVolume());
  });
  muteBtn.addEventListener("click", () => {
    const next = { level: vol.level, muted: !vol.muted };
    vol = next;
    paintVolume();
    bridge().then(({ invoke }) => invoke("volume_set", next)).catch(() => reReadVolume());
  });
  brightSlider.addEventListener("input", () => {
    bright = Number(brightSlider.value);
    paintBrightness();
    latestBright = bright;
    if (brightTimer === null) brightTimer = setTimeout(flushBrightness, 100);
  });
  dndBtn.addEventListener("click", () => {
    bridge().then(({ invoke }) => invoke("dnd_toggle")).then((res) => {
      if (!closed) { dnd = res; paintDnd(); }
    }).catch((error) => showError(cleanError(error)));
  });
  function power(command, confirmMessage) {
    if (confirmMessage && !window.confirm(confirmMessage)) return;
    showError("");
    bridge().then(({ invoke }) => invoke(command)).catch((error) => showError(cleanError(error)));
  }
  lockBtn.addEventListener("click", () => power("system_lock"));
  sleepBtn.addEventListener("click", () => power("system_sleep", "Tidurkan komputer?"));
  hibernateBtn.addEventListener("click", () => power("system_hibernate", "Hibernasi komputer?"));
  shutdownBtn.addEventListener("click", () => power("system_shutdown", "Matikan komputer sekarang?"));

  bridge().then(({ invoke }) => {
    if (closed) return;
    invoke("volume_get").then((res) => {
      if (!closed) { vol = res; paintVolume(); }
    }).catch(() => showError("Volume tidak dapat dibaca"));
    invoke("quicksettings_get").then((qs) => {
      if (closed) return;
      bright = qs.brightness;
      brightSupported = qs.brightnessSupported;
      dnd = qs.dnd;
      dndSupported = qs.dndSupported;
      paintBrightness();
      paintDnd();
    }).catch(() => {
      brightSupported = false;
      dndSupported = false;
      paintBrightness();
      paintDnd();
    });
  }).catch(() => showError("Tauri tidak tersedia"));

  paintVolume();
  paintBrightness();
  paintDnd();

  return () => {
    closed = true;
    if (brightTimer !== null) clearTimeout(brightTimer);
    root.remove();
  };
}

// ---------------------------------------------------------------------------
// System Monitor
// ---------------------------------------------------------------------------

export function renderSysmon(container) {
  const root = el("div", "notch-sysmon-widget");
  const notice = el("p", "notch-widget-notice", "Membaca penggunaan sistem…");
  notice.setAttribute("role", "status");
  const readings = el("div", "notch-system-readings");
  readings.hidden = true;

  function lane(label) {
    const row = el("div", "notch-metric-lane");
    const reading = el("div", "notch-metric-reading");
    const labelEl = el("span", null, label);
    const valueEl = el("span");
    const subEl = el("small");
    const strongEl = el("strong");
    valueEl.append(subEl, strongEl);
    reading.append(labelEl, valueEl);
    const bar = document.createElement("progress");
    bar.max = 100;
    bar.value = 0;
    bar.setAttribute("aria-label", label);
    row.append(reading, bar);
    readings.append(row);
    return { subEl, strongEl, bar };
  }

  const cpu = lane("CPU");
  const mem = lane("RAM");
  const disk = lane("Disk");
  root.append(notice, readings);
  container.append(root);

  let closed = false;

  function fetchStats() {
    bridge().then(({ invoke }) => invoke("sysinfo_stats")).then((stats) => {
      if (closed) return;
      notice.hidden = true;
      readings.hidden = false;
      cpu.strongEl.textContent = `${Math.round(stats.cpuPercent)}%`;
      cpu.bar.value = Math.max(0, Math.min(100, stats.cpuPercent));
      mem.subEl.textContent = `${stats.memUsedGb.toFixed(1)}G / ${stats.memTotalGb.toFixed(1)}G`;
      mem.strongEl.textContent = `${Math.round(stats.memPercent)}%`;
      mem.bar.value = Math.max(0, Math.min(100, stats.memPercent));
      disk.subEl.textContent = `${Math.round(stats.diskUsedGb)}G / ${Math.round(stats.diskTotalGb)}G`;
      disk.strongEl.textContent = `${Math.round(stats.diskPercent)}%`;
      disk.bar.value = Math.max(0, Math.min(100, stats.diskPercent));
      disk.bar.setAttribute("aria-label", `Disk (${stats.diskLabel})`);
    }).catch(() => {
      if (closed) return;
      notice.hidden = false;
      notice.textContent = "Data sistem belum tersedia. Mencoba lagi…";
    });
  }

  fetchStats();
  const id = setInterval(fetchStats, 2000);
  return () => {
    closed = true;
    clearInterval(id);
    root.remove();
  };
}

// ---------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------

export function renderCalendar(container) {
  const root = el("div", "notch-calendar");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Kalender");
  const heading = el("div", "calendar-heading");
  const prevBtn = el("button", "calendar-nav", "Sebelumnya");
  prevBtn.type = "button";
  prevBtn.setAttribute("aria-label", "Bulan sebelumnya");
  const titleBtn = el("button", "calendar-month", calendarTitle(new Date()));
  titleBtn.type = "button";
  titleBtn.setAttribute("aria-label", "Kembali ke hari ini");
  const nextBtn = el("button", "calendar-nav", "Berikutnya");
  nextBtn.type = "button";
  nextBtn.setAttribute("aria-label", "Bulan berikutnya");
  heading.append(prevBtn, titleBtn, nextBtn);
  const jump = document.createElement("input");
  jump.type = "date";
  jump.setAttribute("aria-label", "Lompat ke tanggal");
  const grid = el("div", "calendar-grid");
  const agenda = el("div", "calendar-agenda-empty");
  agenda.setAttribute("aria-live", "polite");
  const agendaDate = el("span");
  const agendaNote = el("small", null, "Agenda belum terhubung");
  agenda.append(agendaDate, agendaNote);
  root.append(heading, jump, grid, agenda);
  container.append(root);

  const today = new Date();
  const todayKey = isoDate(today);
  let viewYear = today.getFullYear();
  let viewMonth = today.getMonth();
  let selected = new Date(today.getFullYear(), today.getMonth(), today.getDate());

  function paint() {
    const viewDate = new Date(viewYear, viewMonth, 1);
    titleBtn.textContent = calendarTitle(viewDate);
    jump.value = isoDate(selected);
    grid.textContent = "";
    for (const day of DAY_SHORT) grid.append(el("span", "calendar-weekday-head", day));
    const offset = (viewDate.getDay() + 6) % 7;
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    for (let i = 0; i < offset; i++) grid.append(el("span", "calendar-day-empty"));
    for (let day = 1; day <= daysInMonth; day++) {
      const date = new Date(viewYear, viewMonth, day);
      const btn = el("button", "calendar-date-button", String(day));
      btn.type = "button";
      const isToday = isoDate(date) === todayKey;
      const isSelected = isoDate(date) === isoDate(selected);
      if (isToday) btn.setAttribute("aria-current", "date");
      btn.setAttribute("aria-pressed", String(isSelected));
      btn.setAttribute("aria-label", `${weekdayLong(date)}, ${day} ${calendarTitle(date)}`);
      btn.addEventListener("click", () => {
        selected = date;
        paint();
      });
      grid.append(btn);
    }
    const isToday = isoDate(selected) === todayKey;
    agendaDate.textContent = isToday
      ? "Hari ini"
      : `${weekdayLong(selected)}, ${selected.getDate()} ${compactMonth(selected)} ${selected.getFullYear()}`;
  }

  prevBtn.addEventListener("click", () => {
    viewMonth -= 1;
    if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
    paint();
  });
  nextBtn.addEventListener("click", () => {
    viewMonth += 1;
    if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
    paint();
  });
  titleBtn.addEventListener("click", () => {
    viewYear = today.getFullYear();
    viewMonth = today.getMonth();
    selected = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    paint();
  });
  jump.addEventListener("change", () => {
    if (!jump.value) return;
    const [y, m, d] = jump.value.split("-").map(Number);
    if (!y || !m || !d) return;
    selected = new Date(y, m - 1, d);
    viewYear = y;
    viewMonth = m - 1;
    paint();
  });

  paint();
  return () => root.remove();
}

// ---------------------------------------------------------------------------
// Pomodoro
// ---------------------------------------------------------------------------

export function renderPomodoro(container) {
  const root = el("div", "notch-pomodoro");
  const modesRow = el("div", "notch-pomodoro-modes");
  const modeBtns = POMODORO_MODES.map((mode) => {
    const btn = el("button", "notch-pomodoro-mode", mode.label);
    btn.type = "button";
    btn.setAttribute("aria-pressed", "false");
    modesRow.append(btn);
    return btn;
  });
  const timeEl = el("div", "notch-pomodoro-time", pomodoroTime(POMODORO_MODES[0].seconds));
  const statusEl = el("div", "notch-pomodoro-status");
  statusEl.setAttribute("aria-live", "polite");
  const actions = el("div", "notch-pomodoro-actions");
  const toggleBtn = el("button", "notch-pomodoro-btn", "Mulai");
  toggleBtn.type = "button";
  const resetBtn = el("button", "notch-pomodoro-btn", "Reset");
  resetBtn.type = "button";
  actions.append(toggleBtn, resetBtn);
  root.append(modesRow, timeEl, statusEl, actions);
  container.append(root);

  let state = initialPomodoro();
  let closed = false;

  function dispatch(action) {
    state = pomodoroReducer(state, action);
    paint();
  }

  function paint() {
    timeEl.textContent = pomodoroTime(state.remaining);
    statusEl.textContent = state.finished ? "Selesai" : "";
    toggleBtn.textContent = state.running ? "Jeda" : "Mulai";
    modeBtns.forEach((btn, index) => {
      btn.setAttribute("aria-pressed", String(POMODORO_MODES[index].id === state.mode.id));
    });
  }

  modeBtns.forEach((btn, index) => {
    btn.addEventListener("click", () => {
      state = initialPomodoro(POMODORO_MODES[index]);
      paint();
    });
  });
  toggleBtn.addEventListener("click", () => dispatch({ type: "toggle", now: Date.now() }));
  resetBtn.addEventListener("click", () => dispatch({ type: "reset" }));

  const id = setInterval(() => {
    if (!closed) dispatch({ type: "tick", now: Date.now() });
  }, 250);
  paint();
  return () => {
    closed = true;
    clearInterval(id);
    root.remove();
  };
}

// ---------------------------------------------------------------------------
// Weather
// ---------------------------------------------------------------------------

export function renderWeather(container) {
  const root = el("div", "notch-weather-widget");
  const searchRow = el("div", "notch-weather-search");
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.placeholder = "Cari kota";
  searchInput.setAttribute("aria-label", "Cari kota");
  const searchBtn = el("button", "notch-weather-search-btn", "Cari");
  searchBtn.type = "button";
  searchRow.append(searchInput, searchBtn);
  const resultsEl = el("div", "notch-weather-results");
  const statusEl = el("p", "notch-widget-notice");
  statusEl.setAttribute("role", "status");
  statusEl.hidden = true;
  const dataEl = el("div", "notch-weather");
  dataEl.hidden = true;
  const header = el("div", "notch-weather-header");
  const locationEl = el("span", "notch-widget-label", "Cuaca");
  const sourceBtn = el("button", "notch-weather-source", "Open-Meteo");
  sourceBtn.type = "button";
  sourceBtn.title = "Sumber data cuaca Open-Meteo";
  header.append(locationEl, sourceBtn);
  const nowEl = el("div", "notch-weather-now");
  const tempEl = el("span", "notch-weather-temp");
  const detailEl = el("span", "notch-weather-detail");
  const conditionEl = el("span", "notch-weather-condition");
  const metaEl = el("small");
  detailEl.append(conditionEl, metaEl);
  nowEl.append(tempEl, detailEl);
  const hoursEl = el("div", "notch-weather-hours");
  hoursEl.setAttribute("role", "group");
  hoursEl.setAttribute("aria-label", "Prakiraan per jam");
  const retryBtn = el("button", "notch-weather-retry", "Coba lagi");
  retryBtn.type = "button";
  retryBtn.hidden = true;
  dataEl.append(header, nowEl, hoursEl, retryBtn);
  root.append(searchRow, resultsEl, statusEl, dataEl);
  container.append(root);

  let closed = false;
  let location = null;
  let followWindows = true;
  let busy = false;
  let data = null;
  let error = "";
  let load = null;

  function showStatus(message) {
    statusEl.textContent = message;
    statusEl.hidden = !message;
  }

  function paint() {
    const stale = !!data && (!!error || Date.now() - data.currentAt > WEATHER_STALE_MS);
    if (!data) {
      dataEl.hidden = true;
      if (!busy) showStatus(!location ? "Pilih lokasi untuk melihat cuaca." : error || "Cuaca belum tersedia. Periksa koneksi dan lokasi.");
      return;
    }
    dataEl.hidden = false;
    retryBtn.hidden = !error;
    locationEl.textContent = location?.name ?? "Cuaca";
    locationEl.title = location?.name ?? "";
    tempEl.textContent = `${data.temperature}°`;
    conditionEl.textContent = data.condition;
    metaEl.textContent = `${stale ? "Data lama" : "Data"} · ${weatherTime(data.currentAt, data.timezone)}`;
    hoursEl.textContent = "";
    if (data.hourly.length) {
      for (const hour of data.hourly) {
        const span = el("span", "notch-weather-hour");
        span.append(el("span", "notch-weather-hour-label", hour.label));
        span.append(el("span", "notch-weather-hour-temp", `${hour.temperature}°`));
        hoursEl.append(span);
      }
    } else {
      hoursEl.append(el("span", "notch-weather-hour-label", "Prakiraan belum tersedia"));
    }
    showStatus(error);
  }

  function refresh(force = false) {
    if (!location || busy) return;
    busy = true;
    showStatus("Memuat cuaca…");
    load(location, followWindows, force).then((reading) => {
      if (closed) return;
      busy = false;
      data = reading;
      error = "";
      paint();
    }).catch((reason) => {
      if (closed) return;
      busy = false;
      error = cleanError(reason);
      paint();
    });
  }

  function search() {
    const query = searchInput.value.trim();
    if (!query) return;
    busy = true;
    showStatus("Memuat cuaca…");
    resultsEl.textContent = "";
    bridge().then(({ invoke }) => invoke("weather_search", { query })).then((results) => {
      if (closed) return;
      busy = false;
      resultsEl.textContent = "";
      if (!results.length) {
        showStatus("Lokasi tidak ditemukan.");
        return;
      }
      showStatus("");
      for (const result of results) {
        const btn = el("button", "notch-weather-result", result.name);
        btn.type = "button";
        btn.addEventListener("click", () => {
          location = result;
          resultsEl.textContent = "";
          data = null;
          refresh(true);
        });
        resultsEl.append(btn);
      }
    }).catch((reason) => {
      if (closed) return;
      busy = false;
      showStatus(cleanError(reason));
    });
  }

  searchBtn.addEventListener("click", search);
  searchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") search();
  });
  retryBtn.addEventListener("click", () => refresh(true));
  sourceBtn.addEventListener("click", () => {
    bridge().then(({ invoke }) => invoke("weather_open_source").catch(() => {})).catch(() => {});
  });

  bridge().then(({ invoke }) => {
    if (closed) return;
    load = createWeatherLoader((loc, follow) => invoke("weather_get", { location: loc, followWindows: follow }));
    invoke("config_get").then((config) => {
      if (closed) return;
      followWindows = config.weatherFollowWindows ?? true;
      if (config.weatherLocation) {
        location = config.weatherLocation;
        refresh();
      } else {
        paint();
      }
    }).catch(() => paint());
  }).catch(() => showStatus("Tauri tidak tersedia"));

  paint();
  return () => {
    closed = true;
    root.remove();
  };
}
