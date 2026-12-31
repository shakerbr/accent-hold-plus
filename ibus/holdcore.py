"""Pure-Python state machine matching holdMachine.js for the Accent Hold Plus IBus engine."""

import json
from dataclasses import dataclass
from typing import Callable

MAX_DIGIT_LABELS = 9
IDLE = "idle"
ARMED = "armed"
OPEN = "open"

NAV_PREV = {"Left", "Up", "KP_Left", "KP_Up", "ISO_Left_Tab"}
NAV_NEXT = {"Right", "Down", "KP_Right", "KP_Down", "Tab"}
TRIGGER_PREV = {"Left", "KP_Left"}
TRIGGER_NEXT = {"Right", "KP_Right"}
NAV_PAGE_PREV = {"Page_Up", "KP_Page_Up"}
NAV_PAGE_NEXT = {"Page_Down", "KP_Page_Down"}
NAV_CONFIRM = {"Return", "KP_Enter"}
NAV_SPACE = {"space"}
NAV_CANCEL = {"Escape"}
NAV_BACKSPACE = {"BackSpace"}
SHIFT_KEYS = {"Shift_L", "Shift_R"}

NAV_KEYS = (
    NAV_PREV | NAV_NEXT | NAV_PAGE_PREV | NAV_PAGE_NEXT
    | NAV_CONFIRM | NAV_SPACE | NAV_CANCEL | NAV_BACKSPACE
)

# Linux evdev digit-row keycodes (KEY_1=2 .. KEY_9=10)
DIGIT_ROW_FIRST = 2
DIGIT_ROW_LAST = 10


def normalize_page_size(size: int) -> int:
    try:
        n = int(size)
    except (TypeError, ValueError):
        return 0
    if n <= 0:
        return 0
    return max(5, min(60, n))


def effective_page_size(page_size: int, total_count: int) -> int:
    norm = normalize_page_size(page_size)
    return max(1, total_count) if norm == 0 else norm


def uses_hold_timer(mode: str) -> bool:
    return mode in ("hold", "hold-or-space")


def uses_space_trigger(mode: str) -> bool:
    return mode in ("space", "space-or-arrows", "hold-or-space")


def uses_arrow_trigger(mode: str) -> bool:
    return mode in ("arrows", "space-or-arrows")


def alternate_case_char(ch: str | None) -> str | None:
    if not ch or len(ch) != 1:
        return None
    low, up = ch.lower(), ch.upper()
    if low == up:
        return None
    return up if ch == low else low


def surrounding_info(text: str | None, cursor: int, anchor: int, base: str) -> tuple[int, bool]:
    """Return (trailing_base_run_before_caret_or_selection, has_selection).

    When inline autocomplete highlights a suggestion after the typed letter (e.g. "d[ocker]"
    with cursor=1, anchor=6 or cursor=6, anchor=1), pos = min(cursor, anchor) still points
    right after the typed base letter so replacement can clear the suggestion first.
    """
    if text is None or cursor < 0 or anchor < 0 or cursor > len(text) or anchor > len(text):
        return -1, False
    has_selection = cursor != anchor
    pos = min(cursor, anchor)
    n = 0
    while n < pos and text[pos - 1 - n] == base:
        n += 1
    return n, has_selection


def surrounding_run(text: str | None, cursor: int, anchor: int, base: str) -> int:
    if text is None or cursor != anchor or cursor < 0 or cursor > len(text):
        return -1
    n = 0
    while n < cursor and text[cursor - 1 - n] == base:
        n += 1
    return n


