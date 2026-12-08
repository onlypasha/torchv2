// Media panel: pure logic ported from source media.ts / lyrics.ts (types
// stripped, behaviour kept), plus the DOM panel. The Tauri bridge is imported
// lazily so this module loads before tauri.js exists.
let bridgePromise = null;
function bridge() {
  if (!bridgePromise) bridgePromise = import("./tauri.js");
  return bridgePromise;
}

export const LYRIC_UNAVAILABLE = "Lirik belum tersedia";
export const LYRIC_LOADING = "Mencari lirik…";
export const LYRIC_FAILED = "Lirik tidak dapat dimuat";

// ---------------------------------------------------------------------------
// media.ts (ported)
// ---------------------------------------------------------------------------

export function trackIdentity(media) {
  return [media.source, media.title, media.artist, media.album].join("\u0000");
}

/** `m:ss`, or `h:mm:ss` for the rare long track. */
export function mediaTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  const tail = `${minutes}:${String(seconds).padStart(2, "0")}`;
  return hours > 0 ? `${hours}:${tail.padStart(5, "0")}` : tail;
}

/** 0–100 for the progress fill; a track with no known length stays at 0. */
export function mediaPercent(positionMs, durationMs) {
  if (!Number.isFinite(positionMs) || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return Math.min(100, Math.max(0, (positionMs / durationMs) * 100));
}

/** Where a pointer at `ratio` of the bar lands, in milliseconds. */
export function seekTarget(ratio, durationMs) {
  if (!Number.isFinite(ratio) || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, ratio)) * durationMs);
}

/** Retains artwork for the same song. */
export function mergeMediaState(previous, next) {
  if (!next) return null;
  if (!previous) return next;
  const sameSong =
    previous.title === next.title &&
    previous.artist === next.artist &&
    previous.album === next.album &&
    previous.source === next.source;
  if (!sameSong) return next;
  const merged = { ...next };
  if (!merged.thumbnail && previous.thumbnail) merged.thumbnail = previous.thumbnail;
  return merged;
}

export const MAX_SAMPLE_AGE_MS = 2_000;

/** Where a payload's own sample stands now, after its trip through IPC. */
export function projectSample(media, receivedAtMs) {
  const rate = media.playbackRate && media.playbackRate > 0 ? media.playbackRate : 1;
  const age = media.sampledAtMs
    ? Math.min(MAX_SAMPLE_AGE_MS, Math.max(0, receivedAtMs - media.sampledAtMs))
    : 0;
  const projected = media.positionMs + (media.playing ? age * rate : 0);
  return media.durationMs > 0 ? Math.min(media.durationMs, projected) : projected;
}

/** A readable app name from an executable name or a packaged-app AUMID. */
export function appName(source) {
  const tail = source.split(/[\\/]/).at(-1) ?? "";
  const entry = tail.includes("!") ? (tail.split("!").at(-1) ?? "") : tail;
  const bare = entry.replace(/\.exe$/i, "");
  return bare.split(".").at(-1) || bare;
}

/** A session can exist while a player is stopped; the panel still shows it. */
export function mediaCaption(media) {
  if (!media) return { title: "Tidak ada media", artist: "", album: "" };
  const album = media.album.trim();
  const title = media.title.trim() || album || "Media";
  const artist = media.artist.trim() || appName(media.source);
  return { title, artist, album: album === title ? "" : album };
}

export const REPEAT_LABEL = { none: "Repeat mati", list: "Repeat semua", track: "Repeat satu" };

/** Off -> all -> one -> off, the order every player's repeat button uses. */
export function nextRepeat(mode) {
  return mode === "none" ? "list" : mode === "list" ? "track" : "none";
}

/** A seek is optimistic until the player confirms it. */
export function seekSettled(targetMs, incomingMs) {
  return Math.abs(incomingMs - targetMs) < 1500;
}

// ---------------------------------------------------------------------------
// lyrics.ts (ported)
// ---------------------------------------------------------------------------

export function normalizeLyricsQuery(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\uFFFD/g, "").trim();
}

const VERSION_MARKERS = [
  "live", "acoustic", "instrumental", "karaoke", "remix", "demo", "cover", "sped up", "nightcore",
];

const escapePattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function hasMarker(text, marker) {
  const pattern = escapePattern(marker).replace(/\s+/g, "[\\s-]+");
  return new RegExp(`(^|[^a-z0-9])${pattern}($|[^a-z0-9])`, "i").test(text);
}

