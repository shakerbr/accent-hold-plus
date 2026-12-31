#!/usr/bin/env python3
"""Zero-sudo universal IBus engine for Accent Hold Plus.

Works across ALL apps that connect to ibus-daemon:
  - Native GTK3/GTK4 (Files, Extension Manager, Text Editor) — even with GTK_IM_MODULE=ibus
  - XWayland apps (Carrot Notes, Steam, legacy X11) via ibus-x11
  - Qt 5 / Qt 6, Firefox, Chrome, terminals, etc.

Renders the popup using the GNOME Shell extension's native PopupView over session D-Bus
(io.github.shakerbr.AccentHoldPlus), falling back cleanly to IBus.LookupTable if unavailable.
"""

import json
import os
import signal
import sys
import time

import gi

gi.require_version("IBus", "1.0")
from gi.repository import Gio, GLib, IBus  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from holdcore import (  # noqa: E402
    IDLE,
    NAV_KEYS,
    SHIFT_KEYS,
    HoldMachine,
    KeyEvent,
    apply_recent_picks,
    compile_table,
    parse_custom_table,
    plan_replacement,
)

VERSION = "1.0.0"
BUS_NAME = "io.github.shakerbr.AccentHoldPlus"
BUS_PATH = "/io/github/shakerbr/AccentHoldPlus"
UNIVERSAL_ENGINE = "accent-hold-plus:universal"
EXT_UUID = "accent-hold-plus@shakerbr"
EXT_SCHEMA = "org.gnome.shell.extensions.accent-hold-plus"
STATE_DIR = os.path.join(GLib.get_user_data_dir(), "accent-hold-plus")
DEBUG_FLAG = os.path.join(STATE_DIR, "debug")
DEBUG_LOG = os.path.join(STATE_DIR, "debug.log")
_DEBUG_ENABLED = False

BACKSPACE_KEYCODE = 14
RELEASE_MASK = int(IBus.ModifierType.RELEASE_MASK)
KEYPAD_DIGITS = {f"KP_{d}": d - 1 for d in range(1, 10)}
TABLE_KEYS = frozenset(("enabled-sets", "custom-accents", "custom-first", "override-table-only", "sort-by-recent", "recent-picks"))
CONFIG_KEYS = frozenset((
    "press-and-hold", "paused", "activation-mode", "hold-ms", "space-min-hold-ms",
    "space-max-hold-ms", "space-when-open", "pick-mode", "shift-case-toggle",
    "use-number-keys", "wrap-navigation", "page-size", "terminal-commit-delay-ms",
    "layout-mode", "layouts",
))

MODIFIER_KEYS = {
    "Shift_L", "Shift_R", "Control_L", "Control_R", "Alt_L", "Alt_R",
    "Meta_L", "Meta_R", "Super_L", "Super_R", "Hyper_L", "Hyper_R",
    "Caps_Lock", "Shift_Lock", "Num_Lock", "Scroll_Lock",
    "ISO_Level3_Shift", "ISO_Level5_Shift", "Mode_switch",
    "ISO_Next_Group", "ISO_Prev_Group", "Multi_key",
}
SHORTCUT_MASK = (
    IBus.ModifierType.CONTROL_MASK
    | IBus.ModifierType.MOD1_MASK
    | IBus.ModifierType.MOD4_MASK
    | IBus.ModifierType.SUPER_MASK
)


def log(msg: str) -> None:
    print(f"accent-hold-plus-ibus: {msg}", file=sys.stderr, flush=True)


