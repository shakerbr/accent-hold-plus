//! Pure Rust port of ibus/holdcore.py + table compilation helpers.
//! Zero external state: everything here is deterministic and unit-testable.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

pub const MAX_DIGIT_LABELS: i32 = 9;
pub const IDLE: &str = "idle";
pub const ARMED: &str = "armed";
pub const OPEN: &str = "open";

pub const DIGIT_ROW_FIRST: u32 = 2;
pub const DIGIT_ROW_LAST: u32 = 10;

pub type RawTable = HashMap<String, Vec<String>>;
pub type Table = HashMap<String, Rc<Vec<String>>>;
pub type Catalog = HashMap<String, RawTable>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Idle,
    Armed,
    Open,
}

impl State {
    pub fn as_str(self) -> &'static str {
        match self {
            State::Idle => IDLE,
            State::Armed => ARMED,
            State::Open => OPEN,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Options {
    pub enabled: bool,
    pub paused: bool,
    pub activation_mode: String,
    pub hold_ms: i32,
    pub space_min_hold_ms: i32,
    pub space_max_hold_ms: i32,
    pub space_when_open: String,
    pub pick_mode: String,
    pub shift_case_toggle: bool,
    pub use_number_keys: bool,
    pub wrap_navigation: bool,
    pub page_size: i32,
    pub terminal_commit_delay_ms: i32,
    pub layout_mode: String,
    pub layouts: Vec<String>,
}

impl Options {
    /// Defaults match holdcore.py's `_opt(key, default)` fallbacks.
    pub fn core_defaults() -> Self {
        Options {
            enabled: true,
            paused: false,
            activation_mode: "hold".into(),
            hold_ms: 320,
            space_min_hold_ms: 180,
            space_max_hold_ms: 480,
            space_when_open: "dismiss".into(),
            pick_mode: "stay".into(),
            shift_case_toggle: true,
            use_number_keys: true,
            wrap_navigation: true,
            page_size: MAX_DIGIT_LABELS,
            terminal_commit_delay_ms: 70,
            layout_mode: "enabled".into(),
            layouts: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeyEvent {
    pub keyval: u32,
    pub keycode: u32,
    pub state: u32,
    pub char: String,
    pub release: bool,
    pub shortcut: bool,
    pub modifier: bool,
    pub shift_key: bool,
    pub name: String,
    pub keypad_digit: i32,
}

impl Default for KeyEvent {
    fn default() -> Self {
        KeyEvent {
            keyval: 0,
            keycode: 0,
            state: 0,
            char: String::new(),
            release: false,
            shortcut: false,
            modifier: false,
            shift_key: false,
            name: String::new(),
            keypad_digit: -1,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Payload {
    pub base: Option<String>,
    pub candidates: Vec<String>,
    pub index: i32,
    #[serde(rename = "pageSize")]
    pub page_size: i32,
    #[serde(rename = "hasAltCase")]
    pub has_alt_case: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    Track(KeyEvent),
    Arm(KeyEvent),
    Disarm,
    Release(KeyEvent),
    Show(Payload),
    Move(i32),
    Hide,
    Replace { base: String, text: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SurroundingSnapshot {
    pub supported: bool,
    pub text: Option<String>,
    pub cursor: i32,
    pub anchor: i32,
}

impl SurroundingSnapshot {
    pub fn unsupported() -> Self {
        SurroundingSnapshot {
            supported: false,
            text: None,
            cursor: -1,
            anchor: -1,
        }
    }
}

pub fn normalize_page_size(size: i32) -> i32 {
    if size <= 0 {
        0
    } else {
        size.max(5).min(60)
    }
}

pub fn effective_page_size(page_size: i32, total_count: i32) -> i32 {
    let norm = normalize_page_size(page_size);
    if norm == 0 {
        total_count.max(1)
    } else {
        norm
    }
}

pub fn uses_hold_timer(mode: &str) -> bool {
    mode == "hold" || mode == "hold-or-space"
}

pub fn uses_space_trigger(mode: &str) -> bool {
    mode == "space" || mode == "space-or-arrows" || mode == "hold-or-space"
}

pub fn uses_arrow_trigger(mode: &str) -> bool {
    mode == "arrows" || mode == "space-or-arrows"
}

pub fn alternate_case_char(ch: Option<&str>) -> Option<String> {
    let ch = ch?;
    let mut chars = ch.chars();
    let c = chars.next()?;
    if chars.next().is_some() {
        return None;
    }
    let low: String = c.to_lowercase().collect();
    let up: String = c.to_uppercase().collect();
    if low == up {
        return None;
    }
    if ch == low {
        Some(up)
    } else {
        Some(low)
    }
}

fn single_char(s: &str) -> Option<char> {
    let mut it = s.chars();
    let c = it.next()?;
    if it.next().is_some() {
        None
    } else {
        Some(c)
    }
}

pub fn surrounding_info(
    text: Option<&str>,
    cursor: i32,
    anchor: i32,
    base: &str,
) -> (i32, bool) {
    let Some(text) = text else {
        return (-1, false);
    };
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len() as i32;
    if cursor < 0 || anchor < 0 || cursor > len || anchor > len {
        return (-1, false);
    }
    let has_selection = cursor != anchor;
    let pos = cursor.min(anchor) as usize;
    let mut n = 0i32;
    if let Some(base_ch) = single_char(base) {
        while n < pos as i32 && chars[pos - 1 - n as usize] == base_ch {
            n += 1;
        }
    }
    (n, has_selection)
}

pub fn surrounding_run(text: Option<&str>, cursor: i32, anchor: i32, base: &str) -> i32 {
    let Some(text) = text else {
        return -1;
    };
    if cursor != anchor {
        return -1;
    }
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len() as i32;
    if cursor < 0 || cursor > len {
        return -1;
    }
    let mut n = 0i32;
    if let Some(base_ch) = single_char(base) {
        let cur = cursor as usize;
        while n < cursor && chars[cur - 1 - n as usize] == base_ch {
            n += 1;
        }
    }
    n
}

pub fn plan_replacement(
    before: Option<&SurroundingSnapshot>,
    now: Option<&SurroundingSnapshot>,
    base: &str,
) -> (&'static str, i32) {
    let Some(now) = now else {
        return ("backspace", 1);
    };
    if !now.supported || now.text.is_none() {
        return ("backspace", 1);
    }
    let now_text = now.text.as_deref().unwrap_or("");
    let (now_run, now_has_sel) = surrounding_info(Some(now_text), now.cursor, now.anchor, base);
    if now_run < 0 {
        return ("backspace", 1);
    }

    let has_before = matches!(before, Some(b) if b.supported && b.text.is_some());
    let (before_text, before_cursor, before_anchor) = if has_before {
        let b = before.unwrap();
        (b.text.as_deref(), b.cursor, b.anchor)
    } else {
        (None, -1, -1)
    };
    let unchanged = has_before
        && before_text == Some(now_text)
        && before_cursor == now.cursor
        && before_anchor == now.anchor;

    if now_has_sel {
        if now_run > 0 && !unchanged {
            return ("backspace", 2);
        }
        return ("sentinel_delete", 2);
    }
    if unchanged {
        return ("sentinel_delete", 2);
    }
    if has_before && before_cursor == before_anchor {
        let before_run = surrounding_run(before_text, before_cursor, before_anchor, base);
        if before_run >= 0 && now_run > before_run {
            return ("delete_surrounding", now_run - before_run);
        }
        return ("sentinel_delete", 2);
    }
    if now_run >= 1 {
        return ("delete_surrounding", 1);
    }
    ("sentinel_delete", 2)
}

pub fn deletable_count(before: i32, now: i32) -> i32 {
    if now < 1 {
        return 0;
    }
    if before < 0 {
        return 1;
    }
    if now > before {
        now - before
    } else {
        0
    }
}

// ---------------------------------------------------------------------------
// Table parsing / compilation / recently-used ordering (matches holdcore.py)
// ---------------------------------------------------------------------------

pub fn parse_custom_table(raw: &str) -> RawTable {
    let mut out = RawTable::new();
    if raw.trim().is_empty() {
        return out;
    }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return out;
    };
    let serde_json::Value::Object(map) = value else {
        return out;
    };
    for (k, vals) in map {
        if k.is_empty() {
            continue;
        }
        let serde_json::Value::Array(arr) = vals else {
            continue;
        };
        let mut list = Vec::with_capacity(arr.len());
        let mut ok = true;
        for v in arr {
            match v {
                serde_json::Value::String(s) if !s.is_empty() => list.push(s),
                _ => {
                    ok = false;
                    break;
                }
            }
        }
        if ok {
            out.insert(k, list);
        }
    }
    out
}

fn merge_into(
    out: &mut RawTable,
    seen_map: &mut HashMap<String, HashSet<String>>,
    extra: &RawTable,
) {
    for (k, vals) in extra {
        if let Some(bucket) = out.get_mut(k) {
            let seen = seen_map.get_mut(k).unwrap();
            for v in vals {
                if seen.insert(v.clone()) {
                    bucket.push(v.clone());
                }
            }
        } else {
            let mut dedup = Vec::with_capacity(vals.len());
            let mut seen = HashSet::new();
            for v in vals {
                if seen.insert(v.clone()) {
                    dedup.push(v.clone());
                }
            }
            out.insert(k.clone(), dedup);
            seen_map.insert(k.clone(), seen);
        }
    }
}

fn promote_list(lst: &[String], recents: &[String]) -> Option<Vec<String>> {
    if lst.is_empty() || recents.is_empty() {
        return None;
    }
    let mut seen = HashSet::new();
    let mut promoted = Vec::new();
    for v in recents {
        if seen.insert(v) && lst.contains(v) {
            promoted.push(v.clone());
        }
    }
    if promoted.is_empty() {
        return None;
    }
    let pset: HashSet<&String> = promoted.iter().collect();
    let mut out = promoted.clone();
    for v in lst {
        if !pset.contains(v) {
            out.push(v.clone());
        }
    }
    Some(out)
}

fn apply_recent_picks_raw_in_place(out: &mut RawTable, recent_picks: Option<&RawTable>) {
    let Some(recent) = recent_picks else {
        return;
    };
    if recent.is_empty() {
        return;
    }
    let keys: Vec<String> = recent.keys().cloned().collect();
    for k in keys {
        let recents = &recent[&k];
        let promoted = out
            .get(&k)
            .and_then(|lst| promote_list(lst, recents));
        if let Some(new_list) = promoted {
            out.insert(k, new_list);
        }
    }
}

pub fn compile_table(
    catalog: &Catalog,
    enabled_sets: &[String],
    custom_table: &RawTable,
    custom_first: bool,
    override_only: bool,
    recent_picks: Option<&RawTable>,
) -> Table {
    let mut out = RawTable::new();
    let mut seen_map: HashMap<String, HashSet<String>> = HashMap::new();
    if override_only {
        merge_into(&mut out, &mut seen_map, custom_table);
    } else {
        if custom_first && !custom_table.is_empty() {
            merge_into(&mut out, &mut seen_map, custom_table);
        }
        let mut seen_sets = HashSet::new();
        for sid in enabled_sets {
            if !seen_sets.insert(sid) {
                continue;
            }
            if let Some(entry) = catalog.get(sid) {
                merge_into(&mut out, &mut seen_map, entry);
            }
        }
        if !custom_first && !custom_table.is_empty() {
            merge_into(&mut out, &mut seen_map, custom_table);
        }
    }
    apply_recent_picks_raw_in_place(&mut out, recent_picks);
    out.into_iter().map(|(k, v)| (k, Rc::new(v))).collect()
}

pub fn apply_recent_picks(table: &Table, recent_picks: Option<&RawTable>) -> Table {
    let mut out = table.clone();
    let Some(recent) = recent_picks else {
        return out;
    };
    if recent.is_empty() {
        return out;
    }
    for (k, recents) in recent {
        let Some(lst) = table.get(k) else {
            continue;
        };
        if lst.is_empty() || recents.is_empty() {
            continue;
        }
        if let Some(new_list) = promote_list(lst, recents) {
            out.insert(k.clone(), Rc::new(new_list));
        }
    }
    out
}

// ---------------------------------------------------------------------------
// HoldMachine
// ---------------------------------------------------------------------------

const NAV_PREV: &[&str] = &["Left", "Up", "KP_Left", "KP_Up", "ISO_Left_Tab"];
const NAV_NEXT: &[&str] = &["Right", "Down", "KP_Right", "KP_Down", "Tab"];
const TRIGGER_PREV: &[&str] = &["Left", "KP_Left"];
const TRIGGER_NEXT: &[&str] = &["Right", "KP_Right"];
const NAV_PAGE_PREV: &[&str] = &["Page_Up", "KP_Page_Up"];
const NAV_PAGE_NEXT: &[&str] = &["Page_Down", "KP_Page_Down"];
const NAV_CONFIRM: &[&str] = &["Return", "KP_Enter"];
const NAV_CANCEL: &[&str] = &["Escape"];

fn contains(list: &[&str], value: &str) -> bool {
    list.iter().any(|v| *v == value)
}

fn digit_index(key: &KeyEvent) -> i32 {
    if key.keycode >= DIGIT_ROW_FIRST && key.keycode <= DIGIT_ROW_LAST {
        (key.keycode - DIGIT_ROW_FIRST) as i32
    } else {
        key.keypad_digit
    }
}

#[derive(Clone, Debug)]
pub struct HoldMachine {
    swallowed: HashSet<u32>,
    pub state: State,
    pub base: Option<String>,
    pub original_base: Option<String>,
    pub held: Option<u32>,
    pub held_key: Option<KeyEvent>,
    pub armed_at: i64,
    pub released: bool,
    shift_tap_pending: bool,
    pub candidates: Vec<String>,
    pub page_size: i32,
    pub index: i32,
}

impl Default for HoldMachine {
    fn default() -> Self {
        Self::new()
    }
}

impl HoldMachine {
    pub fn new() -> Self {
        let mut m = HoldMachine {
            swallowed: HashSet::new(),
            state: State::Idle,
            base: None,
            original_base: None,
            held: None,
            held_key: None,
            armed_at: 0,
            released: false,
            shift_tap_pending: false,
            candidates: Vec::new(),
            page_size: MAX_DIGIT_LABELS,
            index: 0,
        };
        m.to_idle();
        m
    }

    pub fn swallowed_is_empty(&self) -> bool {
        self.swallowed.is_empty()
    }

    fn to_idle(&mut self) {
        self.state = State::Idle;
        self.base = None;
        self.original_base = None;
        self.held = None;
        self.held_key = None;
        self.armed_at = 0;
        self.released = false;
        self.shift_tap_pending = false;
        self.candidates.clear();
        self.page_size = MAX_DIGIT_LABELS;
        self.index = 0;
    }

    fn has_alt_case(base: &str, table: &Table) -> bool {
        match alternate_case_char(Some(base)) {
            Some(alt) => table.get(&alt).map(|v| !v.is_empty()).unwrap_or(false),
            None => false,
        }
    }

    fn payload(&self, table: &Table) -> Payload {
        Payload {
            base: self.base.clone(),
            candidates: self.candidates.clone(),
            index: self.index,
            page_size: self.page_size,
            has_alt_case: Self::has_alt_case(self.base.as_deref().unwrap_or(""), table),
        }
    }

    pub fn key(
        &mut self,
        key: &KeyEvent,
        now_ms: i64,
        table: &Table,
        opts: &Options,
    ) -> (bool, Vec<Action>) {
        if self.swallowed.contains(&key.keycode) {
            if key.release {
                self.swallowed.remove(&key.keycode);
            }
            return (true, Vec::new());
        }

        let prev_held = self.held;
        let (consumed, actions) = match self.state {
            State::Open => self.key_open(key, table, opts),
            State::Armed => self.key_armed(key, now_ms, table, opts),
            State::Idle => self.key_idle(key, now_ms, table, opts),
        };

        if consumed
            && !key.release
            && Some(key.keycode) != prev_held
            && Some(key.keycode) != self.held
        {
            self.swallowed.insert(key.keycode);
        }
        (consumed, actions)
    }

    pub fn hold_elapsed(&mut self, table: &Table, opts: &Options) -> Vec<Action> {
        if self.state != State::Armed || !uses_hold_timer(&opts.activation_mode) {
            return Vec::new();
        }
        let idx = if opts.pick_mode == "release" { -1 } else { 0 };
        self.open_from_armed(idx, table, opts)
    }

    fn open_from_armed(
        &mut self,
        initial_index: i32,
        table: &Table,
        opts: &Options,
    ) -> Vec<Action> {
        let variants = match self.base.as_deref().and_then(|b| table.get(b)) {
            Some(v) if !v.is_empty() => v,
            _ => {
                self.to_idle();
                return Vec::new();
            }
        };
        self.state = State::Open;
        self.candidates = (**variants).clone();
        self.page_size = normalize_page_size(opts.page_size);
        self.index = initial_index.min(self.candidates.len() as i32 - 1);
        self.shift_tap_pending = false;
        let mut actions = Vec::with_capacity(2);
        if let Some(held_key) = self.held_key.clone() {
            actions.push(Action::Release(held_key));
        }
        let payload = self.payload(table);
        actions.push(Action::Show(payload));
        actions
    }

    pub fn candidate_clicked(&mut self, index: i32, _table: &Table, _opts: &Options) -> Vec<Action> {
        if self.state != State::Open || index < 0 || index >= self.candidates.len() as i32 {
            return Vec::new();
        }
        self.choose(index)
    }

    pub fn step_page(&mut self, delta: i32, table: &Table, opts: &Options) -> Vec<Action> {
        if self.state != State::Open {
            return Vec::new();
        }
        let _ = (table, opts);
        let total = self.candidates.len() as i32;
        let size = effective_page_size(self.page_size, total);
        if total <= size {
            return Vec::new();
        }
        let pages = (total + size - 1) / size;
        let cur_page = if self.index >= 0 { self.index / size } else { 0 };
        let next_page = (cur_page + delta).rem_euclid(pages);
        self.index = (next_page * size).min(total - 1);
        vec![Action::Move(self.index)]
    }

    pub fn toggle_case(&mut self, table: &Table, opts: &Options) -> Vec<Action> {
        if self.state != State::Open {
            return Vec::new();
        }
        let _ = opts;
        let Some(alt) = alternate_case_char(self.base.as_deref()) else {
            return Vec::new();
        };
        let Some(variants) = table.get(&alt) else {
            return Vec::new();
        };
        if variants.is_empty() {
            return Vec::new();
        }
        self.base = Some(alt);
        self.candidates = (**variants).clone();
        self.index = if self.index < 0 {
            -1
        } else {
            self.index.min(self.candidates.len() as i32 - 1)
        };
        let payload = self.payload(table);
        vec![Action::Show(payload)]
    }

    pub fn cancel(&mut self) -> Vec<Action> {
        let mut actions = Vec::new();
        if self.state == State::Open {
            actions.push(Action::Hide);
        } else if self.state == State::Armed {
            actions.push(Action::Disarm);
        }
        self.to_idle();
        self.swallowed.clear();
        actions
    }

    fn key_idle(
        &mut self,
        key: &KeyEvent,
        now_ms: i64,
        table: &Table,
        opts: &Options,
    ) -> (bool, Vec<Action>) {
        let mapped = table
            .get(&key.char)
            .map(|variants| !variants.is_empty())
            .unwrap_or(false);
        if !key.release && !key.shortcut && mapped {
            self.state = State::Armed;
            self.base = Some(key.char.clone());
            self.original_base = Some(key.char.clone());
            self.held = Some(key.keycode);
            self.held_key = Some(key.clone());
            self.armed_at = now_ms;
            let action = if uses_hold_timer(&opts.activation_mode) {
                Action::Arm(key.clone())
            } else {
                Action::Track(key.clone())
            };
            return (false, vec![action]);
        }
        (false, Vec::new())
    }

    fn key_armed(
        &mut self,
        key: &KeyEvent,
        now_ms: i64,
        table: &Table,
        opts: &Options,
    ) -> (bool, Vec<Action>) {
        let mode = &opts.activation_mode;
        if Some(key.keycode) == self.held {
            if key.release {
                self.to_idle();
                return (false, vec![Action::Disarm]);
            }
            return (uses_hold_timer(mode), Vec::new());
        }

        let elapsed = now_ms - self.armed_at;
        let min_ms = opts.space_min_hold_ms.max(0);
        let max_ms = opts.space_max_hold_ms.max(0);
        let guard_ok = elapsed >= min_ms as i64
            && (max_ms == 0 || elapsed <= min_ms.max(max_ms) as i64);

        if !key.release && !key.shortcut && guard_ok {
            if key.name == "space" && uses_space_trigger(mode) {
                let actions = self.open_from_armed(0, table, opts);
                if !actions.is_empty() {
                    let mut out = Vec::with_capacity(actions.len() + 1);
                    out.push(Action::Disarm);
                    out.extend(actions);
                    return (true, out);
                }
            }
            if uses_arrow_trigger(mode)
                && (contains(TRIGGER_PREV, &key.name) || contains(TRIGGER_NEXT, &key.name))
            {
                let has_variants = self
                    .base
                    .as_deref()
                    .and_then(|b| table.get(b))
                    .map(|v| !v.is_empty())
                    .unwrap_or(false);
                if has_variants {
                    let start_idx = if contains(TRIGGER_PREV, &key.name) {
                        table
                            .get(self.base.as_deref().unwrap_or(""))
                            .map(|v| v.len() as i32 - 1)
                            .unwrap_or(0)
                    } else {
                        0
                    };
                    let actions = self.open_from_armed(start_idx, table, opts);
                    if !actions.is_empty() {
                        let mut out = Vec::with_capacity(actions.len() + 1);
                        out.push(Action::Disarm);
                        out.extend(actions);
                        return (true, out);
                    }
                }
            }
        }

        if key.release || key.modifier {
            return (false, Vec::new());
        }

        self.to_idle();
        let (consumed, mut actions) = self.key_idle(key, now_ms, table, opts);
        actions.insert(0, Action::Disarm);
        (consumed, actions)
    }

    fn key_open(&mut self, key: &KeyEvent, table: &Table, opts: &Options) -> (bool, Vec<Action>) {
        if key.shift_key && opts.shift_case_toggle {
            if !key.release {
                self.shift_tap_pending = true;
                return (false, Vec::new());
            }
            if self.shift_tap_pending {
                self.shift_tap_pending = false;
                let actions = self.toggle_case(table, opts);
                if !actions.is_empty() {
                    return (false, actions);
                }
            }
            return (false, Vec::new());
        }

        if !key.release {
            self.shift_tap_pending = false;
        }

        if Some(key.keycode) == self.held {
            if key.release {
                self.released = true;
                if opts.pick_mode == "release" {
                    if self.index >= 0 {
                        return (false, self.choose(self.index));
                    }
                    self.to_idle();
                    return (false, vec![Action::Hide]);
                }
                return (false, Vec::new());
            }
            if !self.released {
                return (true, Vec::new());
            }
            if opts.pick_mode == "same-key" && !key.shortcut {
                self.swallowed.insert(key.keycode);
                self.index = (self.index + 1) % self.candidates.len() as i32;
                return (true, vec![Action::Move(self.index)]);
            }
            return self.new_key(key, table, opts);
        }

        if key.release || key.modifier {
            return (false, Vec::new());
        }

        let digit = digit_index(key);
        if digit >= 0 && !key.shortcut && opts.use_number_keys {
            let size = effective_page_size(self.page_size, self.candidates.len() as i32);
            let page_start = if self.index >= 0 {
                (self.index / size) * size
            } else {
                0
            };
            if digit < size
                && digit < MAX_DIGIT_LABELS
                && page_start + digit < self.candidates.len() as i32
            {
                return (true, self.choose(page_start + digit));
            }
            return (true, Vec::new());
        }

        if contains(NAV_PAGE_PREV, &key.name) {
            return (true, self.step_page(-1, table, opts));
        }
        if contains(NAV_PAGE_NEXT, &key.name) {
            return (true, self.step_page(1, table, opts));
        }

        if contains(NAV_PREV, &key.name) || contains(NAV_NEXT, &key.name) {
            let n = self.candidates.len() as i32;
            let step = if contains(NAV_PREV, &key.name) { -1 } else { 1 };
            if opts.wrap_navigation {
                self.index = if self.index < 0 && step < 0 {
                    n - 1
                } else {
                    (self.index + step).rem_euclid(n)
                };
            } else {
                let start = if self.index < 0 {
                    if step < 0 { n - 1 } else { 0 }
                } else {
                    self.index + step
                };
                self.index = start.max(0).min(n - 1);
            }
            return (true, vec![Action::Move(self.index)]);
        }

        if key.name == "space" && !key.shortcut {
            let sp = &opts.space_when_open;
            if sp == "cycle" || uses_space_trigger(&opts.activation_mode) {
                self.index = (self.index + 1) % self.candidates.len() as i32;
                return (true, vec![Action::Move(self.index)]);
            }
            if sp == "confirm" && self.index >= 0 {
                return (true, self.choose(self.index));
            }
            return self.dismiss_open(false);
        }

        if contains(NAV_CONFIRM, &key.name) && self.index >= 0 {
            return (true, self.choose(self.index));
        }
        if contains(NAV_CONFIRM, &key.name) {
            return self.dismiss_open(false);
        }
        if contains(NAV_CANCEL, &key.name) {
            return self.dismiss_open(true);
        }

        self.new_key(key, table, opts)
    }

    fn dismiss_open(&mut self, consume: bool) -> (bool, Vec<Action>) {
        self.to_idle();
        (consume, vec![Action::Hide])
    }

    fn new_key(&mut self, key: &KeyEvent, table: &Table, opts: &Options) -> (bool, Vec<Action>) {
        self.to_idle();
        let (consumed, mut actions) = self.key_idle(key, 0, table, opts);
        actions.insert(0, Action::Hide);
        (consumed, actions)
    }

    fn choose(&mut self, index: i32) -> Vec<Action> {
        let base = self
            .original_base
            .clone()
            .or_else(|| self.base.clone())
            .unwrap_or_default();
        let text = self.candidates[index as usize].clone();
        self.to_idle();
        vec![Action::Hide, Action::Replace { base, text }]
    }
}

// ---------------------------------------------------------------------------
// Unit tests mirroring ibus/test_holdcore.py + local table/replacement tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> Table {
        let raw: RawTable = serde_json::from_str(
            r#"{
                "a":["ä","à","â","á","ã","æ","ȧ","ǽ","∀","ᵃ","ₐ","∧"],
                "A":["Ä","À","Â","Á","Ã","Æ"],
                "e":["é","è","ê","ë"]
            }"#,
        )
        .unwrap();
        raw.into_iter().map(|(k, v)| (k, Rc::new(v))).collect()
    }

    fn raw_table() -> RawTable {
        table()
            .into_iter()
            .map(|(k, v)| (k, (*v).clone()))
            .collect()
    }

    fn key_a(extra: KeyEvent) -> KeyEvent {
        KeyEvent {
            keyval: 0x61,
            keycode: 30,
            char: "a".into(),
            ..extra
        }
    }

    fn key_a_down() -> KeyEvent {
        key_a(KeyEvent::default())
    }

    fn key_space() -> KeyEvent {
        KeyEvent {
            keyval: 0x20,
            keycode: 57,
            name: "space".into(),
            ..Default::default()
        }
    }

    fn key_left() -> KeyEvent {
        KeyEvent {
            keyval: 0xFF51,
            keycode: 105,
            name: "Left".into(),
            ..Default::default()
        }
    }

    fn key_right() -> KeyEvent {
        KeyEvent {
            keyval: 0xFF53,
            keycode: 106,
            name: "Right".into(),
            ..Default::default()
        }
    }

    #[test]
    fn test_arrow_right_trigger() {
        let t = table();
        let mut opts = Options::core_defaults();
        opts.activation_mode = "arrows".into();
        opts.pick_mode = "release".into();
        opts.space_min_hold_ms = 50;
        let mut m = HoldMachine::new();
        m.key(&key_a_down(), 2000, &t, &opts);
        let (_, actions) = m.key(&key_right(), 2100, &t, &opts);
        assert!(actions
            .iter()
            .any(|a| matches!(a, Action::Show(Payload { index: 0, .. }))));
    }

    fn key_shift(extra: KeyEvent) -> KeyEvent {
        KeyEvent {
            keyval: 0xFFE1,
            keycode: 42,
            modifier: true,
            shift_key: true,
            ..extra
        }
    }

    fn key_digit(d: u32) -> KeyEvent {
        KeyEvent {
            keyval: 0x30 + d,
            keycode: 1 + d,
            char: d.to_string(),
            ..Default::default()
        }
    }

    fn key_enter() -> KeyEvent {
        KeyEvent {
            keyval: 0xFF0D,
            keycode: 28,
            name: "Return".into(),
            ..Default::default()
        }
    }

    trait ReleaseExt {
        fn release(self) -> Self;
    }
    impl ReleaseExt for KeyEvent {
        fn release(mut self) -> Self {
            self.release = true;
            self
        }
    }

    #[test]
    fn test_quick_tap() {
        let t = table();
        let mut m = HoldMachine::new();
        let opts = Options::core_defaults();
        let (consumed, actions) = m.key(&key_a_down(), 0, &t, &opts);
        assert!(!consumed && matches!(actions[0], Action::Arm(_)));
        let (consumed, actions) = m.key(
            &key_a(KeyEvent {
                release: true,
                ..Default::default()
            }),
            40,
            &t,
            &opts,
        );
        assert!(!consumed && actions == vec![Action::Disarm]);
    }

    #[test]
    fn test_space_trigger_and_cycle() {
        let t = table();
        let mut opts = Options::core_defaults();
        opts.activation_mode = "space".into();
        opts.pick_mode = "release".into();
        opts.space_min_hold_ms = 90;
        let mut m = HoldMachine::new();
        let (_, actions) = m.key(&key_a_down(), 1000, &t, &opts);
        assert!(matches!(actions[0], Action::Track(_)));
        assert!(m.hold_elapsed(&t, &opts).is_empty());
        let (consumed, _) = m.key(&key_space(), 1040, &t, &opts);
        assert!(!consumed && m.state == State::Idle);
        m.key(&key_a_down(), 2000, &t, &opts);
        let (consumed, actions) = m.key(&key_space(), 2120, &t, &opts);
        assert!(consumed && actions.iter().any(|a| matches!(a, Action::Show(_))));
        assert!(m.key(&key_space().release(), 2150, &t, &opts).0);
        let (_, actions) = m.key(&key_space(), 2180, &t, &opts);
        assert_eq!(actions, vec![Action::Move(1)]);
        m.key(&key_space().release(), 2200, &t, &opts);
        let (_, actions) = m.key(
            &key_a(KeyEvent {
                release: true,
                ..Default::default()
            }),
            2250,
            &t,
            &opts,
        );
        assert_eq!(
            actions,
            vec![
                Action::Hide,
                Action::Replace {
                    base: "a".into(),
                    text: "à".into()
                }
            ]
        );
    }

    #[test]
    fn test_arrow_trigger() {
        let t = table();
        let mut opts = Options::core_defaults();
        opts.activation_mode = "arrows".into();
        opts.pick_mode = "release".into();
        opts.space_min_hold_ms = 50;
        let mut m = HoldMachine::new();
        m.key(&key_a_down(), 1000, &t, &opts);
        let (_, actions) = m.key(&key_left(), 1100, &t, &opts);
        assert!(actions.iter().any(|a| matches!(
            a,
            Action::Show(Payload { index: 11, .. })
        )));
    }

    #[test]
    fn test_shift_case_toggle_and_all_mode() {
        let t = table();
        let mut opts = Options::core_defaults();
        opts.page_size = 0;
        opts.shift_case_toggle = true;
        let mut m = HoldMachine::new();
        assert_eq!(effective_page_size(0, 12), 12);
        m.key(&key_a_down(), 0, &t, &opts);
        m.hold_elapsed(&t, &opts);
        m.key(
            &key_a(KeyEvent {
                release: true,
                ..Default::default()
            }),
            350,
            &t,
            &opts,
        );
        m.key(&key_shift(KeyEvent::default()), 400, &t, &opts);
        let (_, actions) = m.key(&key_shift(KeyEvent { release: true, ..Default::default() }), 410, &t, &opts);
        match &actions[0] {
            Action::Show(p) => assert_eq!(p.base.as_deref(), Some("A")),
            _ => panic!("expected show"),
        }
        let (_, actions) = m.key(&key_enter(), 500, &t, &opts);
        assert_eq!(
            actions,
            vec![
                Action::Hide,
                Action::Replace {
                    base: "a".into(),
                    text: "Ä".into()
                }
            ]
        );
    }

    #[test]
    fn test_number_keys_disabled_and_wrap_false() {
        let t = table();
        let mut opts = Options::core_defaults();
        opts.use_number_keys = false;
        opts.wrap_navigation = false;
        let mut m = HoldMachine::new();
        m.key(&key_a_down(), 0, &t, &opts);
        m.hold_elapsed(&t, &opts);
        m.key(
            &key_a(KeyEvent {
                release: true,
                ..Default::default()
            }),
            350,
            &t,
            &opts,
        );
        let (_, actions) = m.key(&key_left(), 400, &t, &opts);
        assert_eq!(actions, vec![Action::Move(0)]);
        let (consumed, actions) = m.key(&key_digit(2), 500, &t, &opts);
        assert!(!consumed && matches!(actions[0], Action::Hide));
    }

    #[test]
    fn test_surrounding_helpers() {
        assert_eq!(surrounding_run(Some("heee"), 4, 4, "e"), 3);
        assert_eq!(surrounding_run(Some("heee"), 2, 4, "e"), -1);
        assert_eq!(surrounding_run(Some("مرحبااا"), 7, 7, "ا"), 3);
        assert_eq!(surrounding_info(Some("docker"), 1, 6, "d"), (1, true));
        assert_eq!(surrounding_info(Some("docker"), 6, 1, "d"), (1, true));
        assert_eq!(surrounding_info(Some("docker"), 1, 1, "d"), (1, false));
        assert_eq!(surrounding_info(Some("docker"), 0, 6, "d"), (0, true));
        assert_eq!(deletable_count(1, 3), 2);
        assert_eq!(deletable_count(-1, 2), 1);
    }

    #[test]
    fn test_arabic_hold_no_alt_case() {
        let raw: RawTable = serde_json::from_str(r#"{"ا":["أ","إ","آ","ٱ"],"ر":["ڕ"]}"#).unwrap();
        let t: Table = raw.into_iter().map(|(k, v)| (k, Rc::new(v))).collect();
        let opts = Options::core_defaults();
        let mut m = HoldMachine::new();
        let ev = KeyEvent {
            keyval: 0x05C7,
            keycode: 35,
            char: "ا".into(),
            ..Default::default()
        };
        let (_, actions) = m.key(&ev, 0, &t, &opts);
        assert!(matches!(actions[0], Action::Arm(_)));
        let shown = m
            .hold_elapsed(&t, &opts)
            .into_iter()
            .find_map(|a| match a {
                Action::Show(p) => Some(p),
                _ => None,
            })
            .unwrap();
        assert!(!shown.has_alt_case);
        assert_eq!(shown.candidates[0], "أ");
        m.key(
            &KeyEvent {
                release: true,
                ..ev
            },
            350,
            &t,
            &opts,
        );
        let (_, pick) = m.key(&key_enter(), 400, &t, &opts);
        assert_eq!(
            pick,
            vec![
                Action::Hide,
                Action::Replace {
                    base: "ا".into(),
                    text: "أ".into()
                }
            ]
        );
    }

    fn snap(text: Option<&str>, cursor: i32, anchor: Option<i32>, supported: bool) -> SurroundingSnapshot {
        SurroundingSnapshot {
            supported,
            text: text.map(|s| s.to_string()),
            cursor,
            anchor: anchor.unwrap_or(cursor),
        }
    }

    #[test]
    fn test_plan_replacement() {
        assert_eq!(
            plan_replacement(Some(&snap(Some(""), 0, None, true)), Some(&snap(Some("e"), 1, None, true)), "e"),
            ("delete_surrounding", 1)
        );
        assert_eq!(
            plan_replacement(Some(&snap(Some("be"), 2, None, true)), Some(&snap(Some("bee"), 3, None, true)), "e"),
            ("delete_surrounding", 1)
        );
        assert_eq!(
            plan_replacement(Some(&snap(Some(""), 0, None, true)), Some(&snap(Some("eee"), 3, None, true)), "e"),
            ("delete_surrounding", 3)
        );
        assert_eq!(
            plan_replacement(Some(&snap(Some(""), 0, None, true)), Some(&snap(Some("docker"), 1, Some(6), true)), "d"),
            ("backspace", 2)
        );
        assert_eq!(
            plan_replacement(Some(&snap(Some(""), 0, None, true)), Some(&snap(Some("docker"), 6, Some(1), true)), "d"),
            ("backspace", 2)
        );
        assert_eq!(
            plan_replacement(Some(&snap(Some("docker"), 1, Some(6), true)), Some(&snap(Some("docker"), 1, Some(6), true)), "d"),
            ("sentinel_delete", 2)
        );
        assert_eq!(
            plan_replacement(Some(&snap(Some("hello"), 0, Some(5), true)), Some(&snap(Some("d"), 1, None, true)), "d"),
            ("delete_surrounding", 1)
        );
        assert_eq!(
            plan_replacement(Some(&snap(Some("hello"), 0, Some(5), true)), Some(&snap(Some("docker"), 1, Some(6), true)), "d"),
            ("backspace", 2)
        );
        assert_eq!(
            plan_replacement(Some(&snap(None, -1, Some(-1), false)), Some(&snap(None, -1, Some(-1), false)), "e"),
            ("backspace", 1)
        );
        assert_eq!(
            plan_replacement(Some(&snap(Some("docker/"), 7, None, true)), Some(&snap(Some("docker/"), 7, None, true)), "o"),
            ("sentinel_delete", 2)
        );
        assert_eq!(
            plan_replacement(Some(&snap(Some("مرحبا"), 5, None, true)), Some(&snap(Some("مرحباا"), 6, None, true)), "ا"),
            ("delete_surrounding", 1)
        );
        assert_eq!(
            plan_replacement(Some(&snap(Some(""), 0, None, true)), Some(&snap(Some("محمد"), 1, Some(4), true)), "م"),
            ("backspace", 2)
        );
    }

    #[test]
    fn test_rollover_guard_window() {
        let t = table();
        let mut opts = Options::core_defaults();
        opts.activation_mode = "space".into();
        opts.space_min_hold_ms = 100;
        opts.space_max_hold_ms = 500;
        let mut m = HoldMachine::new();
        m.key(&key_a_down(), 1000, &t, &opts);
        let (c, _) = m.key(&key_space(), 1050, &t, &opts);
        assert!(!c && m.state == State::Idle);
        m.key(&key_a_down(), 2000, &t, &opts);
        let (c, _) = m.key(&key_space(), 2600, &t, &opts);
        assert!(!c && m.state == State::Idle);
        m.key(&key_a_down(), 3000, &t, &opts);
        let (c, _) = m.key(&key_space(), 3250, &t, &opts);
        assert!(c && m.state == State::Open);
    }

    #[test]
    fn test_compile_and_recent_picks() {
        let catalog = Catalog::new();
        let custom: RawTable = serde_json::from_str(r#"{"a":["★","ä"],"e":["é"]}"#).unwrap();
        let recent: RawTable = serde_json::from_str(r#"{"a":["ä","✕"]}"#).unwrap();
        let out = compile_table(&catalog, &[], &custom, true, false, Some(&recent));
        assert_eq!(*out["a"], vec!["ä".to_string(), "★".to_string()]);
        assert_eq!(*out["e"], vec!["é".to_string()]);
        assert_eq!(parse_custom_table(r#"{"a":["x",""]}"#).len(), 0);
    }

    #[test]
    fn test_helper_defaults() {
        assert_eq!(raw_table().len(), 3);
        assert_eq!(normalize_page_size(0), 0);
        assert_eq!(normalize_page_size(3), 5);
        assert_eq!(normalize_page_size(99), 60);
        assert_eq!(effective_page_size(0, 0), 1);
        assert_eq!(uses_hold_timer("hold-or-space"), true);
        assert_eq!(uses_arrow_trigger("space"), false);
    }
}