function versionMarkers(title) {
  return VERSION_MARKERS.filter((marker) => hasMarker(title, marker));
}

/** Remove credits/mastering noise, but keep performance labels. */
export function cleanTrackTitle(title) {
  return title
    .replace(/\s*[([/]\s*(feat|ft|featuring|with)\.?\s+.*?[)\]]/gi, "")
    .replace(/\s+(?:-\s+)?(?:feat|ft|featuring)\.?\s+.*?(?=\s+-\s+|$)/gi, "")
    .replace(/\s+-\s+.*?(remaster|radio edit|single|version).*$/i, (suffix) =>
      versionMarkers(suffix).length > 0 ? suffix : "",
    )
    .trim();
}

/**
 * LRC is a pile of `[mm:ss.xx]` prefixes, sometimes several on one line.
 * Lines without a timestamp are metadata, but global `[offset:+-ms]` shifts
 * the entire lyric timeline.
 */
export function parseLrc(text) {
  const lines = [];
  const stamp = /\[(\d+):(\d+(?:[.:]\d+)?)\]/g;
  const offsetRegex = /\[offset:\s*([+-]?\d+)\s*\]/i;
  let globalOffsetMs = 0;

  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const offsetMatch = offsetRegex.exec(trimmed);
    if (offsetMatch) {
      const parsedOffset = Number(offsetMatch[1]);
      if (Number.isFinite(parsedOffset)) globalOffsetMs = parsedOffset;
      continue;
    }
    const times = [];
    let match;
    stamp.lastIndex = 0;
    while ((match = stamp.exec(trimmed)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2].replace(":", "."));
      if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
        times.push(Math.round((minutes * 60 + seconds) * 1000));
      }
    }
    if (times.length === 0) continue;
    const words = trimmed.replace(stamp, "").trim();
    for (const timeMs of times) lines.push({ timeMs, text: words });
  }
  // Preserve the existing stamp-minus-offset convention.
  for (const line of lines) line.timeMs = Math.max(0, line.timeMs - globalOffsetMs);
  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

/** Index of the line being sung, or -1 before the first one starts. */
export function activeLyricIndex(lines, positionMs, leadMs = 0) {
  if (lines.length === 0) return -1;
  const effectiveMs = positionMs + leadMs;
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].timeMs <= effectiveMs) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** The three rows the widget shows: previous, current, next. */
export function lyricWindow(lines, positionMs, leadMs = 0) {
  if (lines.length === 0) return { index: -1, previous: "", current: "", next: "" };
  const index = activeLyricIndex(lines, positionMs, leadMs);
  const at = index < 0 ? 0 : index;
  return {
    index,
    previous: at > 0 ? lines[at - 1].text : "",
    current: lines[at].text,
    next: at + 1 < lines.length ? lines[at + 1].text : "",
  };
}

export const MAX_DURATION_DIFF_SEC = 2.0;

function plainText(text) {
  if (!text) return "";
  return text.replace(/\r\n/g, "\n").split("\n").map((line) => line.trim()).filter(Boolean).join("\n");
}

function rank(items, durationMs, markers) {
  const target = durationMs > 0 ? durationMs / 1000 : 0;
  return items
    .map((item) => {
      const known = typeof item.duration === "number" && item.duration > 0;
      const diff = target > 0 && known ? Math.abs(item.duration - target) : Number.POSITIVE_INFINITY;
      const text = `${item.trackName ?? ""} ${item.albumName ?? ""}`;
      const misses = markers.filter((marker) => !hasMarker(text, marker)).length
        + VERSION_MARKERS.filter((marker) => !markers.includes(marker) && hasMarker(text, marker)).length;
      const lengthScore = target > 0 ? (known ? diff : 99) : 0;
      return { item, score: misses * 6 + lengthScore };
    })
    .sort((a, b) => a.score - b.score);
}

function lengthMatches(item, durationMs) {
  if (durationMs <= 0) return true;
  const known = typeof item.duration === "number" && item.duration > 0;
  return !known || Math.abs(item.duration - durationMs / 1000) <= MAX_DURATION_DIFF_SEC;
}