def plan_replacement(before: dict | None, now: dict | None, base: str) -> tuple[str, int]:
    """Choose the safest deletion strategy by diffing pre-press vs post-press surrounding snapshots.

    Snapshot keys: supported (bool), text (str | None), cursor (int), anchor (int).
    Returns one of:
      - ("delete_surrounding", n): atomic delete when surrounding text is live and selection-free
      - ("sentinel_delete", 2): commit NBSP (replaces any visible or invisible autocomplete
        selection without touching base), then delete_surrounding_text(-2, 2) (clears NBSP + base)
        — works in GTK4 (where forward_key_event(BackSpace) is ignored), Chrome, Firefox, Qt, etc.
      - ("backspace", 1): plain fallback when client does not report SURROUNDING_TEXT
    """
    if not now or not now.get("supported") or now.get("text") is None:
        return "backspace", 1

    now_text = now["text"]
    now_cursor = now.get("cursor", -1)
    now_anchor = now.get("anchor", -1)
    now_run, now_has_sel = surrounding_info(now_text, now_cursor, now_anchor, base)
    if now_run < 0:
        return "backspace", 1

    has_before = bool(before and before.get("supported") and before.get("text") is not None)
    before_text = before["text"] if has_before else None
    before_cursor = before.get("cursor", -1) if has_before else -1
    before_anchor = before.get("anchor", -1) if has_before else -1
    unchanged = has_before and (
        before_text == now_text and before_cursor == now_cursor and before_anchor == now_anchor
    )

    # Live reported selection (e.g. "d[ocker]" with cursor != anchor):
    # 1st BackSpace clears the selection, 2nd deletes the typed base letter.
    # Only use 2 BackSpaces when the buffer/selection actually changed after key-down.
    if now_has_sel:
        if now_run > 0 and not unchanged:
            return "backspace", 2
        return "sentinel_delete", 2

    # Frozen/stale surrounding cache on a SURROUNDING_TEXT-capable client (e.g. after reset_im_context):
    # pure IM signals (NBSP -> delete_surrounding(-2, 2) -> commit) work even when synthetic BackSpace is ignored.
    if unchanged:
        return "sentinel_delete", 2

    if has_before and before_cursor == before_anchor:
        before_run = surrounding_run(before_text, before_cursor, before_anchor, base)
        if before_run >= 0 and now_run > before_run:
            return "delete_surrounding", now_run - before_run
        return "sentinel_delete", 2

    # Pre-press had a manual selection (replaced by base) or was unavailable.
    if now_run >= 1:
        return "delete_surrounding", 1
    return "sentinel_delete", 2


def deletable_count(before: int, now: int) -> int:
    if now < 1:
        return 0
    if before < 0:
        return 1
    return now - before if now > before else 0


def parse_custom_table(raw: str) -> dict[str, list[str]]:
    if not raw or not raw.strip():
        return {}
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    if not isinstance(data, dict):
        return {}
    out: dict[str, list[str]] = {}
    for k, vals in data.items():
        if isinstance(k, str) and k and isinstance(vals, list) and all(isinstance(v, str) and v for v in vals):
            out[k] = list(vals)
    return out


def _merge_into(out: dict[str, list[str]], seen_map: dict[str, set[str]], extra: dict[str, list[str]]) -> None:
    for k, vals in extra.items():
        bucket = out.get(k)
        if bucket is None:
            dedup = list(dict.fromkeys(vals))
            out[k] = dedup
            seen_map[k] = set(dedup)
        else:
            seen = seen_map[k]
            for v in vals:
                if v not in seen:
                    seen.add(v)
                    bucket.append(v)


def apply_recent_picks(table: dict[str, list[str]], recent_picks: dict | None) -> dict[str, list[str]]:
    """Return a table with recently-used variants promoted, without mutating input."""
    if not recent_picks:
        return table
    out = None
    for k, recents in recent_picks.items():
        lst = table.get(k)
        if not lst or not recents:
            continue
        promoted = [v for v in dict.fromkeys(recents) if v in lst]
        if not promoted:
            continue
        pset = set(promoted)
        if out is None:
            out = dict(table)
        out[k] = promoted + [v for v in lst if v not in pset]
    return table if out is None else out


def compile_table(catalog, enabled_sets, custom_table, custom_first=True, override_only=False, recent_picks=None):
    out: dict[str, list[str]] = {}
    seen_map: dict[str, set[str]] = {}
    if override_only:
        _merge_into(out, seen_map, custom_table)
    else:
        if custom_first and custom_table:
            _merge_into(out, seen_map, custom_table)
        seen_sets = set()
        for sid in enabled_sets:
            if sid in seen_sets:
                continue
            seen_sets.add(sid)
            entry = catalog.get(sid)
            if entry is not None:
                _merge_into(out, seen_map, entry)
        if not custom_first and custom_table:
            _merge_into(out, seen_map, custom_table)
    return apply_recent_picks(out, recent_picks)


@dataclass(slots=True)
class KeyEvent:
    keyval: int = 0
    keycode: int = 0
    state: int = 0
    char: str = ""
    release: bool = False
    shortcut: bool = False
    modifier: bool = False
    shift_key: bool = False
    name: str = ""
    keypad_digit: int = -1


def digit_index(key: KeyEvent) -> int:
    if DIGIT_ROW_FIRST <= key.keycode <= DIGIT_ROW_LAST:
        return key.keycode - DIGIT_ROW_FIRST
    return key.keypad_digit


