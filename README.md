<div align="center">

<img src="assets/logo.svg" alt="Accent Hold Plus Logo" width="120" height="120" />

# Accent Hold Plus

**Zero-lag Wayland accent & symbol picker for GNOME Shell 45–51** — with optional native Rust IBus engine for universal app support (`~9.7 MiB` RSS).  
Combines [Accent Hold](https://github.com/d101c/accent-hold)'s zero-lag press-and-hold engine with a **60-set** character catalog (native Arabic, Kurdish/Sorani, Persian, Tashkeel, Cyrillic, Greek Polytonic, UI/box-drawing symbols, plus [PowerToys](https://github.com/microsoft/PowerToys) / [QuickAccent](https://github.com/victormasson/QuickAccent) sets), full pagination, Unicode descriptions, per-app exclusions, and native Light / Dark / [Blur my Shell Plus](https://github.com/shakerbr/blur-my-shell-plus) styling.

[![CI](https://img.shields.io/github/actions/workflow/status/shakerbr/accent-hold-plus/ci.yml?branch=main&style=for-the-badge&logo=githubactions&logoColor=white&label=CI)](https://github.com/shakerbr/accent-hold-plus/actions/workflows/ci.yml)
[![GNOME Shell](https://img.shields.io/badge/GNOME%20Shell-45%20%E2%80%93%2051-4A86CF?style=for-the-badge&logo=gnome&logoColor=white)](https://extensions.gnome.org/)
[![Wayland](https://img.shields.io/badge/Session-Wayland%20Ready-26A269?style=for-the-badge)](https://wayland.freedesktop.org/)
[![License: GPL-2.0](https://img.shields.io/badge/License-GPL--2.0-E66100?style=for-the-badge)](LICENSE)

<br />

<img src="assets/demo.gif" alt="Accent Hold Plus Demo" width="480" />

<sub><a href="assets/demo.mp4">Watch MP4 demo (13s)</a></sub>

</div>

---

## Why This Exists

| Aspect | QuickAccent (`evdev` daemon) | Accent Hold `2.10` | **Accent Hold Plus `1.0.0`** |
| :--- | :---: | :---: | :---: |
| Normal typing lag | Delays letters until key-release | **Zero lag** | **Zero lag** |
| Moving parts | Daemon + `uinput` + `input` group + udev + XKB + ext | 1 GNOME extension | **1 GNOME extension** |
| Max extra characters | 80 XKB keymap slots | 9 variants per key | **Unlimited (paginated)** |
| Languages & symbols | 50 modular sets | 14 overwrite presets | **60 toggleable + reorderable sets** |
| `Hold + Space` | Yes | Dismiss only | **Configurable + rollover guard** |
| Unicode name footer | Yes | No | **Yes (2,284 bundled names)** |
| Theme / BMS+ blur | Custom overlay | Hardcoded dark blue | **Auto / Dark / Light / Glass + BMS+** |
| Per-app exclusions | No | Layouts only | **Layouts + searchable app exclusions** |

---

## Features

- **60 Toggleable, Reorderable Sets (`characterSets.js`)**: 43 language sets (including native **Arabic**, **Kurdish (Sorani / Arabic)**, **Persian**, **Arabic Tashkeel**, **Russian/Ukrainian Cyrillic**, **Greek Polytonic**, `German` with `ẞ`, `French`, `Spanish`, `Turkish`, `Kurdish`, `Greek`, `IPA`), 8 symbol sets (`Special`, `Currency`, `CurrencyExtended`, `Typography`, `Arrows`, `Math`, `ArabicNumerals`, `SymbolsExtended`), and 9 script sets (including `ArabicScript` and `Cyrillic` from Latin keys, `Hebrew`, `Yiddish`, `Cherokee`, `Osage`, `CanadianAboriginalSyllabics*`). Search by name or sample character (e.g. `ä`, `ڕ`, `€`, `→`).
- **Priority Order & Zero Truncation**: Earlier sets claim earlier slots (e.g. put `German` first so `ä ö ü ß` take slot `1`). Keys with more than `page-size` variants (`0 = All`, or `5–60`) wrap cleanly across rows and paginate with your chosen `page-indicator-style` (`buttons`, `dots`, `counter`, or `arrows`).
- **Activation, Rollover Window & Recently Used First**: Choose `hold` (Accent Hold), `space` (PowerToys `Key + Space`), `arrows`, `space-or-arrows`, or `hold-or-space`, with a dual-thumb rollover guard window (`180–480 ms` default, plus manual ms entry), a separate `space-when-open` action (`dismiss`, `cycle`, or `confirm`), and an optional **Recently used first** MRU toggle with separate history clearing.
- **Native GNOME & Blur my Shell Plus Polish**: Adapts automatically to Light/Dark mode, GNOME semantic accent colors, live corner radius (`0–28 px`) synced cleanly to `bms-popup-blur-target`, 9 `popup-position` anchors (cursor-relative or screen edges/center), optional shortcut numbers (`Below`/`Beside`), Unicode name footer, and clickable `a↔A` case toggle (also works by tapping `Shift`).
- **Wayland + XWayland Shortcut Picker (`Super+E`)**: Shares the exact same `PopupView`, anchors to the text cursor when available, wraps arrows/Tab, and falls back to safe `CLIPBOARD` + `PRIMARY` restore for XWayland/Qt 5.
- **4-Page Libadwaita Preferences**: *General* (with dynamic per-mode rows and animated key demos), *Characters* (drag-and-drop ordering, collapsible sets, visual builder + 2-way JSON), *Appearance* (with live Cairo preview), and *Rules* (3-way layout mode and searchable app exclusions), with per-row/section resets and Reset All confirmation.

---

## Development & Installation

> **Requirements:** GNOME Shell 45–51 (tested on GNOME Shell 51 / Wayland), `glib-compile-schemas` (`libglib2.0-bin`), `gjs`, `node`, and a Rust toolchain (`cargo`) for the native IBus engine (runtime only links `libibus-1.0.so.5` + GLib/GIO `.so.0` — no `-dev` packages required). The zero-build Python engine (`python3-gi` + `gir1.2-ibus-1.0`) remains available as an automatic fallback when `cargo` is unavailable.

```bash
# Validate syntax + schema + run GJS, Python, and Rust unit/differential tests
make check test

# Build & install locally (automatically disables upstream accent-hold if present)
./install.sh
```

On Wayland, **log out and back in** after a first-time install, then run:

```bash
gnome-extensions enable accent-hold-plus@shakerbr
```

### Regenerating the Character Catalog

```bash
# Base 50 sets from upstream QuickAccent / PowerToys mappings
python3 scripts/generate-catalog.py path/to/mappings.rs path/to/script_mappings.rs .

# Add/refresh the 10 curated sets (Arabic, Kurdish Sorani, Persian, Tashkeel, Cyrillic, Greek Polytonic, Symbols)
python3 scripts/extend-catalog.py
```

### Upstream Tracking & Uninstall

- Upstreams are pinned in [upstream.json](upstream.json) (`d101c/accent-hold` v2.10, `victormasson/QuickAccent` v1.5.0, Microsoft PowerToys).
- `dbusBridge.js` exports `io.github.shakerbr.AccentHoldPlus` (for native `PopupView` rendering + compositor-level `SendBackspace`) and transparently routes **any** allowed GNOME `xkb:*` layout (`us`, `ara`, `de`, `fr`, anything you add later) to the single layout-agnostic `accent-hold-plus:universal` engine (`<layout>default</layout>`), leaving `org.gnome.desktop.input-sources sources` 100% native. Non-XKB IMEs pass through untouched.
- Install universal IBus support (zero `sudo`, zero `input` group, leaves system layouts untouched): `./ibus/install-ibus.sh` (undo anytime with `./ibus/uninstall-ibus.sh`). The installer builds and installs the lean stripped **Rust engine** (`ibus/rust-engine/`, ~9.7 MiB RSS vs ~43 MiB Python, offline-first with automatic fallback to online cargo build) and generates the component XML pointing at `accent-hold-plus-ibus`; if `cargo` is unavailable or fails it cleanly falls back to `ibus/engine.py`.
- Uninstall extension cleanly with `gnome-extensions uninstall accent-hold-plus@shakerbr`.

---

## License & Credits

Licensed under **GPL-2.0** (see [LICENSE](LICENSE)) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
Built on top of **Accent Hold** (`d101c/accent-hold`, GPL-2.0), with character mappings from **QuickAccent** (`victormasson/QuickAccent`, MIT), **Microsoft PowerToys** (MIT), **Unicode CLDR** (Unicode-3.0), and **Linux XKB** (`xkeyboard-config`).