function normalizeForMatch(text) {
  return normalizeLyricsQuery(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function baseTrackTitle(title) {
  return normalizeForMatch(cleanTrackTitle(title)
    .replace(/\s*[([]([^)[\]]*)[)\]]/g, (suffix, qualifier) =>
      versionMarkers(qualifier).length > 0 ? "" : suffix,
    )
    .replace(/\s+-\s+(.+)$/, (suffix, qualifier) =>
      versionMarkers(qualifier).length > 0 ? "" : suffix,
    ));
}

function matchesTrack(candidate, title, artist) {
  const cleanTitle = baseTrackTitle(title);
  if (cleanTitle && cleanTitle !== baseTrackTitle(candidate.trackName ?? "")) return false;
  const cleanArtist = normalizeForMatch(artist);
  const candArtist = normalizeForMatch(candidate.artistName ?? "");
  if (cleanArtist && !candArtist) return false;
  if (cleanArtist && candArtist) {
    const artistTokens = cleanArtist.split(" ").filter((t) => t.length > 1);
    const candArtistTokens = candArtist.split(" ").filter((t) => t.length > 1);
    const matchedArtist = artistTokens.filter((token) => candArtistTokens.includes(token));
    if (artistTokens.length > 0 && matchedArtist.length === 0) return false;
  }
  return true;
}

/** Choose the best answer, including a plain one when nothing timed fits. */
export function pickSheet(candidates, durationMs, title = "", artist = "") {
  const markers = versionMarkers(title);
  const filtered = candidates.filter((item) => {
    if (!matchesTrack(item, title, artist)) return false;
    const candidateTitle = item.trackName ?? "";
    const album = item.albumName ?? "";
    if (!markers.every((marker) => hasMarker(`${candidateTitle} ${album}`, marker))) return false;
    return !title || VERSION_MARKERS.every((marker) => markers.includes(marker) ||
      (!hasMarker(candidateTitle, marker) &&
        (marker === "demo" || marker === "cover" || !hasMarker(album, marker))),
    );
  });
  const synced = filtered.filter((item) =>
    typeof item.syncedLyrics === "string" &&
    item.syncedLyrics.trim().length > 0 &&
    lengthMatches(item, durationMs),
  );
  for (const candidate of rank(synced, durationMs, markers)) {
    const lines = parseLrc(candidate.item.syncedLyrics);
    if (lines.some((line) => line.text.length > 0)) return { lines, plain: "" };
  }
  const plain = filtered.filter((item) => plainText(item.plainLyrics).length > 0 && lengthMatches(item, durationMs));
  const bestPlain = rank(plain, durationMs, markers)[0];
  if (bestPlain) return { lines: [], plain: plainText(bestPlain.item.plainLyrics) };
  return null;
}

const ENDPOINT = "https://lrclib.net/api";
const TIMEOUT_MS = 7000;
const CACHE_LIMIT = 64;
const cache = new Map();

export function clearLyricsCache() {
  cache.clear();
}

function remember(key, value) {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

async function request(path, signal) {
  return fetch(`${ENDPOINT}${path}`, { signal, headers: { accept: "application/json" } });
}

/**
 * Exact match first, then a search. Returns {lines, plain} or null.
 * A 404 is an answer ("this track has no lyrics"), not a network failure.
 */
export async function fetchLyricsSheet(title, artist, album, durationMs = 0, signal) {
  signal?.throwIfAborted();
  const clean = normalizeLyricsQuery(cleanTrackTitle(title));
  const cleanArtist = normalizeLyricsQuery(artist);
  if (!clean || !cleanArtist) return null;
  const albumPart = album?.trim().toLowerCase() ?? "";
  const key = `${clean.toLowerCase()}|${cleanArtist.toLowerCase()}|${albumPart}|${Math.round(durationMs / 1000)}`;
  if (cache.has(key)) return cache.get(key) ?? null;

  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new DOMException("Lyrics request timed out", "TimeoutError")), TIMEOUT_MS);
  const abort = () => timeout.abort();
  signal?.addEventListener("abort", abort, { once: true });

  let exactSheet = null;
  try {
    let query = `?track_name=${encodeURIComponent(clean)}&artist_name=${encodeURIComponent(cleanArtist)}`;
    if (album?.trim()) query += `&album_name=${encodeURIComponent(album.trim())}`;
    if (durationMs > 0) query += `&duration=${Math.round(durationMs / 1000)}`;
    const exact = await request(`/get${query}`, timeout.signal);
    signal?.throwIfAborted();
    if (exact.ok) {
      const body = await exact.json();
      signal?.throwIfAborted();
      exactSheet = pickSheet([body], durationMs, title, artist);
      if (exactSheet && exactSheet.lines.length > 0) {
        remember(key, exactSheet);
        return exactSheet;
      }
    }
    const search = await request(
      `/search?track_name=${encodeURIComponent(clean)}&artist_name=${encodeURIComponent(cleanArtist)}`,
      timeout.signal,
    );
    signal?.throwIfAborted();
    if (search.ok) {
      const body = await search.json();
      signal?.throwIfAborted();
      const found = Array.isArray(body) ? pickSheet(body, durationMs, title, artist) : null;
      const sheet = found && (found.lines.length > 0 || !exactSheet) ? found : exactSheet;
      remember(key, sheet);
      return sheet;
    }
    if (search.status === 404) {
      remember(key, exactSheet);
      return exactSheet;
    }
    return exactSheet;
  } catch (error) {
    signal?.throwIfAborted();
    if (exactSheet) return exactSheet;
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** Timed words, or a plain block, for one track. Returns {lines, plain} or null. */
export function fetchLyrics(title, artist, album, durationMs = 0, signal) {
  return fetchLyricsSheet(title, artist, album, durationMs, signal);
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

const SEEK_HOLD_MS = 5000;

/**
 * Renders the media panel into `container` from an initial MediaState (or
 * null for "Tidak ada media"). Polls media_snapshot every 2s and listens for
 * media-state / media-seek while open. Returns a cleanup function.
 */
export function renderMedia(container, state) {
  const root = el("div", "notch-media");
  const empty = el("div", "notch-media-empty", "Tidak ada media");
  const main = el("div", "notch-media-main");
  const artwork = el("img", "notch-media-artwork");
  artwork.width = 64;
  artwork.height = 64;
  const titleEl = el("div", "notch-media-title");
  const artistEl = el("div", "notch-media-artist");
  const albumEl = el("div", "notch-media-album");
  const lyricEl = el("div", "notch-media-lyric");
  lyricEl.setAttribute("aria-live", "polite");
  const seekRow = el("div", "notch-media-seek");
  const currentEl = el("span", "notch-media-time", "0:00");
  const seek = document.createElement("input");
  seek.type = "range";
  seek.min = "0";
  seek.max = "100";
  seek.value = "0";
  seek.setAttribute("aria-label", "Posisi putar");
  const durationEl = el("span", "notch-media-time", "0:00");
  seekRow.append(currentEl, seek, durationEl);
  const controls = el("div", "notch-media-controls");
  const prevBtn = el("button", "notch-media-btn", "Sebelumnya");
  prevBtn.type = "button";
  prevBtn.setAttribute("aria-label", "Lagu sebelumnya");
  const toggleBtn = el("button", "notch-media-btn", "Putar");
  toggleBtn.type = "button";
  toggleBtn.setAttribute("aria-label", "Putar atau jeda");
  const nextBtn = el("button", "notch-media-btn", "Berikutnya");
  nextBtn.type = "button";
  nextBtn.setAttribute("aria-label", "Lagu berikutnya");
  const shuffleBtn = el("button", "notch-media-btn", "Acak");
  shuffleBtn.type = "button";
  shuffleBtn.setAttribute("aria-label", "Acak");
  const repeatBtn = el("button", "notch-media-btn", REPEAT_LABEL.none);
  repeatBtn.type = "button";
  repeatBtn.setAttribute("aria-label", REPEAT_LABEL.none);
  controls.append(prevBtn, toggleBtn, nextBtn, shuffleBtn, repeatBtn);
  const errorEl = el("p", "notch-widget-notice");
  errorEl.setAttribute("role", "alert");
  errorEl.hidden = true;
  main.append(artwork, titleEl, artistEl, albumEl, lyricEl, seekRow, controls, errorEl);
  root.append(empty, main);
  container.append(root);

  let current = state ?? null;
  let receivedAt = Date.now();
  let closed = false;
  let unlistenState = null;
  let unlistenSeek = null;
  let seekToken = 0;
  let pendingSeek = null;
  let seekTimer = null;
  let seekFailed = false;
  let seekFailedTimer = null;
  let lyricsKey = "";
  let lyricsAbort = null;
  let lyrics = { status: "idle", lines: [], plain: "" };
  let dragging = false;

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  function lyricText() {
    if (lyrics.status === "loading") return LYRIC_LOADING;
    if (lyrics.status === "failed") return LYRIC_FAILED;
    if (lyrics.status === "plain") return lyrics.plain.replace(/\s*\n\s*/g, " ").trim() || LYRIC_UNAVAILABLE;
    if (lyrics.status === "ready") {
      const pos = current ? projectSample(current, Date.now()) : 0;
      return lyricWindow(lyrics.lines, pos).current || LYRIC_UNAVAILABLE;
    }
    return LYRIC_UNAVAILABLE;
  }

  function paintLyrics() {
    lyricEl.dataset.status = lyrics.status;
    lyricEl.textContent = lyricText();
  }

  function paintTime() {
    if (!current) {
      currentEl.textContent = "0:00";
      durationEl.textContent = seekFailed ? "Seek ditolak" : "0:00";
      seek.value = "0";
      return;
    }
    const pos = pendingSeek ? pendingSeek.targetMs : projectSample(current, Date.now());
    currentEl.textContent = mediaTime(pos);
    durationEl.textContent = seekFailed ? "Seek ditolak" : mediaTime(current.durationMs);
    if (!dragging) seek.value = String(Math.round(mediaPercent(pos, current.durationMs)));
  }

  function paint() {
    const caption = mediaCaption(current);
    empty.hidden = current !== null;
    main.hidden = current === null;
    if (!current) {
      paintTime();
      return;
    }
    if (current.thumbnail) artwork.src = current.thumbnail;
    else artwork.removeAttribute("src");
    artwork.alt = caption.title === "Media" ? "" : caption.title;
    titleEl.textContent = caption.title;
    artistEl.textContent = caption.artist;
    albumEl.textContent = caption.album;
    toggleBtn.textContent = current.playing ? "Jeda" : "Putar";
    toggleBtn.setAttribute("aria-label", current.playing ? "Jeda" : "Putar");
    prevBtn.disabled = !current.canPrevious;
    nextBtn.disabled = !current.canNext;
    toggleBtn.disabled = !current.canToggle;
    seek.disabled = !current.canSeek || !current.hasTimeline || current.durationMs <= 0;
    shuffleBtn.disabled = !current.shuffleSupported;
    shuffleBtn.setAttribute("aria-pressed", String(current.shuffle));
    shuffleBtn.dataset.on = String(current.shuffle);
    repeatBtn.disabled = !current.repeatSupported;
    repeatBtn.textContent = REPEAT_LABEL[current.repeat];
    repeatBtn.setAttribute("aria-label", REPEAT_LABEL[current.repeat]);
    repeatBtn.dataset.on = String(current.repeat !== "none");
    paintTime();
    paintLyrics();
  }

  function loadLyrics() {
    if (!current) {
      lyrics = { status: "idle", lines: [], plain: "" };
      lyricsKey = "";
      paintLyrics();
      return;
    }
    const key = trackIdentity(current);
    if (key === lyricsKey) return;
    lyricsKey = key;
    lyricsAbort?.abort();
    lyricsAbort = new AbortController();
    const { signal } = lyricsAbort;
    const { title, artist, album } = current;
    if (!title.trim() || !artist.trim()) {
      lyrics = { status: "unavailable", lines: [], plain: "" };
      paintLyrics();
      return;
    }
    lyrics = { status: "loading", lines: [], plain: "" };
    paintLyrics();
    fetchLyrics(title, artist, album, current.durationMs, signal)
      .then((sheet) => {
        if (signal.aborted || closed) return;
        if (!sheet) lyrics = { status: "unavailable", lines: [], plain: "" };
        else if (sheet.lines.length > 0) lyrics = { status: "ready", lines: sheet.lines, plain: "" };
        else if (sheet.plain) lyrics = { status: "plain", lines: [], plain: sheet.plain };
        else lyrics = { status: "unavailable", lines: [], plain: "" };
        paintLyrics();
      })
      .catch(() => {
        if (signal.aborted || closed) return;
        lyrics = { status: "failed", lines: [], plain: "" };
        paintLyrics();
      });
  }

  function applyState(next) {
    const merged = mergeMediaState(current, next);
    current = merged;
    receivedAt = Date.now();
    paint();
    loadLyrics();
  }

  function clearPending() {
    pendingSeek = null;
    if (seekTimer !== null) {
      clearTimeout(seekTimer);
      seekTimer = null;
    }
  }

  function flagSeekFailed() {
    clearPending();
    seekFailed = true;
    paintTime();
    if (seekFailedTimer !== null) clearTimeout(seekFailedTimer);
    seekFailedTimer = setTimeout(() => {
      seekFailed = false;
      paintTime();
    }, 4000);
    bridge().then(({ invoke }) => invoke("media_snapshot").catch(() => {})).catch(() => {});
  }

  function commitSeek() {
    if (!current?.canSeek || current.durationMs <= 0) return;
    const targetMs = seekTarget(Number(seek.value) / 100, current.durationMs);
    const token = ++seekToken;
    clearPending();
    seekFailed = false;
    pendingSeek = { token, targetMs, trackKey: trackIdentity(current) };
    paintTime();
    seekTimer = setTimeout(() => {
      if (pendingSeek?.token !== token) return;
      flagSeekFailed();
    }, SEEK_HOLD_MS);
    bridge().then(({ invoke }) => invoke("media_seek", {
      positionMs: targetMs,
      token,
      expected: {
        title: current.title,
        artist: current.artist,
        album: current.album,
        source: current.source,
      },
    })).catch(() => flagSeekFailed());
  }

  seek.addEventListener("input", () => {
    dragging = true;
    if (current) currentEl.textContent = mediaTime(seekTarget(Number(seek.value) / 100, current.durationMs));
  });
  seek.addEventListener("change", () => {
    dragging = false;
    commitSeek();
  });
  prevBtn.addEventListener("click", () => {
    bridge().then(({ invoke }) => invoke("media_control", { action: "previous" }))
      .catch((error) => showError(String(error).replace(/^Error: /, "")));
  });
  toggleBtn.addEventListener("click", () => {
    bridge().then(({ invoke }) => invoke("media_control", { action: "toggle" }))
      .catch((error) => showError(String(error).replace(/^Error: /, "")));
  });
  nextBtn.addEventListener("click", () => {
    bridge().then(({ invoke }) => invoke("media_control", { action: "next" }))
      .catch((error) => showError(String(error).replace(/^Error: /, "")));
  });
  shuffleBtn.addEventListener("click", () => {
    if (!current) return;
    bridge().then(({ invoke }) => invoke("media_shuffle", { active: !current.shuffle }))
      .catch((error) => showError(String(error).replace(/^Error: /, "")));
  });
  repeatBtn.addEventListener("click", () => {
    bridge().then(({ invoke }) => invoke("media_repeat"))
      .catch((error) => showError(String(error).replace(/^Error: /, "")));
  });

  paint();
  loadLyrics();

  const tickId = setInterval(() => {
    if (closed) return;
    paintTime();
    if (lyrics.status === "ready") paintLyrics();
  }, 500);
  let pollId = null;

  bridge().then(({ invoke, listen }) => {
    if (closed) return;
    invoke("media_polling", { active: true }).catch(() => {});
    invoke("media_snapshot").catch(() => {});
    pollId = setInterval(() => {
      if (!closed) invoke("media_snapshot").catch(() => {});
    }, 2000);
    listen("media-state", (event) => {
      if (!closed) applyState(event.payload ?? null);
    }).then((unlisten) => { unlistenState = unlisten; }).catch(() => {});
    listen("media-seek", (event) => {
      if (closed || !pendingSeek) return;
      const outcome = event.payload ?? {};
      if (outcome.token !== undefined && outcome.token !== pendingSeek.token) return;
      if (outcome.rejected || outcome.applied === false) flagSeekFailed();
      else {
        clearPending();
        seekFailed = false;
        paintTime();
      }
    }).then((unlisten) => { unlistenSeek = unlisten; }).catch(() => {});
  }).catch(() => showError("Tauri tidak tersedia"));

  return () => {
    closed = true;
    clearInterval(tickId);
    if (pollId !== null) clearInterval(pollId);
    if (seekTimer !== null) clearTimeout(seekTimer);
    if (seekFailedTimer !== null) clearTimeout(seekFailedTimer);
    lyricsAbort?.abort();
    unlistenState?.();
    unlistenSeek?.();
    bridge().then(({ invoke }) => invoke("media_polling", { active: false }).catch(() => {})).catch(() => {});
    root.remove();
  };
}
