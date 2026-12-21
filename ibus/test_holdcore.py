"""Unit tests for Accent Hold Plus's pure-Python IBus holdcore state machine."""

from holdcore import (
    HoldMachine,
    KeyEvent,
    deletable_count,
    effective_page_size,
    plan_replacement,
    surrounding_info,
    surrounding_run,
)

TABLE = {
    "a": ["ä", "à", "â", "á", "ã", "æ", "ȧ", "ǽ", "∀", "ᵃ", "ₐ", "∧"],
    "A": ["Ä", "À", "Â", "Á", "Ã", "Æ"],
    "e": ["é", "è", "ê", "ë"],
}


def key_a(**kw):
    return KeyEvent(keyval=0x61, keycode=30, char="a", **kw)


def key_space(**kw):
    return KeyEvent(keyval=0x20, keycode=57, name="space", **kw)


def key_left(**kw):
    return KeyEvent(keyval=0xFF51, keycode=105, name="Left", **kw)


def key_right(**kw):
    return KeyEvent(keyval=0xFF53, keycode=106, name="Right", **kw)


def key_shift(**kw):
    return KeyEvent(keyval=0xFFE1, keycode=42, modifier=True, shift_key=True, **kw)


def key_digit(d, **kw):
    return KeyEvent(keyval=0x30 + d, keycode=1 + d, char=str(d), **kw)


def key_enter(**kw):
    return KeyEvent(keyval=0xFF0D, keycode=28, name="Return", **kw)


def test_quick_tap():
    m = HoldMachine(lambda: TABLE)
    consumed, actions = m.key(key_a(), 0)
    assert not consumed and actions[0][0] == "arm"
    consumed, actions = m.key(key_a(release=True), 40)
    assert not consumed and actions == [("disarm",)]


def test_space_trigger_and_cycle():
    opts = {"activation_mode": "space", "pick_mode": "release", "space_min_hold_ms": 90}
    m = HoldMachine(lambda: TABLE, lambda: opts)
    _, actions = m.key(key_a(), 1000)
    assert actions[0][0] == "track"
    assert m.hold_elapsed() == []
    # Fast rollover ignored
    consumed, _ = m.key(key_space(), 1040)
    assert not consumed and m.state == "idle"
    # Intentional Key+Space
    m.key(key_a(), 2000)
    consumed, actions = m.key(key_space(), 2120)
    assert consumed and any(a[0] == "show" for a in actions)
    assert m.key(key_space(release=True), 2150)[0] is True
    _, actions = m.key(key_space(), 2180)
    assert actions == [("move", 1)]
    m.key(key_space(release=True), 2200)
    _, actions = m.key(key_a(release=True), 2250)
    assert actions == [("hide",), ("replace", "a", "à")]


def test_arrow_trigger():
    opts = {"activation_mode": "arrows", "pick_mode": "release", "space_min_hold_ms": 50}
    m = HoldMachine(lambda: TABLE, lambda: opts)
    m.key(key_a(), 1000)
    _, actions = m.key(key_left(), 1100)
    assert any(a[0] == "show" and a[1]["index"] == 11 for a in actions)


def test_shift_case_toggle_and_all_mode():
    opts = {"page_size": 0, "shift_case_toggle": True}
    m = HoldMachine(lambda: TABLE, lambda: opts)
    assert effective_page_size(0, 12) == 12
    m.key(key_a(), 0)
    m.hold_elapsed()
    m.key(key_a(release=True), 350)
    m.key(key_shift())
    _, actions = m.key(key_shift(release=True))
    assert actions[0][1]["base"] == "A"
    _, actions = m.key(key_enter())
    assert actions == [("hide",), ("replace", "a", "Ä")]


def test_number_keys_disabled_and_wrap_false():
    opts = {"use_number_keys": False, "wrap_navigation": False}
    m = HoldMachine(lambda: TABLE, lambda: opts)
    m.key(key_a(), 0)
    m.hold_elapsed()
    m.key(key_a(release=True), 350)
    _, actions = m.key(key_left())
    assert actions == [("move", 0)]
    consumed, actions = m.key(key_digit(2))
    assert not consumed and actions[0] == ("hide",)


def test_surrounding_helpers():
    assert surrounding_run("heee", 4, 4, "e") == 3
    assert surrounding_run("heee", 2, 4, "e") == -1
    assert surrounding_run("مرحبااا", 7, 7, "ا") == 3
    assert surrounding_info("docker", 1, 6, "d") == (1, True)
    assert surrounding_info("docker", 6, 1, "d") == (1, True)
    assert surrounding_info("docker", 1, 1, "d") == (1, False)
    assert surrounding_info("docker", 0, 6, "d") == (0, True)
    assert deletable_count(1, 3) == 2
    assert deletable_count(-1, 2) == 1


def test_arabic_hold_no_alt_case():
    ar = {"ا": ["أ", "إ", "آ", "ٱ"], "ر": ["ڕ"]}
    m = HoldMachine(lambda: ar)
    _, actions = m.key(KeyEvent(keyval=0x05C7, keycode=35, char="ا"), 0)
    assert actions[0][0] == "arm"
    shown = [a for a in m.hold_elapsed() if a[0] == "show"][0][1]
    assert shown["hasAltCase"] is False
    assert shown["candidates"][0] == "أ"
    m.key(KeyEvent(keyval=0x05C7, keycode=35, char="ا", release=True), 350)
    _, pick = m.key(key_enter())
    assert pick == [("hide",), ("replace", "ا", "أ")]


