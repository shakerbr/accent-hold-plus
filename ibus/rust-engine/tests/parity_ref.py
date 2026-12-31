#!/usr/bin/env python3
"""Pure-Python reference driver for Rust differential parity tests (stdlib only)."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import holdcore  # noqa: E402


def key_event(d):
    return holdcore.KeyEvent(
        keyval=int(d.get("keyval", 0)),
        keycode=int(d.get("keycode", 0)),
        state=int(d.get("state", 0)),
        char=d.get("char", ""),
        release=bool(d.get("release", False)),
        shortcut=bool(d.get("shortcut", False)),
        modifier=bool(d.get("modifier", False)),
        shift_key=bool(d.get("shift_key", False)),
        name=d.get("name", ""),
        keypad_digit=int(d.get("keypad_digit", -1)),
    )


def action_json(a):
    kind = a[0]
    if kind in ("track", "arm", "release"):
        k = a[1]
        return [kind, {
            "keyval": k.keyval, "keycode": k.keycode, "state": k.state, "char": k.char,
            "release": k.release, "shortcut": k.shortcut, "modifier": k.modifier,
            "shift_key": k.shift_key, "name": k.name, "keypad_digit": k.keypad_digit,
        }]
    if kind == "show":
        return ["show", a[1]]
    if kind == "replace":
        return ["replace", a[1], a[2]]
    if kind == "move":
        return ["move", a[1]]
    return [kind]


def snapshot(d):
    if d is None:
        return None
    return {
        "supported": bool(d.get("supported", False)),
        "text": d.get("text"),
        "cursor": int(d.get("cursor", -1)),
        "anchor": int(d.get("anchor", -1)),
    }


def handle(req):
    kind = req["kind"]
    if kind == "plan":
        out = []
        for c in req["cases"]:
            out.append(list(holdcore.plan_replacement(snapshot(c["before"]), snapshot(c["now"]), c["base"])))
        return out
    if kind == "surround":
        out = []
        for c in req["cases"]:
            info = holdcore.surrounding_info(c["text"], int(c["cursor"]), int(c["anchor"]), c["base"])
            run = holdcore.surrounding_run(c["text"], int(c["cursor"]), int(c["anchor"]), c["base"])
            out.append({
                "info": list(info),
                "run": run,
                "deletable": holdcore.deletable_count(int(c["cursor"]), int(c["anchor"])),
            })
        return out
    if kind == "table":
        catalog = req["catalog"]
        out = []
        for c in req["cases"]:
            enabled = c["enabled"]
            custom = c["custom"]
            cf = bool(c["custom_first"])
            oo = bool(c["override_only"])
            recent = c.get("recent")
            base = holdcore.compile_table(catalog, enabled, custom, custom_first=cf, override_only=oo)
            base_before = json.loads(json.dumps(base))
            applied = holdcore.apply_recent_picks(base, recent)
            compiled = holdcore.compile_table(catalog, enabled, custom, custom_first=cf, override_only=oo, recent_picks=recent)
            out.append({
                "compiled": compiled,
                "applied": applied,
                "base_unmutated": base == base_before,
            })
        return out
    if kind == "parse_custom":
        return [holdcore.parse_custom_table(c) for c in req["cases"]]
    if kind == "machine":
        out = []
        for sc in req["scenarios"]:
            table = sc["table"]
            opts = sc.get("opts", {})
            m = holdcore.HoldMachine(lambda: table, lambda: opts)
            results = []
            for op in sc["ops"]:
                name = op["op"]
                if name == "key":
                    ev = key_event(op["ev"])
                    consumed, actions = m.key(ev, int(op.get("now", 0)))
                    results.append({
                        "consumed": bool(consumed),
                        "actions": [action_json(a) for a in actions],
                        "state": m.state,
                    })
                elif name == "hold_elapsed":
                    actions = m.hold_elapsed()
                    results.append({"actions": [action_json(a) for a in actions], "state": m.state})
                elif name == "cancel":
                    actions = m.cancel()
                    results.append({"actions": [action_json(a) for a in actions], "state": m.state})
                elif name == "step_page":
                    actions = m.step_page(int(op["delta"]))
                    results.append({"actions": [action_json(a) for a in actions], "state": m.state})
                elif name == "toggle_case":
                    actions = m.toggle_case()
                    results.append({"actions": [action_json(a) for a in actions], "state": m.state})
                elif name == "candidate_clicked":
                    actions = m.candidate_clicked(int(op["index"]))
                    results.append({"actions": [action_json(a) for a in actions], "state": m.state})
                else:
                    raise ValueError(f"unknown op {name}")
            out.append(results)
        return out
    raise ValueError(f"unknown kind {kind}")


def main():
    reqs = json.load(sys.stdin)
    results = [handle(r) for r in reqs]
    json.dump(results, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