class HoldMachine:
    __slots__ = (
        "_get_table",
        "_get_opts",
        "_swallowed",
        "state",
        "base",
        "original_base",
        "held",
        "held_key",
        "armed_at",
        "released",
        "_shift_tap_pending",
        "candidates",
        "page_size",
        "index",
    )

    def __init__(
        self,
        get_table: Callable[[], dict[str, list[str]]],
        get_opts: Callable[[], dict] | None = None,
    ):
        self._get_table = get_table
        self._get_opts = get_opts or (lambda: {})
        self._swallowed: set[int] = set()
        self._to_idle()

    def _opt(self, key: str, default):
        return self._get_opts().get(key, default)

    def _has_alt_case(self, base: str) -> bool:
        alt = alternate_case_char(base)
        if not alt:
            return False
        variants = self._get_table().get(alt)
        return isinstance(variants, list) and len(variants) > 0

    def _payload(self) -> dict:
        return {
            "base": self.base,
            "candidates": list(self.candidates),
            "index": self.index,
            "pageSize": self.page_size,
            "hasAltCase": self._has_alt_case(self.base or ""),
        }

    def _to_idle(self) -> None:
        self.state = IDLE
        self.base: str | None = None
        self.original_base: str | None = None
        self.held: int | None = None
        self.held_key: KeyEvent | None = None
        self.armed_at = 0
        self.released = False
        self._shift_tap_pending = False
        self.candidates: list[str] = []
        self.page_size = MAX_DIGIT_LABELS
        self.index = 0

    def key(self, key: KeyEvent, now_ms: int = 0) -> tuple[bool, list[tuple]]:
        if key.keycode in self._swallowed:
            if key.release:
                self._swallowed.discard(key.keycode)
            return True, []

        prev_held = self.held
        if self.state == OPEN:
            consumed, actions = self._key_open(key)
        elif self.state == ARMED:
            consumed, actions = self._key_armed(key, now_ms)
        else:
            consumed, actions = self._key_idle(key, now_ms)

        if consumed and not key.release and key.keycode != prev_held and key.keycode != self.held:
            self._swallowed.add(key.keycode)
        return consumed, actions

    def hold_elapsed(self) -> list[tuple]:
        if self.state != ARMED or not uses_hold_timer(self._opt("activation_mode", "hold")):
            return []
        idx = -1 if self._opt("pick_mode", "stay") == "release" else 0
        return self._open_from_armed(idx)

    def _open_from_armed(self, initial_index: int) -> list[tuple]:
        variants = self._get_table().get(self.base or "")
        if not isinstance(variants, list) or not variants:
            self._to_idle()
            return []
        self.state = OPEN
        self.candidates = list(variants)
        self.page_size = normalize_page_size(self._opt("page_size", MAX_DIGIT_LABELS))
        self.index = min(initial_index, len(self.candidates) - 1)
        self._shift_tap_pending = False
        return [("release", self.held_key), ("show", self._payload())]

    def candidate_clicked(self, index: int) -> list[tuple]:
        if self.state != OPEN or index < 0 or index >= len(self.candidates):
            return []
        return self._choose(index)

    def step_page(self, delta: int) -> list[tuple]:
        if self.state != OPEN:
            return []
        total = len(self.candidates)
        size = effective_page_size(self.page_size, total)
        if total <= size:
            return []
        pages = (total + size - 1) // size
        cur_page = self.index // size if self.index >= 0 else 0
        self.index = min(total - 1, ((cur_page + delta) % pages) * size)
        return [("move", self.index)]

    def toggle_case(self) -> list[tuple]:
        if self.state != OPEN:
            return []
        alt = alternate_case_char(self.base)
        variants = self._get_table().get(alt) if alt else None
        if not isinstance(variants, list) or not variants:
            return []
        self.base = alt
        self.candidates = list(variants)
        self.index = -1 if self.index < 0 else min(self.index, len(self.candidates) - 1)
        return [("show", self._payload())]

    def cancel(self) -> list[tuple]:
        actions = [("hide",)] if self.state == OPEN else ([("disarm",)] if self.state == ARMED else [])
        self._to_idle()
        self._swallowed.clear()
        return actions

    def _key_idle(self, key: KeyEvent, now_ms: int) -> tuple[bool, list[tuple]]:
        variants = self._get_table().get(key.char)
        if not key.release and not key.shortcut and isinstance(variants, list) and variants:
            self.state = ARMED
            self.base = self.original_base = key.char
            self.held = key.keycode
            self.held_key = key
            self.armed_at = now_ms
            kind = "arm" if uses_hold_timer(self._opt("activation_mode", "hold")) else "track"
            return False, [(kind, key)]
        return False, []

    def _key_armed(self, key: KeyEvent, now_ms: int) -> tuple[bool, list[tuple]]:
        mode = self._opt("activation_mode", "hold")
        if key.keycode == self.held:
            if key.release:
                self._to_idle()
                return False, [("disarm",)]
            return uses_hold_timer(mode), []

        elapsed = now_ms - self.armed_at
        min_ms = max(0, int(self._opt("space_min_hold_ms", 180)))
        max_ms = max(0, int(self._opt("space_max_hold_ms", 480)))
        guard_ok = elapsed >= min_ms and (max_ms == 0 or elapsed <= max(min_ms, max_ms))
        if not key.release and not key.shortcut and guard_ok:
            if key.name in NAV_SPACE and uses_space_trigger(mode):
                actions = self._open_from_armed(0)
                if actions:
                    return True, [("disarm",), *actions]
            if uses_arrow_trigger(mode) and (key.name in TRIGGER_PREV or key.name in TRIGGER_NEXT):
                variants = self._get_table().get(self.base or "")
                if variants:
                    start_idx = len(variants) - 1 if key.name in TRIGGER_PREV else 0
                    actions = self._open_from_armed(start_idx)
                    if actions:
                        return True, [("disarm",), *actions]

        if key.release or key.modifier:
            return False, []

        self._to_idle()
        consumed, actions = self._key_idle(key, now_ms)
        return consumed, [("disarm",), *actions]

    def _key_open(self, key: KeyEvent) -> tuple[bool, list[tuple]]:
        if key.shift_key and self._opt("shift_case_toggle", True):
            if not key.release:
                self._shift_tap_pending = True
                return False, []
            if self._shift_tap_pending:
                self._shift_tap_pending = False
                actions = self.toggle_case()
                if actions:
                    return False, actions
            return False, []

        if not key.release:
            self._shift_tap_pending = False

        if key.keycode == self.held:
            if key.release:
                self.released = True
                if self._opt("pick_mode", "stay") == "release":
                    if self.index >= 0:
                        return False, self._choose(self.index)
                    self._to_idle()
                    return False, [("hide",)]
                return False, []
            if not self.released:
                return True, []
            if self._opt("pick_mode", "stay") == "same-key" and not key.shortcut:
                self._swallowed.add(key.keycode)
                self.index = (self.index + 1) % len(self.candidates)
                return True, [("move", self.index)]
            return self._new_key(key)

        if key.release or key.modifier:
            return False, []

        digit = digit_index(key)
        if digit >= 0 and not key.shortcut and self._opt("use_number_keys", True):
            size = effective_page_size(self.page_size, len(self.candidates))
            page_start = (self.index // size) * size if self.index >= 0 else 0
            if digit < size and digit < MAX_DIGIT_LABELS and page_start + digit < len(self.candidates):
                return True, self._choose(page_start + digit)
            return True, []

        if key.name in NAV_PAGE_PREV:
            return True, self.step_page(-1)
        if key.name in NAV_PAGE_NEXT:
            return True, self.step_page(1)

        if key.name in NAV_PREV or key.name in NAV_NEXT:
            n = len(self.candidates)
            step = -1 if key.name in NAV_PREV else 1
            if self._opt("wrap_navigation", True):
                self.index = n - 1 if self.index < 0 and step < 0 else (self.index + step) % n
            else:
                start = (n - 1 if step < 0 else 0) if self.index < 0 else self.index + step
                self.index = max(0, min(n - 1, start))
            return True, [("move", self.index)]

        if key.name in NAV_SPACE and not key.shortcut:
            sp = self._opt("space_when_open", "dismiss")
            if sp == "cycle" or uses_space_trigger(self._opt("activation_mode", "hold")):
                self.index = (self.index + 1) % len(self.candidates)
                return True, [("move", self.index)]
            if sp == "confirm" and self.index >= 0:
                return True, self._choose(self.index)
            return self._dismiss_open(consume=False)

        if key.name in NAV_CONFIRM and self.index >= 0:
            return True, self._choose(self.index)
        if key.name in NAV_CONFIRM:
            return self._dismiss_open(consume=False)
        if key.name in NAV_CANCEL:
            return self._dismiss_open(consume=True)

        return self._new_key(key)

    def _dismiss_open(self, consume: bool) -> tuple[bool, list[tuple]]:
        self._to_idle()
        return consume, [("hide",)]

    def _new_key(self, key: KeyEvent) -> tuple[bool, list[tuple]]:
        self._to_idle()
        consumed, actions = self._key_idle(key, 0)
        return consumed, [("hide",), *actions]

    def _choose(self, index: int) -> list[tuple]:
        base = self.original_base or self.base or ""
        text = self.candidates[index]
        self._to_idle()
        return [("hide",), ("replace", base, text)]