def test_plan_replacement():
    def snap(text, cursor, anchor=None, supported=True):
        return {
            "supported": supported,
            "text": text,
            "cursor": cursor,
            "anchor": cursor if anchor is None else anchor,
        }

    assert plan_replacement(snap("", 0), snap("e", 1), "e") == ("delete_surrounding", 1)
    assert plan_replacement(snap("be", 2), snap("bee", 3), "e") == ("delete_surrounding", 1)
    assert plan_replacement(snap("", 0), snap("eee", 3), "e") == ("delete_surrounding", 3)
    assert plan_replacement(snap("", 0), snap("docker", 1, 6), "d") == ("backspace", 2)
    assert plan_replacement(snap("", 0), snap("docker", 6, 1), "d") == ("backspace", 2)
    assert plan_replacement(snap("docker", 1, 6), snap("docker", 1, 6), "d") == ("sentinel_delete", 2)
    assert plan_replacement(snap("hello", 0, 5), snap("d", 1), "d") == ("delete_surrounding", 1)
    assert plan_replacement(snap("hello", 0, 5), snap("docker", 1, 6), "d") == ("backspace", 2)
    assert plan_replacement(snap(None, -1, -1, False), snap(None, -1, -1, False), "e") == ("backspace", 1)
    assert plan_replacement(snap("docker/", 7), snap("docker/", 7), "o") == ("sentinel_delete", 2)
    assert plan_replacement(snap("مرحبا", 5), snap("مرحباا", 6), "ا") == ("delete_surrounding", 1)
    assert plan_replacement(snap("", 0), snap("محمد", 1, 4), "م") == ("backspace", 2)


def test_preedit_universal_flow():
    opts = {
        "preedit_mode": True,
        "activation_mode": "space-or-arrows",
        "pick_mode": "release",
        "space_min_hold_ms": 90,
    }
    m = HoldMachine(lambda: TABLE, lambda: opts)

    # 1. Normal quick tap: shows preedit at 0 ms, commits on release
    c, actions = m.key(key_a(), 0)
    assert c is True and actions[0] == ("preedit", "a") and actions[1][0] == "track"
    c, actions = m.key(key_a(release=True), 50)
    assert c is True and actions == [("disarm",), ("commit", "a")]

    # 2. Fast typing rollover: 'a' down -> 'e' down -> 'a' up -> 'e' up -> "ae" in exact order
    c, actions = m.key(key_a(), 100)
    assert c is True and actions[0] == ("preedit", "a")
    c, actions = m.key(KeyEvent(keyval=0x65, keycode=18, char="e"), 140)
    assert c is True and ("commit", "a") in actions and ("preedit", "e") in actions
    # Swallowed release of 'a' does not leak or double-commit
    c, actions = m.key(key_a(release=True), 160)
    assert c is True and actions == []
    c, actions = m.key(KeyEvent(keyval=0x65, keycode=18, char="e", release=True), 190)
    assert c is True and actions == [("disarm",), ("commit", "e")]

    # 3. Fast Space rollover (<90 ms): commits 'a' and lets Space pass through -> "a "
    m.key(key_a(), 300)
    c, actions = m.key(key_space(), 340)
    assert c is False and actions == [("disarm",), ("commit", "a")]
    assert m.key(key_a(release=True), 370) == (True, [])

    # 4. Intentional Key + Space + cycle + release: live preedit preview, pure commit (zero BackSpace/delete!)
    m.key(key_a(), 1000)
    c, actions = m.key(key_space(), 1120)
    assert c is True and ("preedit", "ä") in actions and any(a[0] == "show" for a in actions)
    m.key(key_space(release=True), 1140)
    c, actions = m.key(key_space(), 1180)
    assert c is True and actions == [("preedit", "à"), ("move", 1)]
    m.key(key_space(release=True), 1200)
    c, actions = m.key(key_a(release=True), 1250)
    assert c is True and actions == [("hide",), ("commit", "à")]

    # 5. Escape restores original base char
    m.key(key_a(), 2000)
    m.key(key_space(), 2120)
    m.key(key_space(release=True), 2140)
    c, actions = m.key(KeyEvent(keyval=0xFF1B, keycode=1, name="Escape"), 2200)
    assert c is True and actions == [("hide",), ("commit", "a")]
    assert m.key(key_a(release=True), 2250) == (True, [])

    # 6. BackSpace while armed clears preedit cleanly
    m.key(key_a(), 3000)
    c, actions = m.key(KeyEvent(keyval=0xFF08, keycode=14, name="BackSpace"), 3050)
    assert c is True and actions == [("disarm",), ("clear_preedit",)]
    assert m.key(key_a(release=True), 3090) == (True, [])


def main():
    tests = [
        test_quick_tap,
        test_space_trigger_and_cycle,
        test_arrow_trigger,
        test_shift_case_toggle_and_all_mode,
        test_number_keys_disabled_and_wrap_false,
        test_surrounding_helpers,
        test_arabic_hold_no_alt_case,
        test_plan_replacement,
        test_preedit_universal_flow,
    ]
    for fn in tests:
        fn()
        print(f"  ✓ {fn.__name__}")
    print(f"\nResults: {len(tests)} passed, 0 failed")


if __name__ == "__main__":
    main()