def trace(event: str, **fields) -> None:
    """Opt-in diagnostic logger (zero disk syscalls on keystrokes when disabled)."""
    if not _DEBUG_ENABLED:
        return
    try:
        os.makedirs(STATE_DIR, exist_ok=True)
        line = json.dumps({"ts": int(GLib.get_monotonic_time() // 1000), "event": event, **fields}, ensure_ascii=False)
        with open(DEBUG_LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def _refresh_debug_flag() -> None:
    global _DEBUG_ENABLED
    _DEBUG_ENABLED = os.path.exists(DEBUG_FLAG)


def _ext_dir() -> str:
    return os.path.join(GLib.get_user_data_dir(), "gnome-shell", "extensions", EXT_UUID)


def load_settings():
    default = Gio.SettingsSchemaSource.get_default()
    for d in (
        os.path.join(_ext_dir(), "schemas"),
        os.path.join(HERE, "schemas"),
    ):
        if not os.path.exists(os.path.join(d, "gschemas.compiled")):
            continue
        try:
            src = Gio.SettingsSchemaSource.new_from_directory(d, default, False)
            schema = src.lookup(EXT_SCHEMA, False)
            if schema:
                return Gio.Settings.new_full(schema, None, None)
        except GLib.Error:
            continue
    return None


def load_character_sets(needed: set[str] | frozenset[str] | None = None) -> dict[str, dict[str, list[str]]]:
    """Load the character catalog. When `needed` is given, retain only those set ids."""
    if needed is not None and not needed:
        return {}
    marker = "export const CHARACTER_SETS = "
    for path in (
        os.path.join(_ext_dir(), "characterSets.js"),
        os.path.join(HERE, "..", "characterSets.js"),
    ):
        if not os.path.exists(path):
            continue
        try:
            with open(path, encoding="utf-8") as f:
                text = f.read()
            start = text.find(marker)
            if start < 0:
                continue
            start += len(marker)
            end = text.find(";\n", start)
            if end < 0:
                continue
            items = json.loads(text[start:end])
            if needed is None:
                return {item["id"]: item["table"] for item in items}
            return {item["id"]: item["table"] for item in items if item["id"] in needed}
        except (OSError, json.JSONDecodeError) as e:
            log(f"failed loading characterSets.js: {e}")
    return {}


# Legacy keysyms (Latin-2/3/4, Greek, Cyrillic, Arabic, keypad, symbols) that map
# to Unicode characters via IBus.keyval_to_unicode, built lazily once per process.
_LEGACY_KEYVALS_BY_CHAR: dict[str, tuple[int, ...]] | None = None


def _legacy_keyvals_by_char() -> dict[str, tuple[int, ...]]:
    global _LEGACY_KEYVALS_BY_CHAR
    if _LEGACY_KEYVALS_BY_CHAR is None:
        grouped: dict[str, list[int]] = {}
        to_unicode = IBus.keyval_to_unicode
        for kv in range(0x100, 0x10000):
            ch = to_unicode(kv)
            if isinstance(ch, str) and len(ch) == 1 and ord(ch[0]) >= 0x20:
                grouped.setdefault(ch, []).append(kv)
        _LEGACY_KEYVALS_BY_CHAR = {ch: tuple(vals) for ch, vals in grouped.items()}
    return _LEGACY_KEYVALS_BY_CHAR


def component_xml() -> str:
    from xml.sax.saxutils import escape
    script = os.path.abspath(__file__)
    # Single layout-agnostic engine: GNOME/Mutter applies the real XKB keymap (us, ara, de, fr, any layout)
    # while ibusRedirect.js routes any allowed xkb:* source here with zero hardcoded language lists.
    return (
        "<component>\n"
        f"  <name>{BUS_NAME}</name>\n"
        "  <description>Accent Hold Plus universal IBus engine</description>\n"
        f"  <exec>{escape(sys.executable)} {escape(script)} --ibus</exec>\n"
        f"  <version>{VERSION}</version>\n"
        "  <author>Accent Hold Plus</author>\n"
        "  <license>GPL-2.0</license>\n"
        "  <homepage>https://github.com/shakerbr/accent-hold-plus</homepage>\n"
        "  <textdomain>accent-hold-plus</textdomain>\n"
        "  <engines>\n"
        "    <engine>\n"
        f"      <name>{UNIVERSAL_ENGINE}</name>\n"
        "      <language>other</language>\n"
        "      <license>GPL-2.0</license>\n"
        "      <author>Accent Hold Plus</author>\n"
        "      <icon>preferences-desktop-keyboard-shortcuts-symbolic</icon>\n"
        "      <layout>default</layout>\n"
        "      <longname>Accent Hold Plus (Universal)</longname>\n"
        "      <description>Universal zero-lag accent and symbol engine for any keyboard layout</description>\n"
        "      <symbol>AH+</symbol>\n"
        "      <rank>0</rank>\n"
        "    </engine>\n"
        "  </engines>\n"
        "</component>\n"
    )


class AccentHoldPlusEngine(IBus.Engine):
    def __init__(self, bus, object_path, _engine_name):
        super().__init__(connection=bus.get_connection(), object_path=object_path)
        self._settings = load_settings()
        self._catalog: dict[str, dict[str, list[str]]] = {}
        self._catalog_sets: frozenset[str] = frozenset()
        self._table: dict[str, list[str]] = {}
        self._base_table: dict[str, list[str]] | None = None
        self._base_table_key: tuple | None = None
        self._trigger_keyvals: frozenset[int] = frozenset()
        self._trigger_keys: frozenset[str] = frozenset()
        self._opts: dict = {}
        self._char_cache: dict[int, str] = {}
        self._name_cache: dict[int, str] = {}
        self._hold_id = 0
        self._commit_id = 0
        self._verify_id = 0
        self._pending_delete: tuple[str, int, str, int] | None = None
        self._delete_surrounding_broken = False
        self._arm_snapshot: dict | None = None
        self._cursor = (0, 0, 0, 0)
        self._purpose = IBus.InputPurpose.FREE_FORM
        self._surrounding_supported = False
        self._using_native_popup = False
        self._focus_excluded = False
        self._layout_allowed = True
        self._enabled = True
        self._paused = False
        self._layout_mode = "enabled"
        self._hold_ms = 320
        self._terminal_commit_delay_ms = 70
        self._active_fast = True
        self._lookup_table = IBus.LookupTable.new(9, 0, True, True)

        _refresh_debug_flag()
        self._reload_config(rebuild_table=True)

        if self._settings:
            self._settings.connect("changed", self._on_setting_changed)

        self._machine = HoldMachine(lambda: self._table, lambda: self._opts)

        self._conn = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self._sub_ids = [
            self._conn.signal_subscribe(
                None, BUS_NAME, "Picked", BUS_PATH, None,
                Gio.DBusSignalFlags.NONE, self._on_picked, None,
            ),
            self._conn.signal_subscribe(
                None, BUS_NAME, "PageStepped", BUS_PATH, None,
                Gio.DBusSignalFlags.NONE, self._on_page_stepped, None,
            ),
            self._conn.signal_subscribe(
                None, BUS_NAME, "CaseToggled", BUS_PATH, None,
                Gio.DBusSignalFlags.NONE, self._on_case_toggled, None,
            ),
            self._conn.signal_subscribe(
                None, BUS_NAME, "ContextChanged", BUS_PATH, None,
                Gio.DBusSignalFlags.NONE, self._on_context_changed, None,
            ),
        ]

    def _on_setting_changed(self, _settings, key: str) -> None:
        if key in TABLE_KEYS:
            self._reload_config(rebuild_table=True)
        elif key in CONFIG_KEYS:
            self._reload_config(rebuild_table=False)

    def _reload_config(self, rebuild_table: bool = True) -> None:
        if not self._settings:
            self._catalog = {}
            self._catalog_sets = frozenset()
            self._table = {}
            self._base_table = None
            self._base_table_key = None
            self._trigger_keyvals = frozenset()
            self._trigger_keys = frozenset()
            self._opts = {}
            self._active_fast = False
            return
        if rebuild_table:
            enabled_sets = tuple(self._settings.get_strv("enabled-sets"))
            custom_raw = self._settings.get_string("custom-accents")
            custom_first = self._settings.get_boolean("custom-first")
            override_only = self._settings.get_boolean("override-table-only")
            base_key = (enabled_sets, custom_raw, custom_first, override_only)
            if base_key != self._base_table_key or self._base_table is None:
                needed = frozenset() if override_only else frozenset(enabled_sets)
                if needed != self._catalog_sets:
                    self._catalog = load_character_sets(needed)
                    self._catalog_sets = needed
                self._base_table = compile_table(
                    self._catalog,
                    enabled_sets,
                    parse_custom_table(custom_raw),
                    custom_first=custom_first,
                    override_only=override_only,
                )
                self._base_table_key = base_key
            recent = (
                parse_custom_table(self._settings.get_string("recent-picks"))
                if self._settings.get_boolean("sort-by-recent")
                else None
            )
            self._table = apply_recent_picks(self._base_table, recent)
            keys = frozenset(self._table)
            if keys != self._trigger_keys:
                self._trigger_keys = keys
                self._trigger_keyvals = self._build_trigger_keyvals(self._table)
        self._enabled = self._settings.get_boolean("press-and-hold")
        self._paused = self._settings.get_boolean("paused")
        self._layout_mode = self._settings.get_string("layout-mode")
        self._hold_ms = max(150, self._settings.get_int("hold-ms"))
        self._terminal_commit_delay_ms = max(20, min(250, self._settings.get_int("terminal-commit-delay-ms")))
        self._opts = {
            "enabled": self._enabled,
            "paused": self._paused,
            "activation_mode": self._settings.get_string("activation-mode"),
            "hold_ms": self._hold_ms,
            "space_min_hold_ms": self._settings.get_int("space-min-hold-ms"),
            "space_max_hold_ms": self._settings.get_int("space-max-hold-ms"),
            "space_when_open": self._settings.get_string("space-when-open"),
            "pick_mode": self._settings.get_string("pick-mode"),
            "shift_case_toggle": self._settings.get_boolean("shift-case-toggle"),
            "use_number_keys": self._settings.get_boolean("use-number-keys"),
            "wrap_navigation": self._settings.get_boolean("wrap-navigation"),
            "page_size": self._settings.get_int("page-size"),
            "terminal_commit_delay_ms": self._terminal_commit_delay_ms,
            "layout_mode": self._layout_mode,
            "layouts": self._settings.get_strv("layouts"),
        }
        self._update_active_fast()

    def _update_active_fast(self) -> None:
        self._active_fast = (
            self._enabled
            and not self._paused
            and self._layout_mode != "disabled"
            and self._purpose not in (IBus.InputPurpose.PASSWORD, IBus.InputPurpose.PIN)
            and not self._focus_excluded
            and self._layout_allowed
        )

    def _dbus_call(self, method: str, params=None, reply_type=None):
        try:
            res = self._conn.call_sync(
                "org.gnome.Shell", BUS_PATH, BUS_NAME, method,
                params, reply_type, Gio.DBusCallFlags.NO_AUTO_START, 120, None,
            )
            return res
        except GLib.Error:
            return None

    def _on_context_state_reply(self, conn, res, _data) -> None:
        try:
            val = conn.call_finish(res)
            excluded, allowed = val.unpack()
            self._focus_excluded = bool(excluded)
            self._layout_allowed = bool(allowed)
        except GLib.Error:
            self._focus_excluded = False
            self._layout_allowed = True
        self._update_active_fast()

    def do_focus_in(self):
        _refresh_debug_flag()
        self._delete_surrounding_broken = False
        self._pending_delete = None
        self._remove_source("_verify_id")
        # Async D-Bus query -> 0 ms main-thread block on Alt-Tab / focus changes.
        self._conn.call(
            "org.gnome.Shell", BUS_PATH, BUS_NAME, "GetContextState",
            None, GLib.VariantType("(bb)"), Gio.DBusCallFlags.NO_AUTO_START,
            120, None, self._on_context_state_reply, None,
        )
        # Prompt IBus clients (GTK4, Chrome, Firefox) to begin pushing SetSurroundingText immediately.
        if self._surrounding_supported:
            try:
                self.get_surrounding_text()
            except Exception:
                pass
        if _DEBUG_ENABLED:
            trace("focus_in", caps_surrounding=self._surrounding_supported, excluded=self._focus_excluded, allowed=self._layout_allowed)

    def _on_context_changed(self, _conn, _sender, _path, _iface, _sig, params, _data):
        (allowed,) = params.unpack()
        self._layout_allowed = bool(allowed)
        self._update_active_fast()
        self._cancel()

    def _on_picked(self, _conn, _sender, _path, _iface, _sig, params, _data):
        idx = params.unpack()[0]
        self._run(self._machine.candidate_clicked(idx))

    def _on_page_stepped(self, _conn, _sender, _path, _iface, _sig, params, _data):
        delta = params.unpack()[0]
        self._run(self._machine.step_page(delta))

    def _on_case_toggled(self, _conn, _sender, _path, _iface, _sig, _params, _data):
        self._run(self._machine.toggle_case())

    def do_set_cursor_location(self, x, y, w, h):
        if x or y or w or h:
            self._cursor = (x, y, w, h)

    def do_set_content_type(self, purpose, _hints):
        self._purpose = purpose
        self._update_active_fast()

    def do_set_capabilities(self, caps):
        was_supported = self._surrounding_supported
        self._surrounding_supported = bool(caps & IBus.Capabilite.SURROUNDING_TEXT)
        if self._surrounding_supported and not was_supported:
            try:
                self.get_surrounding_text()
            except Exception:
                pass
        if _DEBUG_ENABLED:
            trace("caps", caps=int(caps), surrounding=self._surrounding_supported)

    def do_set_surrounding_text(self, text, cursor_pos, anchor_pos):
        IBus.Engine.do_set_surrounding_text(self, text, cursor_pos, anchor_pos)
        if self._pending_delete is not None:
            commit_text, _count, orig_text, orig_cursor = self._pending_delete
            new_text = text.get_text() if text is not None else ""
            new_cursor = int(cursor_pos)
            if new_text != orig_text or new_cursor < orig_cursor:
                self._pending_delete = None
                self._remove_source("_verify_id")
                if _DEBUG_ENABLED:
                    trace("delete_confirmed", new_text=new_text, new_cursor=new_cursor)
                self.commit_text(IBus.Text.new_from_string(commit_text))

    def do_focus_out(self):
        self._cursor = (0, 0, 0, 0)
        self._arm_snapshot = None
        self._delete_surrounding_broken = False
        self._pending_delete = None
        self._remove_source("_verify_id")
        if _DEBUG_ENABLED:
            trace("focus_out", state=self._machine.state)
        self._cancel()

    def do_reset(self):
        # Keep ARMED hold alive when inline autocomplete calls reset_im_context() mid-press.
        if _DEBUG_ENABLED:
            trace("reset", state=self._machine.state, kept=self._machine.state == "armed")
        if self._machine.state == "armed":
            return
        self._cancel()

    def do_disable(self):
        self._arm_snapshot = None
        self._delete_surrounding_broken = False
        self._pending_delete = None
        self._remove_source("_verify_id")
        self._cancel()

    def do_candidate_clicked(self, index, _button, _state):
        if self._using_native_popup:
            self._run(self._machine.candidate_clicked(index))

    def _snapshot_surrounding(self) -> dict:
        if not self._surrounding_supported:
            return {"supported": False, "text": None, "cursor": -1, "anchor": -1}
        try:
            text, cursor, anchor = self.get_surrounding_text()
            return {
                "supported": True,
                "text": text.get_text(),
                "cursor": int(cursor),
                "anchor": int(anchor),
            }
        except Exception:
            return {"supported": False, "text": None, "cursor": -1, "anchor": -1}

    def _keyval_char(self, keyval: int) -> str:
        ch = self._char_cache.get(keyval)
        if ch is not None:
            return ch
        if 0x20 <= keyval <= 0x7e or 0xa0 <= keyval <= 0xff:
            ch = chr(keyval)
        elif 0x01000000 <= keyval <= 0x0110ffff:
            cp = keyval - 0x01000000
            ch = chr(cp) if cp > 0 and not (0xd800 <= cp <= 0xdfff) else ""
        else:
            cp = IBus.keyval_to_unicode(keyval)
            ch = cp if isinstance(cp, str) else (chr(cp) if cp > 0 else "")
        if ch and ord(ch[0]) < 0x20:
            ch = ""
        if len(self._char_cache) < 512:
            self._char_cache[keyval] = ch
        return ch

    def _keyval_name(self, keyval: int) -> str:
        name = self._name_cache.get(keyval)
        if name is not None:
            return name
        name = IBus.keyval_name(keyval) or ""
        if len(self._name_cache) < 512:
            self._name_cache[keyval] = name
        return name

    def _build_trigger_keyvals(self, table: dict[str, list[str]]) -> frozenset[int]:
        """Precompute every keyval that maps to a currently-mapped table key."""
        if not table:
            return frozenset()
        legacy = _legacy_keyvals_by_char()
        trigger: set[int] = set()
        for key in table:
            if len(key) != 1:
                continue
            cp = ord(key)
            candidates = [cp, 0x01000000 + cp]
            extra = legacy.get(key)
            if extra:
                candidates.extend(extra)
            if key.isascii():
                named = IBus.keyval_from_name(key)
                if named and named != 0xFFFFFF:
                    candidates.append(named)
            for kv in candidates:
                if self._keyval_char(kv) == key:
                    trigger.add(kv)
        return frozenset(trigger)

    def do_process_key_event(self, keyval, keycode, state):
        if self._pending_delete is not None and not (state & RELEASE_MASK):
            self._remove_source("_verify_id")
            self._on_delete_verify_timeout()
        if not self._active_fast:
            return False

        machine = self._machine
        release = bool(state & RELEASE_MASK)

        # Ultra-fast idle pass-through: one frozenset membership check exits for
        # every non-trigger key with zero dict/char/name lookups.
        if machine.state == IDLE and not machine._swallowed:
            if keyval not in self._trigger_keyvals:
                return False
            if release:
                return False
            clean_state = state & ~RELEASE_MASK
            shortcut = bool(clean_state & SHORTCUT_MASK)
            if shortcut:
                return False
            ch = self._keyval_char(keyval)
            if ch not in self._table:
                return False
        else:
            clean_state = state & ~RELEASE_MASK
            shortcut = bool(clean_state & SHORTCUT_MASK)
            ch = self._keyval_char(keyval)

        name = self._keyval_name(keyval)
        ev = KeyEvent(
            keyval=keyval,
            keycode=keycode,
            state=clean_state,
            char=ch,
            release=release,
            shortcut=shortcut,
            modifier=name in MODIFIER_KEYS,
            shift_key=name in SHIFT_KEYS,
            name=name if name in NAV_KEYS else "",
            keypad_digit=KEYPAD_DIGITS.get(name, -1),
        )
        now_ms = time.monotonic_ns() // 1_000_000
        consumed, actions = machine.key(ev, now_ms)
        if actions:
            self._run(actions)
        return consumed

    def _run(self, actions: list[tuple]) -> None:
        for action in actions:
            kind = action[0]
            if kind == "track":
                self._remove_source("_hold_id")
                self._arm_snapshot = self._snapshot_surrounding()
                if _DEBUG_ENABLED:
                    trace("track", char=action[1].char, before=self._arm_snapshot)
            elif kind == "arm":
                self._remove_source("_hold_id")
                self._arm_snapshot = self._snapshot_surrounding()
                if _DEBUG_ENABLED:
                    trace("arm", char=action[1].char, before=self._arm_snapshot)
                self._hold_id = GLib.timeout_add(self._hold_ms, self._on_hold_timer)
            elif kind == "disarm":
                self._remove_source("_hold_id")
            elif kind == "release":
                k = action[1]
                self.forward_key_event(k.keyval, k.keycode, k.state | RELEASE_MASK)
            elif kind == "show":
                self._show(action[1])
            elif kind == "move":
                self._move(action[1])
            elif kind == "hide":
                self._hide()
            elif kind == "replace":
                self._replace(action[1], action[2])

    def _on_hold_timer(self) -> bool:
        self._hold_id = 0
        self._run(self._machine.hold_elapsed())
        return False

    def _show(self, payload: dict) -> None:
        cx, cy, cw, ch = self._cursor
        res = self._dbus_call(
            "ShowPopup",
            GLib.Variant("(siiii)", (json.dumps(payload), cx, cy, cw, ch)),
        )
        if res is not None:
            self._using_native_popup = False
            self.hide_lookup_table()
            return
        # Fallback if the GNOME Shell extension is disabled or busy
        self._using_native_popup = True
        self._lookup_table.clear()
        for c in payload["candidates"]:
            self._lookup_table.append_candidate(IBus.Text.new_from_string(c))
        if payload["index"] >= 0:
            self._lookup_table.set_cursor_pos(payload["index"])
        self.update_lookup_table(self._lookup_table, True)

    def _move(self, index: int) -> None:
        if self._using_native_popup:
            self._lookup_table.set_cursor_pos(max(0, index))
            self.update_lookup_table(self._lookup_table, True)
            return
        self._dbus_call("MoveSelection", GLib.Variant("(i)", (index,)))

    def _hide(self) -> None:
        if self._using_native_popup:
            self.hide_lookup_table()
            self._using_native_popup = False
        else:
            self._dbus_call("HidePopup")

    def _record_recent(self, base: str, variant: str) -> None:
        if not self._settings or not base or not variant or not self._settings.get_boolean("sort-by-recent"):
            return
        alt = base.upper() if len(base) == 1 and base == base.lower() else (base.lower() if len(base) == 1 else "")
        key = base if variant in self._table.get(base, ()) else (alt if alt and variant in self._table.get(alt, ()) else base)
        rec = parse_custom_table(self._settings.get_string("recent-picks"))
        prev = rec.get(key, [])
        if prev and prev[0] == variant:
            return
        rec[key] = [variant, *[v for v in prev if v != variant]][:8]
        self._settings.set_string("recent-picks", json.dumps(rec, ensure_ascii=False))

    def _replace(self, base: str, text: str) -> None:
        self._record_recent(base, text)
        self._pending_delete = None
        self._remove_source("_verify_id")
        self._remove_source("_commit_id")
        before = self._arm_snapshot
        self._arm_snapshot = None
        now = self._snapshot_surrounding()
        strategy, count = plan_replacement(before, now, base)
        if _DEBUG_ENABLED:
            trace(
                "replace",
                base=base,
                text=text,
                before=before,
                now=now,
                strategy=strategy,
                count=count,
                del_broken=self._delete_surrounding_broken,
            )
        if strategy == "delete_surrounding" and count > 0:
            if self._delete_surrounding_broken:
                self._replace_via_backspace(count, text)
                return
            self.delete_surrounding_text(-count, count)
            try:
                self.get_surrounding_text()
            except Exception:
                pass
            self._pending_delete = (text, count, now["text"], now["cursor"])
            self._verify_id = GLib.timeout_add(35, self._on_delete_verify_timeout)
            return
        if strategy == "sentinel_delete":
            # Replace any visible or invisible autocomplete selection with NBSP, then remove
            # [base + NBSP] via delete_surrounding_text (works in GTK4 where synthetic
            # forward_key_event(BackSpace) is ignored, as well as Chrome/Firefox/Qt).
            self.commit_text(IBus.Text.new_from_string("\u00A0"))
            self.delete_surrounding_text(-count, count)
            self.commit_text(IBus.Text.new_from_string(text))
            return
        self._replace_via_backspace(count, text)

    def _on_delete_verify_timeout(self) -> bool:
        self._verify_id = 0
        pending = self._pending_delete
        if pending is None:
            return False
        self._pending_delete = None
        commit_text, count, _orig_text, _orig_cursor = pending
        # Note: libibus locally clears its engine-side surrounding cache inside
        # delete_surrounding_text(), so we rely strictly on a real client-pushed
        # do_set_surrounding_text() signal. If none arrived within 35 ms on a client
        # that actively pushes SetSurroundingText, it silently ignored the delete.
        self._delete_surrounding_broken = True
        if _DEBUG_ENABLED:
            trace("delete_fallback_backspace", count=count, text=commit_text)
        self._replace_via_backspace(count, commit_text)
        return False

    def _replace_via_backspace(self, count: int, text: str) -> None:
        n = max(1, count)
        # Prefer compositor-level BackSpace via GNOME Shell's Clutter.VirtualInputDevice:
        # unlike IBus forward_key_event (ignored by WebKit2GTK and GTK4), a real compositor
        # BackSpace works universally across all Wayland and XWayland apps without touching clipboard.
        res = self._dbus_call("SendBackspace", GLib.Variant("(i)", (n,)))
        if res is None:
            for _ in range(n):
                self.forward_key_event(IBus.KEY_BackSpace, BACKSPACE_KEYCODE, 0)
                self.forward_key_event(IBus.KEY_BackSpace, BACKSPACE_KEYCODE, RELEASE_MASK)
        self._remove_source("_commit_id")
        self._commit_id = GLib.timeout_add(self._terminal_commit_delay_ms, self._commit_delayed, text)

    def _commit_delayed(self, text: str) -> bool:
        self._commit_id = 0
        self.commit_text(IBus.Text.new_from_string(text))
        return False

    def _cancel(self) -> None:
        self._run(self._machine.cancel())
        self._remove_source("_commit_id")

    def _remove_source(self, attr: str) -> None:
        sid = getattr(self, attr, 0)
        if sid:
            GLib.source_remove(sid)
            setattr(self, attr, 0)


def _sync_x11_bus_file() -> None:
    """Atomically mirror GNOME Wayland's IBus bus file to X11/XWayland clients."""
    wl = os.environ.get("WAYLAND_DISPLAY", "").strip()
    if not wl:
        return
    disp = os.environ.get("DISPLAY", "").strip().removeprefix("unix:")
    x_num = disp[1:].split(".", 1)[0] if disp.startswith(":") else ("0" if os.path.exists("/tmp/.X11-unix/X0") else "")
    if not x_num.isdigit():
        return
    try:
        mid = IBus.get_local_machine_id() or ""
    except Exception:
        return
    bus_dir = os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "ibus", "bus")
    wl_path, x11_path = os.path.join(bus_dir, f"{mid}-unix-{wl}"), os.path.join(bus_dir, f"{mid}-unix-{x_num}")
    marker = "# accent-hold-plus-x11-bridge\n"
    if not mid or not os.path.exists(wl_path):
        return
    try:
        bridged = marker + open(wl_path, encoding="utf-8").read()
        if not os.path.islink(x11_path) and os.path.exists(x11_path):
            existing = open(x11_path, encoding="utf-8").read()
            if not existing.startswith(marker) or existing == bridged:
                return
        tmp = f"{x11_path}.tmp.{os.getpid()}"
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as fh:
            fh.write(bridged)
        os.replace(tmp, x11_path)
    except OSError:
        pass


def main() -> None:
    if "--component" in sys.argv:
        sys.stdout.write(component_xml())
        return
    if "--ibus" not in sys.argv:
        print("Usage: engine.py --ibus | --component", file=sys.stderr)
        sys.exit(2)

    IBus.init()
    bus = IBus.Bus()
    if not bus.is_connected():
        log("cannot connect to IBus")
        sys.exit(1)
    _sync_x11_bus_file()

    loop = GLib.MainLoop()
    signal.signal(signal.SIGTERM, lambda *_: loop.quit())
    signal.signal(signal.SIGINT, lambda *_: loop.quit())
    bus.connect("disconnected", lambda *_: loop.quit())

    factory = IBus.Factory.new(bus.get_connection())
    counter = [0]

    def create_engine(_factory, engine_name):
        counter[0] += 1
        path = f"/io/github/shakerbr/AccentHoldPlus/Engine/{counter[0]}"
        return AccentHoldPlusEngine(bus, path, engine_name)

    factory.connect("create-engine", create_engine)

    comp = IBus.Component.new(
        BUS_NAME, "Accent Hold Plus universal IBus engine", VERSION, "GPL-2.0",
        "Accent Hold Plus", "https://github.com/shakerbr/accent-hold-plus", "", "accent-hold-plus",
    )
    desc = IBus.EngineDesc.new(
        UNIVERSAL_ENGINE,
        "Accent Hold Plus (Universal)",
        "Universal zero-lag accent and symbol engine for any keyboard layout",
        "other", "GPL-2.0", "Accent Hold Plus",
        "preferences-desktop-keyboard-shortcuts-symbolic", "default",
    )
    try:
        desc.set_property("symbol", "AH+")
        desc.set_property("rank", 0)
    except Exception:
        pass
    comp.add_engine(desc)

    bus.register_component(comp)
    bus.request_name(BUS_NAME, 0)
    loop.run()


if __name__ == "__main__":
    main()
