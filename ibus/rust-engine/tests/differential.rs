use accent_hold_plus_ibus::holdcore::{
    apply_recent_picks, compile_table, parse_custom_table, plan_replacement, surrounding_info,
    surrounding_run, Action, Catalog, HoldMachine, KeyEvent, Options, RawTable,
    SurroundingSnapshot, Table,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::process::{Command, Stdio};
use std::rc::Rc;

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(seed)
    }
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) as u32
    }
    fn range(&mut self, n: u32) -> u32 {
        if n == 0 { 0 } else { self.next() % n }
    }
    fn bool(&mut self) -> bool {
        self.next() & 1 == 1
    }
    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.range(items.len() as u32) as usize]
    }
}

fn python_ref(reqs: &Value) -> Value {
    let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/parity_ref.py");
    let mut child = Command::new("python3")
        .arg(script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn python3 parity reference");
    {
        let stdin = child.stdin.as_mut().expect("python stdin");
        stdin
            .write_all(reqs.to_string().as_bytes())
            .expect("write parity requests");
    }
    let out = child.wait_with_output().expect("python parity output");
    if !out.status.success() {
        panic!(
            "python parity failed: {}\n{}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        );
    }
    serde_json::from_slice(&out.stdout).expect("parse python parity output")
}

fn table_to_json(table: &Table) -> Value {
    let mut map = serde_json::Map::new();
    for (k, v) in table {
        map.insert(k.clone(), serde_json::to_value(&**v).unwrap());
    }
    Value::Object(map)
}

fn snapshot_from_json(v: &Value) -> Option<SurroundingSnapshot> {
    if v.is_null() {
        None
    } else {
        Some(serde_json::from_value(v.clone()).expect("snapshot json"))
    }
}

fn action_to_json(a: &Action) -> Value {
    match a {
        Action::Track(k) => json!(["track", serde_json::to_value(k).unwrap()]),
        Action::Arm(k) => json!(["arm", serde_json::to_value(k).unwrap()]),
        Action::Release(k) => json!(["release", serde_json::to_value(k).unwrap()]),
        Action::Disarm => json!(["disarm"]),
        Action::Show(p) => json!(["show", serde_json::to_value(p).unwrap()]),
        Action::Move(i) => json!(["move", i]),
        Action::Hide => json!(["hide"]),
        Action::Replace { base, text } => json!(["replace", base, text]),
    }
}

fn raw_table_from_json(v: &Value) -> RawTable {
    serde_json::from_value(v.clone()).expect("raw table")
}

fn rc_table(raw: RawTable) -> Table {
    raw.into_iter().map(|(k, v)| (k, Rc::new(v))).collect()
}

fn random_text(rng: &mut Rng) -> String {
    let pieces = [
        "e", "ee", "eee", "a", "x", "be", "bee", "docker", "hello", "docker/", "مرحبا",
        "مرحباا", "😀", "😀😀", "a😀b", "e\u{0301}", " ", "\n", "𐓘", "ڕ", "ä", "é", "a😀😀",
    ];
    let n = rng.range(5) as usize;
    let mut out = String::new();
    for _ in 0..n {
        out.push_str(rng.pick(&pieces));
    }
    if rng.range(10) == 0 {
        out.push_str(&"x".repeat(30));
        out.push_str("eeee");
    }
    out
}

fn random_snapshot(rng: &mut Rng) -> Value {
    let roll = rng.range(10);
    if roll == 0 {
        return Value::Null;
    }
    if roll == 1 {
        return json!({"supported": false, "text": null, "cursor": -1, "anchor": -1});
    }
    let text = random_text(rng);
    let cp_len = text.chars().count() as i32;
    let cursor = rng.range((cp_len + 5).max(0) as u32) as i32 - 2;
    let anchor = if rng.range(10) < 6 {
        cursor
    } else {
        rng.range((cp_len + 5).max(0) as u32) as i32 - 2
    };
    if roll == 2 {
        json!({"supported": true, "text": null, "cursor": cursor, "anchor": anchor})
    } else {
        json!({"supported": true, "text": text, "cursor": cursor, "anchor": anchor})
    }
}

fn make_key_event(
    rng: &mut Rng,
    keyval: u32,
    keycode: u32,
    ch: &str,
    name: &str,
    release: bool,
) -> Value {
    let mut state = 0u32;
    let shortcut = rng.range(10) == 0;
    if shortcut {
        state |= 1 << rng.pick(&[2u32, 3, 5, 6, 26, 27, 28][..]);
    }
    if rng.range(10) == 0 {
        state |= 1; // SHIFT
    }
    if release {
        state |= 1 << 30;
    }
    json!({
        "keyval": keyval,
        "keycode": keycode,
        "state": state,
        "char": ch,
        "release": release,
        "shortcut": shortcut,
        "modifier": name == "Shift_L" || name == "Shift_R" || name == "Control_L" || name == "Alt_L" || name == "Mode_switch",
        "shift_key": name == "Shift_L" || name == "Shift_R",
        "name": name,
        "keypad_digit": name.strip_prefix("KP_").and_then(|s| s.parse::<i32>().ok()).map(|d| d - 1).unwrap_or(-1),
    })
}

fn generate_machine_scenarios(rng: &mut Rng, count: usize) -> Vec<Value> {
    let variant_pool = [
        "ä", "à", "â", "á", "ã", "æ", "Ä", "À", "Â", "é", "è", "ê", "ë", "É", "ö", "ü", "ß",
        "ç", "ñ", "أ", "إ", "آ", "ا", "α", "😀", "★", "☆",
    ];
    let key_pool = ["a", "A", "e", "E", "o", "O", "s", "S", "i", "I", "u", "U", "1", "2", "3", "ا", "م"];
    let special_names = [
        "Left", "Up", "Right", "Down", "KP_Left", "KP_Right", "KP_Up", "KP_Down", "Page_Up",
        "Page_Down", "KP_Page_Up", "KP_Page_Down", "Return", "KP_Enter", "Escape", "Tab",
        "ISO_Left_Tab", "BackSpace",
    ];
    let modifier_names = ["Shift_L", "Shift_R", "Control_L", "Alt_L", "Super_L", "Mode_switch"];
    let modes = ["hold", "space", "arrows", "space-or-arrows", "hold-or-space"];
    let pick_modes = ["stay", "release", "same-key"];
    let space_open = ["dismiss", "cycle", "confirm"];

    let mut scenarios = Vec::new();
    for _ in 0..count {
        let mut raw: RawTable = HashMap::new();
        raw.insert(
            "a".into(),
            vec!["ä", "à", "â", "á", "ã", "æ", "ȧ", "ǽ", "∀", "ᵃ", "ₐ", "∧"]
                .into_iter()
                .map(String::from)
                .collect(),
        );
        if rng.bool() {
            raw.insert("A".into(), vec!["Ä", "À", "Â", "Á", "Ã", "Æ"].into_iter().map(String::from).collect());
        }
        raw.insert("e".into(), vec!["é", "è", "ê", "ë"].into_iter().map(String::from).collect());
        if rng.bool() {
            raw.insert("E".into(), vec!["É", "È", "Ê", "Ë"].into_iter().map(String::from).collect());
        }
        let extra_keys = rng.range(5);
        for _ in 0..extra_keys {
            let k = rng.pick(&key_pool).to_string();
            let n = 1 + rng.range(3) as usize;
            let mut v = Vec::new();
            for _ in 0..n {
                v.push(rng.pick(&variant_pool).to_string());
            }
            raw.insert(k, v);
        }
        let table_json: Value = raw
            .iter()
            .map(|(k, v)| (k.clone(), json!(v)))
            .collect::<serde_json::Map<String, Value>>()
            .into();
        let table: Table = rc_table(raw.clone());
        let opts = json!({
            "enabled": true,
            "paused": false,
            "activation_mode": rng.pick(&modes),
            "hold_ms": 320,
            "space_min_hold_ms": *rng.pick(&[0i32, 50, 90, 100, 180][..]),
            "space_max_hold_ms": *rng.pick(&[0i32, 200, 480, 500][..]),
            "space_when_open": rng.pick(&space_open),
            "pick_mode": rng.pick(&pick_modes),
            "shift_case_toggle": rng.bool(),
            "use_number_keys": rng.bool(),
            "wrap_navigation": rng.bool(),
            "page_size": *rng.pick(&[0i32, 5, 9, 12, 60][..]),
            "terminal_commit_delay_ms": 70,
            "layout_mode": "enabled",
            "layouts": [],
        });
        let opts_rust: Options = serde_json::from_value(opts.clone()).unwrap();

        let mut ops: Vec<Value> = Vec::new();
        let mut pressed: Vec<Value> = Vec::new();
        let mut now: i64 = rng.range(1000) as i64;
        let op_count = 20 + rng.range(35) as usize;
        for _ in 0..op_count {
            let roll = rng.range(100);
            if roll < 58 {
                now += *rng.pick(&[0i64, 20, 40, 90, 150, 200, 350, 600][..]);
                let kind = rng.range(100);
                if kind < 45 {
                    let key = rng.pick(&key_pool).to_string();
                    let keyval = key.chars().next().unwrap() as u32;
                    let keycode = 16 + rng.range(40);
                    let ev = make_key_event(rng, keyval, keycode, &key, "", false);
                    pressed.push(ev.clone());
                    ops.push(json!({"op": "key", "ev": ev, "now": now}));
                } else if kind < 62 {
                    let ch = *rng.pick(&["", " "][..]);
                    let ev = make_key_event(rng, 0x20, 57, ch, "space", false);
                    pressed.push(ev.clone());
                    ops.push(json!({"op": "key", "ev": ev, "now": now}));
                } else if kind < 76 {
                    let name = *rng.pick(&special_names[..]);
                    let keycode = 100 + rng.range(20);
                    let keyval = match name {
                        "Left" => 0xFF51,
                        "Up" => 0xFF52,
                        "Right" => 0xFF53,
                        "Down" => 0xFF54,
                        "Page_Up" => 0xFF55,
                        "Page_Down" => 0xFF56,
                        "KP_Enter" => 0xFF8D,
                        "Return" => 0xFF0D,
                        "Escape" => 0xFF1B,
                        "Tab" => 0xFF09,
                        "ISO_Left_Tab" => 0xFE20,
                        "BackSpace" => 0xFF08,
                        _ => 0xFF90 + rng.range(12),
                    };
                    let ev = make_key_event(rng, keyval, keycode, "", name, false);
                    pressed.push(ev.clone());
                    ops.push(json!({"op": "key", "ev": ev, "now": now}));
                } else if kind < 86 {
                    let name = *rng.pick(&modifier_names[..]);
                    let keycode = *rng.pick(&[42u32, 50, 37, 105, 133][..]);
                    let kv = 0xFFE1 + rng.range(0x10);
                    let ev = make_key_event(rng, kv, keycode, "", name, false);
                    pressed.push(ev.clone());
                    ops.push(json!({"op": "key", "ev": ev, "now": now}));
                } else if kind < 94 {
                    let d = 1 + rng.range(9);
                    let keycode = 1 + d;
                    let ev = make_key_event(rng, 0x30 + d, keycode, &d.to_string(), "", false);
                    pressed.push(ev.clone());
                    ops.push(json!({"op": "key", "ev": ev, "now": now}));
                } else if !pressed.is_empty() {
                    let idx = rng.range(pressed.len() as u32) as usize;
                    let mut ev = pressed[idx].clone();
                    ev["release"] = json!(true);
                    let st = ev["state"].as_u64().unwrap_or(0) | (1 << 30);
                    ev["state"] = json!(st);
                    ops.push(json!({"op": "key", "ev": ev, "now": now}));
                } else {
                    let ev = make_key_event(rng, 0x61, 30, "a", "", true);
                    ops.push(json!({"op": "key", "ev": ev, "now": now}));
                }
            } else if roll < 76 {
                ops.push(json!({"op": "hold_elapsed"}));
            } else if roll < 84 {
                ops.push(json!({"op": "step_page", "delta": *rng.pick(&[-2i32, -1, 1, 2][..])}));
            } else if roll < 90 {
                ops.push(json!({"op": "toggle_case"}));
            } else if roll < 95 {
                ops.push(json!({"op": "candidate_clicked", "index": rng.range(15) as i32}));
            } else {
                ops.push(json!({"op": "cancel"}));
            }
        }
        // Keep table/opts for Rust replay; parity_ref reads only table/opts/ops.
        let _ = (&table, &opts_rust);
        scenarios.push(json!({
            "table": table_json,
            "opts": opts,
            "ops": ops,
        }));
    }
    scenarios
}

fn replay_machine_scenario(sc: &Value) -> Vec<Value> {
    let raw = raw_table_from_json(&sc["table"]);
    let table = rc_table(raw);
    let opts: Options = serde_json::from_value(sc["opts"].clone()).unwrap();
    let mut machine = HoldMachine::new();
    let mut out = Vec::new();
    for op in sc["ops"].as_array().unwrap() {
        let name = op["op"].as_str().unwrap();
        match name {
            "key" => {
                let ev: KeyEvent = serde_json::from_value(op["ev"].clone()).unwrap();
                let now = op.get("now").and_then(|v| v.as_i64()).unwrap_or(0);
                let (consumed, actions) = machine.key(&ev, now, &table, &opts);
                out.push(json!({
                    "consumed": consumed,
                    "actions": actions.iter().map(action_to_json).collect::<Vec<_>>(),
                    "state": machine.state.as_str(),
                }));
            }
            "hold_elapsed" => {
                let actions = machine.hold_elapsed(&table, &opts);
                out.push(json!({
                    "actions": actions.iter().map(action_to_json).collect::<Vec<_>>(),
                    "state": machine.state.as_str(),
                }));
            }
            "cancel" => {
                let actions = machine.cancel();
                out.push(json!({
                    "actions": actions.iter().map(action_to_json).collect::<Vec<_>>(),
                    "state": machine.state.as_str(),
                }));
            }
            "step_page" => {
                let delta = op["delta"].as_i64().unwrap() as i32;
                let actions = machine.step_page(delta, &table, &opts);
                out.push(json!({
                    "actions": actions.iter().map(action_to_json).collect::<Vec<_>>(),
                    "state": machine.state.as_str(),
                }));
            }
            "toggle_case" => {
                let actions = machine.toggle_case(&table, &opts);
                out.push(json!({
                    "actions": actions.iter().map(action_to_json).collect::<Vec<_>>(),
                    "state": machine.state.as_str(),
                }));
            }
            "candidate_clicked" => {
                let index = op["index"].as_i64().unwrap() as i32;
                let actions = machine.candidate_clicked(index, &table, &opts);
                out.push(json!({
                    "actions": actions.iter().map(action_to_json).collect::<Vec<_>>(),
                    "state": machine.state.as_str(),
                }));
            }
            other => panic!("unknown op {other}"),
        }
    }
    out
}

#[test]
fn randomized_machine_and_replacement_parity_with_python() {
    let mut rng = Rng::new(0xC0FFEE_1234);

    // --- plan_replacement + surrounding helpers ---
    let mut plan_cases = Vec::new();
    let mut surround_cases = Vec::new();
    let plan_bases = ["e", "d", "o", "ا", "م", "😀", "ab", "", "𐓘"];
    for _ in 0..1500 {
        let before = random_snapshot(&mut rng);
        let now = random_snapshot(&mut rng);
        let base = rng.pick(&plan_bases).to_string();
        plan_cases.push(json!({"before": before, "now": now, "base": base}));
    }
    for _ in 0..1000 {
        let text_roll = rng.range(10);
        let text = if text_roll == 0 {
            Value::Null
        } else {
            json!(random_text(&mut rng))
        };
        let cp_len = text.as_str().map(|s| s.chars().count() as i32).unwrap_or(0);
        let cursor = rng.range((cp_len + 5).max(0) as u32) as i32 - 2;
        let anchor = rng.range((cp_len + 5).max(0) as u32) as i32 - 2;
        surround_cases.push(json!({
            "text": text,
            "cursor": cursor,
            "anchor": anchor,
            "base": rng.pick(&plan_bases).to_string(),
        }));
    }
    let plan_req = json!({"kind": "plan", "cases": plan_cases});
    let surround_req = json!({"kind": "surround", "cases": surround_cases});
    let py = python_ref(&json!([plan_req, surround_req]));
    let py_plan = py[0].as_array().unwrap();
    let py_sur = py[1].as_array().unwrap();

    for (i, c) in plan_cases.iter().enumerate() {
        let before = snapshot_from_json(&c["before"]);
        let now = snapshot_from_json(&c["now"]);
        let base = c["base"].as_str().unwrap();
        let (strategy, count) = plan_replacement(before.as_ref(), now.as_ref(), base);
        let got = json!([strategy, count]);
        assert_eq!(got, py_plan[i], "plan case {i} {c}");
    }
    for (i, c) in surround_cases.iter().enumerate() {
        let text = c["text"].as_str();
        let cursor = c["cursor"].as_i64().unwrap() as i32;
        let anchor = c["anchor"].as_i64().unwrap() as i32;
        let base = c["base"].as_str().unwrap();
        let (run, has_sel) = surrounding_info(text, cursor, anchor, base);
        let run_only = surrounding_run(text, cursor, anchor, base);
        let got = json!({
            "info": [run, has_sel],
            "run": run_only,
            "deletable": accent_hold_plus_ibus::holdcore::deletable_count(cursor, anchor),
        });
        assert_eq!(got, py_sur[i], "surround case {i} {c}");
    }

    // --- compile_table / apply_recent_picks / parse_custom_table ---
    let mut table_rng = Rng::new(0xBADC0DE);
    let set_ids = ["S0", "S1", "S2", "S3", "S4", "S5"];
    let keys_pool = ["a", "A", "e", "E", "1", "+", "😀", "ا", "aa", ""];
    let vals_pool = ["ä", "à", "Ä", "é", "è", "1", "★", "☆", "😀", "😁", "ا", "أ", "x"];
    let mut catalog_json = serde_json::Map::new();
    for sid in set_ids {
        let mut t = serde_json::Map::new();
        let nkeys = 1 + table_rng.range(5) as usize;
        for _ in 0..nkeys {
            let k = table_rng.pick(&keys_pool).to_string();
            let nvals = table_rng.range(5) as usize;
            let mut vals = Vec::new();
            for _ in 0..nvals {
                vals.push(table_rng.pick(&vals_pool).to_string());
            }
            t.insert(k, json!(vals));
        }
        catalog_json.insert(sid.to_string(), Value::Object(t));
    }
    let catalog: Catalog = serde_json::from_value(Value::Object(catalog_json.clone())).unwrap();
    let mut table_cases = Vec::new();
    for _ in 0..250 {
        let n_enabled = table_rng.range(8) as usize;
        let mut enabled = Vec::new();
        for _ in 0..n_enabled {
            let id = table_rng.pick(&["S0", "S1", "S2", "S3", "S4", "S5", "unknown"][..]).to_string();
            enabled.push(id);
        }
        let mut custom = serde_json::Map::new();
        let n_custom = table_rng.range(4) as usize;
        for _ in 0..n_custom {
            let k = table_rng.pick(&keys_pool).to_string();
            let nvals = table_rng.range(5) as usize;
            let mut vals = Vec::new();
            for _ in 0..nvals {
                vals.push(table_rng.pick(&vals_pool).to_string());
            }
            custom.insert(k, json!(vals));
        }
        let recent = if table_rng.range(4) == 0 {
            Value::Null
        } else {
            let mut rec = serde_json::Map::new();
            for _ in 0..table_rng.range(4) {
                let k = table_rng.pick(&keys_pool).to_string();
                let nvals = table_rng.range(4) as usize;
                let mut vals = Vec::new();
                for _ in 0..nvals {
                    vals.push(table_rng.pick(&vals_pool).to_string());
                }
                rec.insert(k, json!(vals));
            }
            Value::Object(rec)
        };
        table_cases.push(json!({
            "enabled": enabled,
            "custom": Value::Object(custom),
            "custom_first": table_rng.bool(),
            "override_only": table_rng.bool(),
            "recent": recent,
        }));
    }
    let parse_raws = [
        "", "   ", "{}", "[]", "null", "123", "{\"a\":[\"x\",\"é\"]}",
        "{\"a\":[\"x\",\"\"]}", "{\"\":[\"x\"]}", "{\"a\":\"b\"}",
        "{\"a\":[\"★\",\"★\",\"😀\"]}", "not json", "{\"a\":[\"x\"],\"b\":[\"y\"]}",
    ];
    let parse_cases: Vec<Value> = (0..80)
        .map(|i| json!(parse_raws[i % parse_raws.len()]))
        .collect();
    let py_table = python_ref(&json!([
        {"kind": "table", "catalog": Value::Object(catalog_json), "cases": table_cases},
        {"kind": "parse_custom", "cases": parse_cases},
    ]));
    let py_tbl = py_table[0].as_array().unwrap();
    for (i, c) in table_cases.iter().enumerate() {
        let enabled: Vec<String> = serde_json::from_value(c["enabled"].clone()).unwrap();
        let custom = raw_table_from_json(&c["custom"]);
        let cf = c["custom_first"].as_bool().unwrap();
        let oo = c["override_only"].as_bool().unwrap();
        let recent = if c["recent"].is_null() {
            None
        } else {
            Some(raw_table_from_json(&c["recent"]))
        };
        let base = compile_table(&catalog, &enabled, &custom, cf, oo, None);
        let base_before = table_to_json(&base);
        let applied = apply_recent_picks(&base, recent.as_ref());
        let compiled = compile_table(&catalog, &enabled, &custom, cf, oo, recent.as_ref());
        let got = json!({
            "compiled": table_to_json(&compiled),
            "applied": table_to_json(&applied),
            "base_unmutated": table_to_json(&base) == base_before,
        });
        assert_eq!(got, py_tbl[i], "table case {i} {c}");
    }
    // parse_custom_table parity: extend parity_ref handles kind; re-request simple batch
    let py_parse = python_ref(&json!([{"kind": "parse_custom", "cases": parse_cases}]));
    for (i, raw) in parse_cases.iter().enumerate() {
        let raw_s = raw.as_str().unwrap();
        let got_val = serde_json::to_value(parse_custom_table(raw_s)).unwrap();
        assert_eq!(got_val, py_parse[0][i], "parse custom case {raw_s}");
    }

    // --- HoldMachine randomized event streams ---
    let scenarios = generate_machine_scenarios(&mut rng, 120);
    let py_machine = python_ref(&json!([
        {"kind": "machine", "scenarios": scenarios}
    ]));
    let py_results = py_machine[0].as_array().unwrap();
    let non_empty = py_results.iter().any(|sc| {
        sc.as_array().unwrap().iter().any(|op| {
            op["actions"]
                .as_array()
                .map(|a| !a.is_empty())
                .unwrap_or(false)
        })
    });
    assert!(non_empty, "randomized machine scenarios produced no actions");
    for (i, sc) in scenarios.iter().enumerate() {
        let got = replay_machine_scenario(sc);
        assert_eq!(Value::Array(got), py_results[i], "machine scenario {i}");
    }
}
