# TorchV2

Notch desktop (Dynamic Island style) rebuilt as vanilla HTML, CSS, and JavaScript with a Rust Tauri 2 backend. No React, no Vite, no Tailwind, no Bun, no framer-motion. This is a rewrite of onlypasha/torch v1, keeping its Rust backend and its black 640x200 notch look.

## What it does

- Collapsed notch (200x34) with a clock. Click to open the 640x200 panel, Escape or click-away closes it.
- Media: play/pause, previous/next, seek, shuffle, repeat, artwork, and lyrics from LRCLIB. Windows uses GSMTC, Linux uses MPRIS.
- Quick Settings: volume, brightness, do-not-disturb, lock, sleep, hibernate, shutdown.
- Widgets: calendar, Pomodoro (Fokus 25 menit, Istirahat singkat 5 menit, Istirahat panjang 15 menit), weather from Open-Meteo, system monitor (CPU, memory, disk).
- Tray/Shelf: save files, folders, links, and text, with open, reveal, copy, and paste.
- Sharing: send files to a LocalSend receiver on the local network.
- Notifications: inbox from Windows notifications or the GNOME Shell extension.
- Volume/brightness HUD, and a Settings window to toggle features and widgets.

## Build and run

Prerequisites: Rust stable (cargo 1.100 or newer was used here), a Tauri CLI, and on Linux the WebKitGTK and GTK development packages.

```sh
# Ubuntu 26.10
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev xwayland wireplumber
cargo install tauri-cli --locked
cargo tauri dev
```

```sh
# Build a .deb on Ubuntu
cargo tauri build --bundles deb
```

```sh
# Windows (PowerShell, WebView2 is included with Windows 11)
cargo tauri dev
cargo tauri build
```

After installing the .deb, sign out and back in so GNOME finds the bundled extension, then enable it:

```sh
gnome-extensions enable torch@notchapp
```

Click the notch to open it. Press Escape or click another window to close it. Right-click the notch for settings and Keluar.

## Tests

```sh
node --test tests/*.test.js
```

The JavaScript tests cover pure logic only: media time formatting, LRC parsing, weather conditions, and the Pomodoro reducer. Rust tests:

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
```

## Notes

- The frontend is plain files in `src/` (index.html, styles.css, app.js, tauri.js, media.js, widgets.js, panels.js). There is no build step for it.
- The Rust backend in `src-tauri/` is ported from Torch v1, including the Linux modules and the GNOME Shell extension in `src-tauri/gnome/torch@notchapp/` (GNOME Shell 51 only).
- App identifier is `com.onlypasha.torchv2`. The webview uses a restrictive CSP (self only, plus LRCLIB for lyrics).
- Verify on your own machine before publishing: this repo was checked in a Linux VM without the GTK/WebKit development libraries, so `cargo check` and a full Tauri build were not completed there. See the build status in the project report if one is attached.

## License

MIT. See LICENSE.
