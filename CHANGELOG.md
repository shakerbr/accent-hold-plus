# Changelog

## 1.0.0 — 2026-12-21
First stable release of **Accent Hold Plus**.

### Added & Refined
- **Zero-modification system keyboard layouts (`dbusBridge.js`):** transparently routes any allowed GNOME `xkb:*` layout to a single layout-agnostic IBus engine (`accent-hold-plus:universal`, `<layout>default</layout>`) while leaving `org.gnome.desktop.input-sources sources` 100% native (`English (US)` / `en`, `Arabic` / `ar`, or any layout added later — zero hardcoded languages, zero reinstall needed, non-XKB IMEs untouched).
- **Universal XWayland & XIM support (`ibus/engine.py`, `ibus/install-ibus.sh`, `dbusBridge.js`):** atomically mirrors GNOME Wayland's IBus bus file to `<machine-id>-unix-<DISPLAY>` so XWayland apps that unset `WAYLAND_DISPLAY` (Tauri/WebKitGTK, Wine, Steam, etc.) connect automatically and reconnect on daemon restarts; recovers `ibus-x11` for XIM apps; adds compositor-level `SendBackspace` via `Clutter.VirtualInputDevice` with self-verifying `delete_surrounding_text` fallback for clients that silently ignore `delete_surrounding_text`.
- **Dual-thumb Rollover Guard & Recently Used First (`prefs.js`, `holdMachine.js`, `ibus/holdcore.py`, `characterSets.js`):** single dual-thumb range slider (`180–480 ms` default) with manual numeric inputs for the activation window, plus an optional **Recently used first** toggle with an inline clear-history button and confirmation dialog.
- **Serialized `setEngine()` & safe `PanelService` lifecycle:** prevents concurrent unlock/restart engine cancellations and cleanly handles `ibus-daemon` restarts.
- **60 curated character sets & 2,284 official Unicode names (`scripts/extend-catalog.py`):** expanded the 50 PowerToys/QuickAccent sets with 10 curated sets cross-referenced against Unicode CLDR and Linux XKB — native `Arabic`, `Kurdish (Sorani / Arabic)`, `Persian (Arabic Script)`, `Arabic (Tashkeel and Marks)`, `Arabic (From Latin Keys)`, `Arabic Numerals`, `Cyrillic (Russian / Ukrainian)`, `Cyrillic (From Latin Keys)`, `Greek (Modern and Polytonic)`, and `UI, Shapes and Box Drawing` — plus dotted-circle display (`◌`) for standalone combining marks.
- **Exact typing-caret anchoring (`dbusBridge.js`, `accentPicker.js`):** tracks both `set-cursor-location` and Wayland `set-cursor-location-relative` on `IBusManager._panelService` with `Mtk.Rectangle` + `protocol_to_stage_rect()` + resource scaling for GTK4, GTK3, XWayland, Qt, browsers, and `Super+E`.
- **Unified protocol-state replacement planner (`plan_replacement` / `planReplacement`):** cleanly handles live selection-free buffers (`delete_surrounding_text`), active inline autocomplete selections (e.g. Chrome/Firefox omnibox), frozen `SetSurroundingText` caches after `reset_im_context()` (e.g. GTK4 Files), and non-`SURROUNDING_TEXT` terminals — with zero underlines and zero impact on normal typing.
- **Native layout labels in Preferences:** uses `GnomeDesktop 4.0` (`XkbInfo.get_layout_info()`) alongside GTK 4.

## 0.3.0 — 2026-12-21
### Added
- **Zero-sudo Universal IBus Engine & Session D-Bus Popup Bridge** (`ibus/engine.py`, `ibus/holdcore.py`, `dbusBridge.js`, `ibus/install-ibus.sh`, `ibus/uninstall-ibus.sh`):
  - Brings full in-place activation to every IBus-connected app (native GTK3/GTK4 even with `GTK_IM_MODULE=ibus`, XWayland via `ibus-x11`, Qt 5/6, browsers, terminals) with zero `sudo`, zero `input` group, zero `uinput`, and zero normal-typing lag.
  - Renders the extension's native `PopupView` over `io.github.shakerbr.AccentHoldPlus` with automatic `IBus.LookupTable` fallback and pure-Python unit tests (`ibus/test_holdcore.py`).

## 0.2.0 — 2026-12-21
### Added & Changed
- **Minimal 4-page Libadwaita Preferences** (*General*, *Characters*, *Appearance*, *Rules* — no About page): dynamic per-mode Activation rows, separate Selection section (`use-number-keys`, `shift-case-toggle`, `wrap-navigation`), drag-and-drop set priority ordering, collapsible category expanders with live counts, visual `Key → Variants` custom builder synced two-way with raw JSON/Import/Export, 3-way layout mode (`Enabled` / `Disabled` / `Custom`), searchable app exclusions, per-row/section resets, and `Adw.AlertDialog` Reset All confirmation.
- **Popup Appearance & Geometry:** flat `St.BoxLayout` `PopupView` populated before adding to `uiGroup`, 4 genuinely distinct themes (`Auto` w/ BMS+ blur, `Glass`, solid `Dark`, solid `Light`), 9 work-area-aware `popup-position` anchors, uncapped `page-size` (`0 = All` or `5–60`) with multi-row wrapping, separate `show-numbers` + `numbers-below`, `show-case-toggle`, and `page-indicator-style` (`buttons` | `dots` | `counter` | `arrows`).

## 0.1.0 — 2026-12-21
### Added
- Initial local fork of `d101c/accent-hold` v2.10 (`accent-hold-plus@shakerbr`, GPL-2.0) for GNOME Shell 45–51 on Wayland.
- Generated 50 modular character sets (`characterSets.js`) and 1,797 Unicode names (`unicodeNames.js`) from `victormasson/QuickAccent` (MIT) and Microsoft PowerToys (MIT) via `scripts/generate-catalog.py`.
- Extended `HoldMachine` with PowerToys-style `Key + Space` / `Key + Arrows` activation modes, rollover guard (`space-min-hold-ms`), `space-when-open` behavior, keycode-based `_swallowed` tracking, Shift-tap case toggle, `Super+E` modal shortcut picker, and pure-GJS unit tests (`tests/run.js`).
