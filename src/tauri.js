// Jembatan Tauri untuk torchv2. Modul lain mengimpor dari sini saja.
export function invoke(cmd, args) {
  if (!window.__TAURI__ || !window.__TAURI__.core) {
    return Promise.reject(new Error("Tauri tidak tersedia"));
  }
  return window.__TAURI__.core.invoke(cmd, args);
}

// Mengembalikan unlisten, atau no-op bila Tauri tidak ada.
export function listen(event, fn) {
  if (!window.__TAURI__ || !window.__TAURI__.event) {
    return Promise.resolve(() => {});
  }
  return window.__TAURI__.event.listen(event, (e) => fn(e));
}
