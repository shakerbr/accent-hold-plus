use crate::ffi::*;
use crate::holdcore::{
    apply_recent_picks, compile_table, parse_custom_table, plan_replacement, Action, Catalog,
    HoldMachine, KeyEvent, Options, Payload, RawTable, State, SurroundingSnapshot, Table,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::ffi::{c_char, c_int, c_uint, c_void, CStr, CString};
use std::fs;
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::OnceLock;

pub const VERSION: &str = "1.0.0";
pub const BUS_NAME: &str = "io.github.shakerbr.AccentHoldPlus";
pub const UNIVERSAL_ENGINE: &str = "accent-hold-plus:universal";
pub const EXT_UUID: &str = "accent-hold-plus@shakerbr";
pub const RELEASE_MASK: u32 = 1 << 30;
pub const BACKSPACE_KEYCODE: u32 = 14;
pub const IBUS_KEY_BACKSPACE: u32 = 0xFF08;
pub const SHORTCUT_MASK: u32 = 4 | 8 | 64 | 0x0400_0000; // CONTROL|MOD1|MOD4|SUPER
pub const CAPABILITE_SURROUNDING_TEXT: u32 = 32;
pub const INPUT_PURPOSE_PASSWORD: u32 = 8;
pub const INPUT_PURPOSE_PIN: u32 = 9;

const TABLE_KEYS: &[&str] = &[
    "enabled-sets",
    "custom-accents",
    "custom-first",
    "override-table-only",
    "sort-by-recent",
    "recent-picks",
];
const CONFIG_KEYS: &[&str] = &[
    "press-and-hold",
    "paused",
    "activation-mode",
    "hold-ms",
    "space-min-hold-ms",
    "space-max-hold-ms",
    "space-when-open",
    "pick-mode",
    "shift-case-toggle",
    "use-number-keys",
    "wrap-navigation",
    "page-size",
    "terminal-commit-delay-ms",
    "layout-mode",
    "layouts",
];

const MODIFIER_KEYS: &[&str] = &[
    "Shift_L", "Shift_R", "Control_L", "Control_R", "Alt_L", "Alt_R", "Meta_L", "Meta_R",
    "Super_L", "Super_R", "Hyper_L", "Hyper_R", "Caps_Lock", "Shift_Lock", "Num_Lock",
    "Scroll_Lock", "ISO_Level3_Shift", "ISO_Level5_Shift", "Mode_switch", "ISO_Next_Group",
    "ISO_Prev_Group", "Multi_key",
];
const SHIFT_KEYS: &[&str] = &["Shift_L", "Shift_R"];
const NAV_KEYS: &[&str] = &[
    "Left", "Up", "KP_Left", "KP_Up", "ISO_Left_Tab", "Right", "Down", "KP_Right", "KP_Down",
    "Tab", "Page_Up", "KP_Page_Up", "Page_Down", "KP_Page_Down", "Return", "KP_Enter", "space",
    "Escape", "BackSpace",
];

fn contains(list: &[&str], value: &str) -> bool {
    list.iter().any(|v| *v == value)
}

fn keypad_digit(name: &str) -> i32 {
    let b = name.as_bytes();
    if b.len() == 4 && b[0] == b'K' && b[1] == b'P' && b[2] == b'_' && (b'1'..=b'9').contains(&b[3])
    {
        (b[3] - b'1') as i32
    } else {
        -1
    }
}

unsafe fn cstr_to_string(ptr: *const c_char) -> String {
    if ptr.is_null() {
        String::new()
    } else {
        CStr::from_ptr(ptr).to_string_lossy().into_owned()
    }
}

fn log(msg: &str) {
    eprintln!("accent-hold-plus-ibus: {msg}");
}

fn user_data_dir() -> String {
    unsafe { cstr_to_string(g_get_user_data_dir()) }
}

fn ext_dir() -> String {
    format!("{}/gnome-shell/extensions/{}", user_data_dir(), EXT_UUID)
}

fn here_dir() -> String {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|p| p.to_string_lossy().into_owned()))
        .unwrap_or_else(|| ".".into())
}

fn debug_flag_path() -> String {
    format!("{}/accent-hold-plus/debug", user_data_dir())
}

fn debug_log_path() -> String {
    format!("{}/accent-hold-plus/debug.log", user_data_dir())
}

// ---------------------------------------------------------------------------
// GSettings schema loading & helpers
// ---------------------------------------------------------------------------

unsafe fn load_settings() -> *mut GSettings {
    let default = g_settings_schema_source_get_default();
    for dir in [
        format!("{}/schemas", ext_dir()),
        format!("{}/schemas", here_dir()),
    ] {
        if !Path::new(&dir).join("gschemas.compiled").exists() {
            continue;
        }
        let Ok(cdir) = CString::new(dir) else {
            continue;
        };
        let mut err: *mut GError = null_mut();
        let src = g_settings_schema_source_new_from_directory(
            cdir.as_ptr(),
            default,
            0,
            &mut err,
        );
        if src.is_null() {
            if !err.is_null() {
                g_error_free(err);
            }
            continue;
        }
        let schema = g_settings_schema_source_lookup(
            src,
            c"org.gnome.shell.extensions.accent-hold-plus".as_ptr(),
            0,
        );
        if !schema.is_null() {
            let settings = g_settings_new_full(schema, null_mut(), std::ptr::null());
            g_settings_schema_unref(schema);
            g_settings_schema_source_unref(src);
            if !settings.is_null() {
                return settings;
            }
        } else {
            g_settings_schema_source_unref(src);
        }
    }
    null_mut()
}

unsafe fn settings_bool(settings: *mut GSettings, key: &CStr) -> bool {
    g_settings_get_boolean(settings, key.as_ptr()) != 0
}

unsafe fn settings_int(settings: *mut GSettings, key: &CStr) -> i32 {
    g_settings_get_int(settings, key.as_ptr())
}

unsafe fn settings_string(settings: *mut GSettings, key: &CStr) -> String {
    let p = g_settings_get_string(settings, key.as_ptr());
    if p.is_null() {
        return String::new();
    }
    let s = cstr_to_string(p);
    g_free(p.cast());
    s
}

unsafe fn settings_strv(settings: *mut GSettings, key: &CStr) -> Vec<String> {
    let arr = g_settings_get_strv(settings, key.as_ptr());
    let mut out = Vec::new();
    if arr.is_null() {
        return out;
    }
    let mut i = 0isize;
    loop {
        let p = *arr.offset(i);
        if p.is_null() {
            break;
        }
        out.push(cstr_to_string(p));
        i += 1;
    }
    g_strfreev(arr);
    out
}

unsafe fn settings_set_string(settings: *mut GSettings, key: &CStr, value: &str) -> bool {
    let Ok(cv) = CString::new(value) else {
        return false;
    };
    g_settings_set_string(settings, key.as_ptr(), cv.as_ptr()) != 0
}

// ---------------------------------------------------------------------------
// Character catalog loading (filtered to needed sets) & legacy keysym map
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct SetEntry {
    id: String,
    table: RawTable,
}

fn load_character_sets(needed: Option<&HashSet<String>>) -> Catalog {
    if let Some(n) = needed {
        if n.is_empty() {
            return Catalog::new();
        }
    }
    let marker = "export const CHARACTER_SETS = ";
    for path in [
        format!("{}/characterSets.js", ext_dir()),
        format!("{}/../characterSets.js", here_dir()),
    ] {
        if !Path::new(&path).exists() {
            continue;
        }
        let text = match fs::read_to_string(&path) {
            Ok(t) => t,
            Err(e) => {
                log(&format!("failed loading characterSets.js: {e}"));
                continue;
            }
        };
        let Some(start) = text.find(marker) else {
            continue;
        };
        let rest = &text[start + marker.len()..];
        let Some(end) = rest.find(";\n") else {
            continue;
        };
        match serde_json::from_str::<Vec<SetEntry>>(&rest[..end]) {
            Ok(items) => {
                let mut catalog = Catalog::new();
                for item in items {
                    if needed.map(|n| n.contains(&item.id)).unwrap_or(true) {
                        catalog.insert(item.id, item.table);
                    }
                }
                return catalog;
            }
            Err(e) => log(&format!("failed loading characterSets.js: {e}")),
        }
    }
    Catalog::new()
}

static LEGACY_KEYVALS: OnceLock<HashMap<char, Vec<u32>>> = OnceLock::new();

fn legacy_keyvals_by_char() -> &'static HashMap<char, Vec<u32>> {
    LEGACY_KEYVALS.get_or_init(|| unsafe {
        let mut grouped: HashMap<char, Vec<u32>> = HashMap::new();
        for kv in 0x100u32..0x10000u32 {
            let cp = ibus_keyval_to_unicode(kv);
            if cp >= 0x20 {
                if let Some(ch) = char::from_u32(cp) {
                    grouped.entry(ch).or_default().push(kv);
                }
            }
        }
        grouped
    })
}

// ---------------------------------------------------------------------------
// Engine state
// ---------------------------------------------------------------------------

#[derive(Clone, PartialEq, Eq)]
struct BaseKey {
    enabled_sets: Vec<String>,
    custom_raw: String,
    custom_first: bool,
    override_only: bool,
}

struct PendingDelete {
    commit_text: String,
    count: i32,
    orig_text: String,
    orig_cursor: i32,
}

struct FocusCtx {
    engine: *mut IBusEngine,
    state: *mut EngineState,
}

struct EngineState {
    engine: *mut IBusEngine,
    self_ptr: *mut EngineState,
    settings: *mut GSettings,
    catalog: Catalog,
    catalog_sets: HashSet<String>,
    table: Table,
    base_table: Option<Table>,
    base_table_key: Option<BaseKey>,
    trigger_keyvals: HashSet<u32>,
    trigger_keys: HashSet<String>,
    opts: Options,
    char_cache: HashMap<u32, String>,
    name_cache: HashMap<u32, String>,
    hold_id: u32,
    commit_id: u32,
    verify_id: u32,
    pending_delete: Option<PendingDelete>,
    delete_surrounding_broken: bool,
    arm_snapshot: Option<SurroundingSnapshot>,
    cursor: (i32, i32, i32, i32),
    purpose: u32,
    surrounding_supported: bool,
    using_native_popup: bool,
    focus_excluded: bool,
    layout_allowed: bool,
    enabled: bool,
    paused: bool,
    layout_mode: String,
    hold_ms: i32,
    terminal_commit_delay_ms: i32,
    active_fast: bool,
    lookup_table: *mut IBusLookupTable,
    machine: HoldMachine,
    conn: *mut GDBusConnection,
    sub_ids: Vec<u32>,
    debug_enabled: bool,
    pending_commit_text: String,
    reply_type_bb: *mut GVariantType,
}

impl EngineState {
    unsafe fn new(engine: *mut IBusEngine) -> Self {
        let settings = load_settings();
        let mut err: *mut GError = null_mut();
        let conn = g_bus_get_sync(2 /* G_BUS_TYPE_SESSION */, null_mut(), &mut err);
        if conn.is_null() && !err.is_null() {
            g_error_free(err);
        }
        let lookup_table = ibus_lookup_table_new(9, 0, 1, 1);
        if !lookup_table.is_null() {
            g_object_ref_sink(lookup_table.cast());
        }
        let reply_type_bb = g_variant_type_new(c"(bb)".as_ptr());
        EngineState {
            engine,
            self_ptr: null_mut(),
            settings,
            catalog: Catalog::new(),
            catalog_sets: HashSet::new(),
            table: Table::new(),
            base_table: None,
            base_table_key: None,
            trigger_keyvals: HashSet::new(),
            trigger_keys: HashSet::new(),
            opts: Options::core_defaults(),
            char_cache: HashMap::new(),
            name_cache: HashMap::new(),
            hold_id: 0,
            commit_id: 0,
            verify_id: 0,
            pending_delete: None,
            delete_surrounding_broken: false,
            arm_snapshot: None,
            cursor: (0, 0, 0, 0),
            purpose: 0, // IBUS_INPUT_PURPOSE_FREE_FORM
            surrounding_supported: false,
            using_native_popup: false,
            focus_excluded: false,
            layout_allowed: true,
            enabled: true,
            paused: false,
            layout_mode: "enabled".into(),
            hold_ms: 320,
            terminal_commit_delay_ms: 70,
            active_fast: true,
            lookup_table,
            machine: HoldMachine::new(),
            conn,
            sub_ids: Vec::new(),
            debug_enabled: Path::new(&debug_flag_path()).exists(),
            pending_commit_text: String::new(),
            reply_type_bb,
        }
    }

    unsafe fn init_runtime(&mut self) {
        if !self.settings.is_null() {
            g_signal_connect_data(
                self.settings.cast(),
                c"changed".as_ptr(),
                on_setting_changed as *const () as *const c_void,
                self.self_ptr.cast(),
                std::ptr::null(),
                0,
            );
        }
        if !self.conn.is_null() {
            let subs: [(&CStr, GDBusSignalCallback); 4] = [
                (c"Picked", Some(on_signal_picked)),
                (c"PageStepped", Some(on_signal_page_stepped)),
                (c"CaseToggled", Some(on_signal_case_toggled)),
                (c"ContextChanged", Some(on_signal_context_changed)),
            ];
            for (member, cb) in subs {
                let id = g_dbus_connection_signal_subscribe(
                    self.conn,
                    std::ptr::null(),
                    c"io.github.shakerbr.AccentHoldPlus".as_ptr(),
                    member.as_ptr(),
                    c"/io/github/shakerbr/AccentHoldPlus".as_ptr(),
                    std::ptr::null(),
                    0,
                    cb,
                    self.self_ptr.cast(),
                    None,
                );
                if id != 0 {
                    self.sub_ids.push(id);
                }
            }
        }
    }

    unsafe fn cleanup(&mut self) {
        for id in [self.hold_id, self.commit_id, self.verify_id] {
            if id != 0 {
                g_source_remove(id);
            }
        }
        self.hold_id = 0;
        self.commit_id = 0;
        self.verify_id = 0;
        if !self.conn.is_null() {
            for id in self.sub_ids.drain(..) {
                g_dbus_connection_signal_unsubscribe(self.conn, id);
            }
            g_object_unref(self.conn.cast());
            self.conn = null_mut();
        }
        if !self.settings.is_null() {
            g_object_unref(self.settings.cast());
            self.settings = null_mut();
        }
        if !self.lookup_table.is_null() {
            g_object_unref(self.lookup_table.cast());
            self.lookup_table = null_mut();
        }
        if !self.reply_type_bb.is_null() {
            g_variant_type_free(self.reply_type_bb);
            self.reply_type_bb = null_mut();
        }
    }

    fn refresh_debug_flag(&mut self) {
        self.debug_enabled = Path::new(&debug_flag_path()).exists();
    }

    fn trace(&self, event: &str, fields: Vec<(&str, Value)>) {
        if !self.debug_enabled {
            return;
        }
        let mut map = serde_json::Map::new();
        map.insert(
            "ts".into(),
            json!(unsafe { g_get_monotonic_time() } / 1000),
        );
        map.insert("event".into(), json!(event));
        for (k, v) in fields {
            map.insert(k.into(), v);
        }
        let line = Value::Object(map).to_string();
        let path = debug_log_path();
        if let Some(parent) = Path::new(&path).parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "{line}");
        }
    }

    fn keyval_char(&mut self, keyval: u32) -> String {
        if let Some(ch) = self.char_cache.get(&keyval) {
            return ch.clone();
        }
        let mut ch: String = if (0x20..=0x7e).contains(&keyval) || (0xa0..=0xff).contains(&keyval)
        {
            char::from_u32(keyval).map(|c| c.to_string()).unwrap_or_default()
        } else if (0x0100_0000..=0x0110_ffff).contains(&keyval) {
            let cp = keyval - 0x0100_0000;
            if cp > 0 {
                char::from_u32(cp).map(|c| c.to_string()).unwrap_or_default()
            } else {
                String::new()
            }
        } else {
            let cp = unsafe { ibus_keyval_to_unicode(keyval) };
            if cp > 0 {
                char::from_u32(cp).map(|c| c.to_string()).unwrap_or_default()
            } else {
                String::new()
            }
        };
        if let Some(c) = ch.chars().next() {
            if (c as u32) < 0x20 {
                ch.clear();
            }
        }
        if self.char_cache.len() < 512 {
            self.char_cache.insert(keyval, ch.clone());
        }
        ch
    }

    fn keyval_name(&mut self, keyval: u32) -> String {
        if let Some(name) = self.name_cache.get(&keyval) {
            return name.clone();
        }
        let p = unsafe { ibus_keyval_name(keyval) };
        let name = if p.is_null() {
            String::new()
        } else {
            unsafe { cstr_to_string(p) }
        };
        if self.name_cache.len() < 512 {
            self.name_cache.insert(keyval, name.clone());
        }
        name
    }

    fn build_trigger_keyvals(&mut self, table: &Table) -> HashSet<u32> {
        if table.is_empty() {
            return HashSet::new();
        }
        let legacy = legacy_keyvals_by_char();
        let mut trigger = HashSet::new();
        let keys: Vec<String> = table.keys().cloned().collect();
        for key in keys {
            let chars: Vec<char> = key.chars().collect();
            if chars.len() != 1 {
                continue;
            }
            let ch = chars[0];
            let cp = ch as u32;
            let mut candidates = vec![cp, 0x0100_0000u32.wrapping_add(cp)];
            if let Some(extra) = legacy.get(&ch) {
                candidates.extend(extra.iter().copied());
            }
            if ch.is_ascii() {
                let mut buf = [0u8; 4];
                let s: &str = ch.encode_utf8(&mut buf);
                if let Ok(cs) = CString::new(s) {
                    let named = unsafe { ibus_keyval_from_name(cs.as_ptr()) };
                    if named != 0 && named != 0x00ff_ffff {
                        candidates.push(named);
                    }
                }
            }
            for kv in candidates {
                if self.keyval_char(kv) == key {
                    trigger.insert(kv);
                }
            }
        }
        trigger
    }

    unsafe fn reload_config(&mut self, rebuild_table: bool) {
        if self.settings.is_null() {
            self.catalog.clear();
            self.catalog_sets.clear();
            self.table.clear();
            self.base_table = None;
            self.base_table_key = None;
            self.trigger_keyvals.clear();
            self.trigger_keys.clear();
            self.opts = Options::core_defaults();
            self.active_fast = false;
            return;
        }
        if rebuild_table {
            let enabled_sets = settings_strv(self.settings, c"enabled-sets");
            let custom_raw = settings_string(self.settings, c"custom-accents");
            let custom_first = settings_bool(self.settings, c"custom-first");
            let override_only = settings_bool(self.settings, c"override-table-only");
            let base_key = BaseKey {
                enabled_sets: enabled_sets.clone(),
                custom_raw: custom_raw.clone(),
                custom_first,
                override_only,
            };
            if self.base_table_key.as_ref() != Some(&base_key) || self.base_table.is_none() {
                let needed: HashSet<String> = if override_only {
                    HashSet::new()
                } else {
                    enabled_sets.iter().cloned().collect()
                };
                if needed != self.catalog_sets {
                    self.catalog = load_character_sets(Some(&needed));
                    self.catalog_sets = needed;
                }
                let custom = parse_custom_table(&custom_raw);
                let base = compile_table(
                    &self.catalog,
                    &enabled_sets,
                    &custom,
                    custom_first,
                    override_only,
                    None,
                );
                self.base_table = Some(base);
                self.base_table_key = Some(base_key);
            }
            let recent: Option<RawTable> = if settings_bool(self.settings, c"sort-by-recent") {
                Some(parse_custom_table(&settings_string(
                    self.settings,
                    c"recent-picks",
                )))
            } else {
                None
            };
            let new_table = apply_recent_picks(self.base_table.as_ref().unwrap(), recent.as_ref());
            let keys: HashSet<String> = new_table.keys().cloned().collect();
            if keys != self.trigger_keys {
                let trigger = self.build_trigger_keyvals(&new_table);
                self.trigger_keys = keys;
                self.trigger_keyvals = trigger;
            }
            self.table = new_table;
        }
        self.enabled = settings_bool(self.settings, c"press-and-hold");
        self.paused = settings_bool(self.settings, c"paused");
        self.layout_mode = settings_string(self.settings, c"layout-mode");
        self.hold_ms = settings_int(self.settings, c"hold-ms").max(150);
        let delay = settings_int(self.settings, c"terminal-commit-delay-ms");
        self.terminal_commit_delay_ms = delay.clamp(20, 250);
        self.opts = Options {
            enabled: self.enabled,
            paused: self.paused,
            activation_mode: settings_string(self.settings, c"activation-mode"),
            hold_ms: self.hold_ms,
            space_min_hold_ms: settings_int(self.settings, c"space-min-hold-ms"),
            space_max_hold_ms: settings_int(self.settings, c"space-max-hold-ms"),
            space_when_open: settings_string(self.settings, c"space-when-open"),
            pick_mode: settings_string(self.settings, c"pick-mode"),
            shift_case_toggle: settings_bool(self.settings, c"shift-case-toggle"),
            use_number_keys: settings_bool(self.settings, c"use-number-keys"),
            wrap_navigation: settings_bool(self.settings, c"wrap-navigation"),
            page_size: settings_int(self.settings, c"page-size"),
            terminal_commit_delay_ms: self.terminal_commit_delay_ms,
            layout_mode: self.layout_mode.clone(),
            layouts: settings_strv(self.settings, c"layouts"),
        };
        self.update_active_fast();
    }

    fn update_active_fast(&mut self) {
        self.active_fast = self.enabled
            && !self.paused
            && self.layout_mode != "disabled"
            && self.purpose != INPUT_PURPOSE_PASSWORD
            && self.purpose != INPUT_PURPOSE_PIN
            && !self.focus_excluded
            && self.layout_allowed;
    }

    fn remove_timer(id: &mut u32) {
        if *id != 0 {
            unsafe {
                g_source_remove(*id);
            }
            *id = 0;
        }
    }

    fn remove_hold(&mut self) {
        Self::remove_timer(&mut self.hold_id);
    }
    fn remove_commit(&mut self) {
        Self::remove_timer(&mut self.commit_id);
    }
    fn remove_verify(&mut self) {
        Self::remove_timer(&mut self.verify_id);
    }

    // --- GObject / D-Bus calls ---

    unsafe fn dbus_call(&self, method: &CStr, params: *mut GVariant) -> bool {
        if self.conn.is_null() {
            return false;
        }
        let mut err: *mut GError = null_mut();
        let res = g_dbus_connection_call_sync(
            self.conn,
            c"org.gnome.Shell".as_ptr(),
            c"/io/github/shakerbr/AccentHoldPlus".as_ptr(),
            c"io.github.shakerbr.AccentHoldPlus".as_ptr(),
            method.as_ptr(),
            params,
            std::ptr::null(),
            2, // G_DBUS_CALL_FLAGS_NO_AUTO_START
            120,
            null_mut(),
            &mut err,
        );
        if !res.is_null() {
            g_variant_unref(res);
            true
        } else {
            if !err.is_null() {
                g_error_free(err);
            }
            false
        }
    }

    unsafe fn dbus_call_i(&self, method: &CStr, value: i32) -> bool {
        let params = g_variant_new(c"(i)".as_ptr(), value);
        let params = g_variant_ref_sink(params);
        let ok = self.dbus_call(method, params);
        g_variant_unref(params);
        ok
    }

    fn commit_text(&self, text: &str) {
        let Ok(cs) = CString::new(text) else {
            return;
        };
        unsafe {
            let t = ibus_text_new_from_string(cs.as_ptr());
            if !t.is_null() {
                ibus_engine_commit_text(self.engine, t);
            }
        }
    }

    fn forward_key_event(&self, keyval: u32, keycode: u32, state: u32) {
        unsafe {
            ibus_engine_forward_key_event(self.engine, keyval, keycode, state);
        }
    }

    fn get_surrounding_tuple(&self) -> Option<(String, u32, u32)> {
        if self.engine.is_null() {
            return None;
        }
        unsafe {
            let mut text: *mut IBusText = null_mut();
            let mut cursor: c_uint = 0;
            let mut anchor: c_uint = 0;
            ibus_engine_get_surrounding_text(
                self.engine,
                &mut text,
                &mut cursor,
                &mut anchor,
            );
            let s = if text.is_null() {
                String::new()
            } else {
                cstr_to_string(ibus_text_get_text(text))
            };
            if !text.is_null() {
                g_object_unref(text.cast());
            }
            Some((s, cursor, anchor))
        }
    }

    fn snapshot_surrounding(&self) -> SurroundingSnapshot {
        if !self.surrounding_supported {
            return SurroundingSnapshot::unsupported();
        }
        match self.get_surrounding_tuple() {
            Some((text, cursor, anchor)) => SurroundingSnapshot {
                supported: true,
                text: Some(text),
                cursor: cursor as i32,
                anchor: anchor as i32,
            },
            None => SurroundingSnapshot::unsupported(),
        }
    }

    // --- Machine actions ---

    unsafe fn run_actions(&mut self, actions: Vec<Action>) {
        for action in actions {
            match action {
                Action::Track(k) => {
                    self.remove_hold();
                    let before = self.snapshot_surrounding();
                    self.arm_snapshot = Some(before.clone());
                    if self.debug_enabled {
                        self.trace(
                            "track",
                            vec![
                                ("char", json!(k.char)),
                                ("before", serde_json::to_value(&before).unwrap_or(Value::Null)),
                            ],
                        );
                    }
                }
                Action::Arm(k) => {
                    self.remove_hold();
                    let before = self.snapshot_surrounding();
                    self.arm_snapshot = Some(before.clone());
                    if self.debug_enabled {
                        self.trace(
                            "arm",
                            vec![
                                ("char", json!(k.char)),
                                ("before", serde_json::to_value(&before).unwrap_or(Value::Null)),
                            ],
                        );
                    }
                    self.hold_id = g_timeout_add(
                        self.hold_ms.max(1) as c_uint,
                        Some(on_hold_timeout),
                        self.self_ptr.cast(),
                    );
                }
                Action::Disarm => self.remove_hold(),
                Action::Release(k) => {
                    self.forward_key_event(k.keyval, k.keycode, k.state | RELEASE_MASK);
                }
                Action::Show(payload) => self.show_popup(&payload),
                Action::Move(index) => self.move_selection(index),
                Action::Hide => self.hide_popup(),
                Action::Replace { base, text } => self.replace(&base, &text),
            }
        }
    }

    unsafe fn show_popup(&mut self, payload: &Payload) {
        let cx = self.cursor.0;
        let cy = self.cursor.1;
        let cw = self.cursor.2;
        let ch = self.cursor.3;
        let json_str = match serde_json::to_string(payload) {
            Ok(s) => s,
            Err(_) => return,
        };
        let Ok(cjson) = CString::new(json_str) else {
            return;
        };
        let params = g_variant_new(
            c"(siiii)".as_ptr(),
            cjson.as_ptr(),
            cx,
            cy,
            cw,
            ch,
        );
        let params = g_variant_ref_sink(params);
        let ok = self.dbus_call(c"ShowPopup", params);
        g_variant_unref(params);
        if ok {
            self.using_native_popup = false;
            if !self.lookup_table.is_null() {
                ibus_engine_hide_lookup_table(self.engine);
            }
            return;
        }
        self.using_native_popup = true;
        if self.lookup_table.is_null() {
            return;
        }
        ibus_lookup_table_clear(self.lookup_table);
        for cand in &payload.candidates {
            let Ok(cc) = CString::new(cand.as_str()) else {
                continue;
            };
            let text = ibus_text_new_from_string(cc.as_ptr());
            if !text.is_null() {
                ibus_lookup_table_append_candidate(self.lookup_table, text);
            }
        }
        if payload.index >= 0 {
            ibus_lookup_table_set_cursor_pos(self.lookup_table, payload.index as c_uint);
        }
        ibus_engine_update_lookup_table(self.engine, self.lookup_table, 1);
    }

    unsafe fn move_selection(&mut self, index: i32) {
        if self.using_native_popup {
            if !self.lookup_table.is_null() {
                ibus_lookup_table_set_cursor_pos(self.lookup_table, index.max(0) as c_uint);
                ibus_engine_update_lookup_table(self.engine, self.lookup_table, 1);
            }
            return;
        }
        self.dbus_call_i(c"MoveSelection", index);
    }

    unsafe fn hide_popup(&mut self) {
        if self.using_native_popup {
            if !self.lookup_table.is_null() {
                ibus_engine_hide_lookup_table(self.engine);
            }
            self.using_native_popup = false;
        } else {
            self.dbus_call(c"HidePopup", null_mut());
        }
    }

    unsafe fn record_recent(&mut self, base: &str, variant: &str) {
        if self.settings.is_null()
            || base.is_empty()
            || variant.is_empty()
            || !settings_bool(self.settings, c"sort-by-recent")
        {
            return;
        }
        let single = base.chars().count() == 1;
        let lower = base.to_lowercase();
        let upper = base.to_uppercase();
        let alt: String = if single && base == lower {
            upper
        } else if single {
            lower
        } else {
            String::new()
        };
        let has_in = |tbl: &Table, key: &str| {
            tbl.get(key)
                .map(|vals| vals.iter().any(|v| v == variant))
                .unwrap_or(false)
        };
        let key = if has_in(&self.table, base) {
            base.to_string()
        } else if !alt.is_empty() && has_in(&self.table, &alt) {
            alt
        } else {
            base.to_string()
        };
        let recent_raw = settings_string(self.settings, c"recent-picks");
        let mut rec = parse_custom_table(&recent_raw);
        let prev = rec.get(&key).cloned().unwrap_or_default();
        if prev.first().map(|v| v.as_str()) == Some(variant) {
            return;
        }
        let mut next = Vec::with_capacity(prev.len() + 1);
        next.push(variant.to_string());
        for v in prev {
            if v != variant {
                next.push(v);
            }
        }
        next.truncate(8);
        rec.insert(key, next);
        if let Ok(json_str) = serde_json::to_string(&rec) {
            // GSettings emits "changed" synchronously inside set_string(); block our
            // handler (avoid re-entrant &mut self) and apply the same reload inline.
            // G_SIGNAL_MATCH_FUNC (1<<3) | G_SIGNAL_MATCH_DATA (1<<4)
            const MATCH_FUNC_DATA: u32 = (1 << 3) | (1 << 4);
            let handler = on_setting_changed as *const () as gpointer;
            g_signal_handlers_block_matched(
                self.settings.cast(),
                MATCH_FUNC_DATA,
                0,
                0,
                null_mut(),
                handler,
                self.self_ptr.cast(),
            );
            let ok = settings_set_string(self.settings, c"recent-picks", &json_str);
            g_signal_handlers_unblock_matched(
                self.settings.cast(),
                MATCH_FUNC_DATA,
                0,
                0,
                null_mut(),
                handler,
                self.self_ptr.cast(),
            );
            if ok {
                self.reload_config(true);
            }
        }
    }

    unsafe fn replace(&mut self, base: &str, text: &str) {
        self.record_recent(base, text);
        self.pending_delete = None;
        self.remove_verify();
        self.remove_commit();
        let before = self.arm_snapshot.take();
        let now = self.snapshot_surrounding();
        let (strategy, count) = plan_replacement(before.as_ref(), Some(&now), base);
        if self.debug_enabled {
            self.trace(
                "replace",
                vec![
                    ("base", json!(base)),
                    ("text", json!(text)),
                    (
                        "before",
                        serde_json::to_value(&before).unwrap_or(Value::Null),
                    ),
                    ("now", serde_json::to_value(&now).unwrap_or(Value::Null)),
                    ("strategy", json!(strategy)),
                    ("count", json!(count)),
                    ("del_broken", json!(self.delete_surrounding_broken)),
                ],
            );
        }
        if strategy == "delete_surrounding" && count > 0 {
            if self.delete_surrounding_broken {
                self.replace_via_backspace(count, text);
                return;
            }
            ibus_engine_delete_surrounding_text(self.engine, -count, count as c_uint);
            let _ = self.get_surrounding_tuple();
            self.pending_delete = Some(PendingDelete {
                commit_text: text.to_string(),
                count,
                orig_text: now.text.clone().unwrap_or_default(),
                orig_cursor: now.cursor,
            });
            self.verify_id =
                g_timeout_add(35, Some(on_delete_verify_timeout), self.self_ptr.cast());
            return;
        }
        if strategy == "sentinel_delete" {
            self.commit_text("\u{00A0}");
            ibus_engine_delete_surrounding_text(self.engine, -count, count as c_uint);
            self.commit_text(text);
            return;
        }
        self.replace_via_backspace(count, text);
    }

    unsafe fn replace_via_backspace(&mut self, count: i32, text: &str) {
        let n = count.max(1);
        let ok = self.dbus_call_i(c"SendBackspace", n);
        if !ok {
            for _ in 0..n {
                self.forward_key_event(IBUS_KEY_BACKSPACE, BACKSPACE_KEYCODE, 0);
                self.forward_key_event(IBUS_KEY_BACKSPACE, BACKSPACE_KEYCODE, RELEASE_MASK);
            }
        }
        self.remove_commit();
        self.pending_commit_text = text.to_string();
        self.commit_id = g_timeout_add(
            self.terminal_commit_delay_ms.max(1) as c_uint,
            Some(on_commit_delayed),
            self.self_ptr.cast(),
        );
    }

    unsafe fn on_delete_verify_timeout_inner(&mut self) {
        self.verify_id = 0;
        let Some(pending) = self.pending_delete.take() else {
            return;
        };
        self.delete_surrounding_broken = true;
        if self.debug_enabled {
            self.trace(
                "delete_fallback_backspace",
                vec![
                    ("count", json!(pending.count)),
                    ("text", json!(pending.commit_text)),
                ],
            );
        }
        self.replace_via_backspace(pending.count, &pending.commit_text);
    }

    unsafe fn cancel(&mut self) {
        let actions = self.machine.cancel();
        self.run_actions(actions);
        self.remove_commit();
    }

    // --- Engine signal hooks ---

    unsafe fn do_focus_in(&mut self) {
        self.refresh_debug_flag();
        self.delete_surrounding_broken = false;
        self.pending_delete = None;
        self.remove_verify();
        if !self.conn.is_null() {
            let engine_ref = g_object_ref(self.engine.cast());
            let ctx = Box::into_raw(Box::new(FocusCtx {
                engine: engine_ref as *mut IBusEngine,
                state: self.self_ptr,
            }));
            g_dbus_connection_call(
                self.conn,
                c"org.gnome.Shell".as_ptr(),
                c"/io/github/shakerbr/AccentHoldPlus".as_ptr(),
                c"io.github.shakerbr.AccentHoldPlus".as_ptr(),
                c"GetContextState".as_ptr(),
                null_mut(),
                self.reply_type_bb,
                2, // NO_AUTO_START
                120,
                null_mut(),
                Some(on_context_state_reply),
                ctx.cast(),
            );
        }
        if self.surrounding_supported {
            let _ = self.get_surrounding_tuple();
        }
        if self.debug_enabled {
            self.trace(
                "focus_in",
                vec![
                    ("caps_surrounding", json!(self.surrounding_supported)),
                    ("excluded", json!(self.focus_excluded)),
                    ("allowed", json!(self.layout_allowed)),
                ],
            );
        }
    }

    unsafe fn do_focus_out(&mut self) {
        self.cursor = (0, 0, 0, 0);
        self.arm_snapshot = None;
        self.delete_surrounding_broken = false;
        self.pending_delete = None;
        self.remove_verify();
        if self.debug_enabled {
            self.trace(
                "focus_out",
                vec![("state", json!(self.machine.state.as_str()))],
            );
        }
        self.cancel();
    }

    unsafe fn do_reset(&mut self) {
        if self.debug_enabled {
            self.trace(
                "reset",
                vec![
                    ("state", json!(self.machine.state.as_str())),
                    ("kept", json!(self.machine.state == State::Armed)),
                ],
            );
        }
        if self.machine.state == State::Armed {
            return;
        }
        self.cancel();
    }

    unsafe fn do_disable(&mut self) {
        self.arm_snapshot = None;
        self.delete_surrounding_broken = false;
        self.pending_delete = None;
        self.remove_verify();
        self.cancel();
    }

    unsafe fn do_candidate_clicked(&mut self, index: u32) {
        if self.using_native_popup {
            let actions = {
                let table = &self.table;
                let opts = &self.opts;
                self.machine.candidate_clicked(index as i32, table, opts)
            };
            self.run_actions(actions);
        }
    }

    unsafe fn do_set_cursor_location(&mut self, x: i32, y: i32, w: i32, h: i32) {
        if x != 0 || y != 0 || w != 0 || h != 0 {
            self.cursor = (x, y, w, h);
        }
    }

    unsafe fn do_set_content_type(&mut self, purpose: u32, _hints: u32) {
        self.purpose = purpose;
        self.update_active_fast();
    }

    unsafe fn do_set_capabilities(&mut self, caps: u32) {
        let was_supported = self.surrounding_supported;
        self.surrounding_supported = (caps & CAPABILITE_SURROUNDING_TEXT) != 0;
        if self.surrounding_supported && !was_supported {
            let _ = self.get_surrounding_tuple();
        }
        if self.debug_enabled {
            self.trace(
                "caps",
                vec![
                    ("caps", json!(caps)),
                    ("surrounding", json!(self.surrounding_supported)),
                ],
            );
        }
    }

    unsafe fn do_set_surrounding_text(
        &mut self,
        text: *mut IBusText,
        cursor_pos: u32,
        _anchor_pos: u32,
    ) {
        let Some(pending) = self.pending_delete.as_ref() else {
            return;
        };
        let new_text = if text.is_null() {
            String::new()
        } else {
            cstr_to_string(ibus_text_get_text(text))
        };
        let new_cursor = cursor_pos as i32;
        if new_text != pending.orig_text || new_cursor < pending.orig_cursor {
            let commit_text = pending.commit_text.clone();
            self.pending_delete = None;
            self.remove_verify();
            if self.debug_enabled {
                self.trace(
                    "delete_confirmed",
                    vec![
                        ("new_text", json!(new_text)),
                        ("new_cursor", json!(new_cursor)),
                    ],
                );
            }
            self.commit_text(&commit_text);
        }
    }

    unsafe fn do_process_key_event(&mut self, keyval: u32, keycode: u32, state: u32) -> i32 {
        if self.pending_delete.is_some() && (state & RELEASE_MASK) == 0 {
            self.remove_verify();
            self.on_delete_verify_timeout_inner();
        }
        if !self.active_fast {
            return 0;
        }

        let release = (state & RELEASE_MASK) != 0;
        let idle_clean = self.machine.state == State::Idle && self.machine.swallowed_is_empty();
        let clean_state;
        let shortcut;
        let ch;

        // Phase A fast path: one frozen-set membership check exits for every
        // non-trigger idle key with zero dict/char/name lookups.
        if idle_clean {
            if !self.trigger_keyvals.contains(&keyval) {
                return 0;
            }
            if release {
                return 0;
            }
            clean_state = state & !RELEASE_MASK;
            shortcut = (clean_state & SHORTCUT_MASK) != 0;
            if shortcut {
                return 0;
            }
            ch = self.keyval_char(keyval);
            if !self.table.contains_key(&ch) {
                return 0;
            }
        } else {
            clean_state = state & !RELEASE_MASK;
            shortcut = (clean_state & SHORTCUT_MASK) != 0;
            ch = self.keyval_char(keyval);
        }

        let name = self.keyval_name(keyval);
        let ev = KeyEvent {
            keyval,
            keycode,
            state: clean_state,
            char: ch,
            release,
            shortcut,
            modifier: contains(MODIFIER_KEYS, &name),
            shift_key: contains(SHIFT_KEYS, &name),
            name: if contains(NAV_KEYS, &name) {
                name.clone()
            } else {
                String::new()
            },
            keypad_digit: keypad_digit(&name),
        };
        let now_ms = g_get_monotonic_time() / 1000;
        let (consumed, actions) = {
            let table = &self.table;
            let opts = &self.opts;
            self.machine.key(&ev, now_ms, table, opts)
        };
        if !actions.is_empty() {
            self.run_actions(actions);
        }
        if consumed {
            1
        } else {
            0
        }
    }
}

// ---------------------------------------------------------------------------
// Raw callbacks
// ---------------------------------------------------------------------------

unsafe extern "C" fn on_setting_changed(
    _settings: *mut GSettings,
    key: *const c_char,
    user_data: gpointer,
) {
    let state = &mut *(user_data as *mut EngineState);
    let key_s = cstr_to_string(key);
    if contains(TABLE_KEYS, &key_s) {
        state.reload_config(true);
    } else if contains(CONFIG_KEYS, &key_s) {
        state.reload_config(false);
    }
}

unsafe extern "C" fn on_hold_timeout(user_data: gpointer) -> gboolean {
    let state = &mut *(user_data as *mut EngineState);
    state.hold_id = 0;
    let actions = {
        let table = &state.table;
        let opts = &state.opts;
        state.machine.hold_elapsed(table, opts)
    };
    state.run_actions(actions);
    0
}

unsafe extern "C" fn on_commit_delayed(user_data: gpointer) -> gboolean {
    let state = &mut *(user_data as *mut EngineState);
    state.commit_id = 0;
    let text = std::mem::take(&mut state.pending_commit_text);
    state.commit_text(&text);
    0
}

unsafe extern "C" fn on_delete_verify_timeout(user_data: gpointer) -> gboolean {
    let state = &mut *(user_data as *mut EngineState);
    state.on_delete_verify_timeout_inner();
    0
}

unsafe extern "C" fn on_process_key_event(
    _engine: *mut IBusEngine,
    keyval: u32,
    keycode: u32,
    state: u32,
    user_data: gpointer,
) -> gboolean {
    let st = &mut *(user_data as *mut EngineState);
    st.do_process_key_event(keyval, keycode, state)
}

unsafe extern "C" fn on_focus_in(_engine: *mut IBusEngine, user_data: gpointer) {
    let st = &mut *(user_data as *mut EngineState);
    st.do_focus_in();
}

unsafe extern "C" fn on_focus_out(_engine: *mut IBusEngine, user_data: gpointer) {
    let st = &mut *(user_data as *mut EngineState);
    st.do_focus_out();
}

unsafe extern "C" fn on_reset(_engine: *mut IBusEngine, user_data: gpointer) {
    let st = &mut *(user_data as *mut EngineState);
    st.do_reset();
}

unsafe extern "C" fn on_disable(_engine: *mut IBusEngine, user_data: gpointer) {
    let st = &mut *(user_data as *mut EngineState);
    st.do_disable();
}

unsafe extern "C" fn on_set_capabilities(
    _engine: *mut IBusEngine,
    caps: u32,
    user_data: gpointer,
) {
    let st = &mut *(user_data as *mut EngineState);
    st.do_set_capabilities(caps);
}

unsafe extern "C" fn on_set_content_type(
    _engine: *mut IBusEngine,
    purpose: u32,
    hints: u32,
    user_data: gpointer,
) {
    let st = &mut *(user_data as *mut EngineState);
    st.do_set_content_type(purpose, hints);
}

unsafe extern "C" fn on_set_cursor_location(
    _engine: *mut IBusEngine,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    user_data: gpointer,
) {
    let st = &mut *(user_data as *mut EngineState);
    st.do_set_cursor_location(x, y, w, h);
}

unsafe extern "C" fn on_set_surrounding_text(
    _engine: *mut IBusEngine,
    text: *mut IBusText,
    cursor_pos: u32,
    anchor_pos: u32,
    user_data: gpointer,
) {
    let st = &mut *(user_data as *mut EngineState);
    st.do_set_surrounding_text(text, cursor_pos, anchor_pos);
}

unsafe extern "C" fn on_candidate_clicked(
    _engine: *mut IBusEngine,
    index: u32,
    _button: u32,
    _state: u32,
    user_data: gpointer,
) {
    let st = &mut *(user_data as *mut EngineState);
    st.do_candidate_clicked(index);
}

unsafe extern "C" fn on_context_state_reply(
    conn: *mut GDBusConnection,
    res: *mut GAsyncResult,
    user_data: gpointer,
) {
    let ctx = Box::from_raw(user_data as *mut FocusCtx);
    let mut err: *mut GError = null_mut();
    let val = g_dbus_connection_call_finish(conn, res, &mut err);
    let mut excluded = false;
    let mut allowed = true;
    if !val.is_null() {
        let mut e: c_int = 0;
        let mut a: c_int = 1;
        g_variant_get(val, c"(bb)".as_ptr(), &mut e, &mut a);
        excluded = e != 0;
        allowed = a != 0;
        g_variant_unref(val);
    } else if !err.is_null() {
        g_error_free(err);
    }
    let st = &mut *(ctx.state);
    st.focus_excluded = excluded;
    st.layout_allowed = allowed;
    st.update_active_fast();
    g_object_unref(ctx.engine.cast());
}

unsafe extern "C" fn on_signal_picked(
    _conn: *mut GDBusConnection,
    _sender: *const c_char,
    _path: *const c_char,
    _iface: *const c_char,
    _signal: *const c_char,
    params: *mut GVariant,
    user_data: gpointer,
) {
    let st = &mut *(user_data as *mut EngineState);
    if params.is_null() {
        return;
    }
    let mut idx: c_int = 0;
    g_variant_get(params, c"(i)".as_ptr(), &mut idx);
    let actions = {
        let table = &st.table;
        let opts = &st.opts;
        st.machine.candidate_clicked(idx, table, opts)
    };
    st.run_actions(actions);
}

unsafe extern "C" fn on_signal_page_stepped(
    _conn: *mut GDBusConnection,
    _sender: *const c_char,
    _path: *const c_char,
    _iface: *const c_char,
    _signal: *const c_char,
    params: *mut GVariant,
    user_data: gpointer,
) {
    let st = &mut *(user_data as *mut EngineState);
    if params.is_null() {
        return;
    }
    let mut delta: c_int = 0;
    g_variant_get(params, c"(i)".as_ptr(), &mut delta);
    let actions = {
        let table = &st.table;
        let opts = &st.opts;
        st.machine.step_page(delta, table, opts)
    };
    st.run_actions(actions);
}

unsafe extern "C" fn on_signal_case_toggled(
    _conn: *mut GDBusConnection,
    _sender: *const c_char,
    _path: *const c_char,
    _iface: *const c_char,
    _signal: *const c_char,
    _params: *mut GVariant,
    user_data: gpointer,
) {
    let st = &mut *(user_data as *mut EngineState);
    let actions = {
        let table = &st.table;
        let opts = &st.opts;
        st.machine.toggle_case(table, opts)
    };
    st.run_actions(actions);
}

unsafe extern "C" fn on_signal_context_changed(
    _conn: *mut GDBusConnection,
    _sender: *const c_char,
    _path: *const c_char,
    _iface: *const c_char,
    _signal: *const c_char,
    params: *mut GVariant,
    user_data: gpointer,
) {
    let st = &mut *(user_data as *mut EngineState);
    if params.is_null() {
        return;
    }
    let mut allowed: c_int = 0;
    g_variant_get(params, c"(b)".as_ptr(), &mut allowed);
    st.layout_allowed = allowed != 0;
    st.update_active_fast();
    st.cancel();
}

unsafe extern "C" fn destroy_engine_state(data: gpointer) {
    let mut state = Box::from_raw(data as *mut EngineState);
    state.cleanup();
}

unsafe extern "C" fn on_unix_signal(user_data: gpointer) -> gboolean {
    g_main_loop_quit(user_data as *mut GMainLoop);
    0
}

unsafe extern "C" fn on_bus_disconnected(_bus: *mut IBusBus, user_data: gpointer) {
    g_main_loop_quit(user_data as *mut GMainLoop);
}

// ---------------------------------------------------------------------------
// Factory / main
// ---------------------------------------------------------------------------

struct Manager {
    bus: *mut IBusBus,
    counter: i32,
}

unsafe extern "C" fn create_engine(
    _factory: *mut IBusFactory,
    engine_name: *const c_char,
    user_data: gpointer,
) -> *mut IBusEngine {
    let mgr = &mut *(user_data as *mut Manager);
    mgr.counter += 1;
    let path = format!("/io/github/shakerbr/AccentHoldPlus/Engine/{}", mgr.counter);
    let Ok(path_c) = CString::new(path) else {
        return null_mut();
    };
    let conn = ibus_bus_get_connection(mgr.bus);
    if conn.is_null() {
        return null_mut();
    }
    let engine = ibus_engine_new(engine_name, path_c.as_ptr(), conn);
    if engine.is_null() {
        return null_mut();
    }

    let mut st = Box::new(EngineState::new(engine));
    st.reload_config(true);
    let state_ptr = Box::into_raw(st);
    (*state_ptr).self_ptr = state_ptr;
    (*state_ptr).init_runtime();

    let data = state_ptr.cast();
    let e = engine.cast();
    let flags_after: c_uint = 1; // G_CONNECT_AFTER
    g_signal_connect_data(
        e,
        c"process-key-event".as_ptr(),
        on_process_key_event as *const () as *const c_void,
        data,
        std::ptr::null(),
        0,
    );
    g_signal_connect_data(
        e,
        c"focus-in".as_ptr(),
        on_focus_in as *const () as *const c_void,
        data,
        std::ptr::null(),
        0,
    );
    g_signal_connect_data(
        e,
        c"focus-out".as_ptr(),
        on_focus_out as *const () as *const c_void,
        data,
        std::ptr::null(),
        0,
    );
    g_signal_connect_data(
        e,
        c"reset".as_ptr(),
        on_reset as *const () as *const c_void,
        data,
        std::ptr::null(),
        0,
    );
    g_signal_connect_data(
        e,
        c"disable".as_ptr(),
        on_disable as *const () as *const c_void,
        data,
        std::ptr::null(),
        0,
    );
    g_signal_connect_data(
        e,
        c"set-capabilities".as_ptr(),
        on_set_capabilities as *const () as *const c_void,
        data,
        std::ptr::null(),
        0,
    );
    g_signal_connect_data(
        e,
        c"set-content-type".as_ptr(),
        on_set_content_type as *const () as *const c_void,
        data,
        std::ptr::null(),
        0,
    );
    g_signal_connect_data(
        e,
        c"set-cursor-location".as_ptr(),
        on_set_cursor_location as *const () as *const c_void,
        data,
        std::ptr::null(),
        0,
    );
    g_signal_connect_data(
        e,
        c"set-surrounding-text".as_ptr(),
        on_set_surrounding_text as *const () as *const c_void,
        data,
        std::ptr::null(),
        flags_after,
    );
    g_signal_connect_data(
        e,
        c"candidate-clicked".as_ptr(),
        on_candidate_clicked as *const () as *const c_void,
        data,
        std::ptr::null(),
        0,
    );

    g_object_set_data_full(
        e,
        c"ahp-engine-state".as_ptr(),
        data,
        Some(destroy_engine_state),
    );
    engine
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn component_xml() -> String {
    let exe = std::env::current_exe()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "accent-hold-plus-ibus".into());
    let exec = xml_escape(&exe);
    [
        "<component>",
        &format!("  <name>{BUS_NAME}</name>"),
        "  <description>Accent Hold Plus universal IBus engine</description>",
        &format!("  <exec>{exec} --ibus</exec>"),
        &format!("  <version>{VERSION}</version>"),
        "  <author>Accent Hold Plus</author>",
        "  <license>GPL-2.0</license>",
        "  <homepage>https://github.com/shakerbr/accent-hold-plus</homepage>",
        "  <textdomain>accent-hold-plus</textdomain>",
        "  <engines>",
        "    <engine>",
        &format!("      <name>{UNIVERSAL_ENGINE}</name>"),
        "      <language>other</language>",
        "      <license>GPL-2.0</license>",
        "      <author>Accent Hold Plus</author>",
        "      <icon>preferences-desktop-keyboard-shortcuts-symbolic</icon>",
        "      <layout>default</layout>",
        "      <longname>Accent Hold Plus (Universal)</longname>",
        "      <description>Universal zero-lag accent and symbol engine for any keyboard layout</description>",
        "      <symbol>AH+</symbol>",
        "      <rank>0</rank>",
        "    </engine>",
        "  </engines>",
        "</component>",
        "",
    ]
    .join("\n")
}

pub fn sync_x11_bus_file() {
    let wl = std::env::var("WAYLAND_DISPLAY")
        .unwrap_or_default()
        .trim()
        .to_string();
    if wl.is_empty() {
        return;
    }
    let disp_full = std::env::var("DISPLAY")
        .unwrap_or_default()
        .trim()
        .to_string();
    let disp = disp_full
        .strip_prefix("unix:")
        .unwrap_or(&disp_full)
        .to_string();
    let x_num: String = if let Some(rest) = disp.strip_prefix(':') {
        rest.split('.').next().unwrap_or("").to_string()
    } else if Path::new("/tmp/.X11-unix/X0").exists() {
        "0".into()
    } else {
        String::new()
    };
    if x_num.is_empty() || !x_num.chars().all(|c| c.is_ascii_digit()) {
        return;
    }
    let mid = unsafe { cstr_to_string(ibus_get_local_machine_id()) };
    if mid.is_empty() {
        return;
    }
    let config_home = std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            format!(
                "{}/.config",
                std::env::var("HOME").unwrap_or_default()
            )
        });
    let bus_dir = PathBuf::from(config_home).join("ibus").join("bus");
    let wl_path = bus_dir.join(format!("{mid}-unix-{wl}"));
    let x11_path = bus_dir.join(format!("{mid}-unix-{x_num}"));
    let marker = "# accent-hold-plus-x11-bridge\n";
    if !wl_path.exists() {
        return;
    }
    let Ok(content) = fs::read_to_string(&wl_path) else {
        return;
    };
    let bridged = format!("{marker}{content}");
    if let Ok(meta) = fs::symlink_metadata(&x11_path) {
        if !meta.file_type().is_symlink() && x11_path.exists() {
            let Ok(existing) = fs::read_to_string(&x11_path) else {
                return;
            };
            if !existing.starts_with(marker) || existing == bridged {
                return;
            }
        }
    }
    let tmp = format!("{}.tmp.{}", x11_path.display(), std::process::id());
    let write_ok = (|| -> std::io::Result<()> {
        let mut fh = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)?;
        fh.write_all(bridged.as_bytes())?;
        Ok(())
    })()
    .is_ok();
    if write_ok {
        let _ = fs::rename(&tmp, &x11_path);
    }
}

pub fn run_ibus_main() {
    unsafe {
        ibus_init();
        let bus = ibus_bus_new();
        if bus.is_null() || ibus_bus_is_connected(bus) == 0 {
            log("cannot connect to IBus");
            std::process::exit(1);
        }
        sync_x11_bus_file();

        let loop_ = g_main_loop_new(null_mut(), 0);
        if loop_.is_null() {
            log("cannot create main loop");
            std::process::exit(1);
        }
        g_unix_signal_add(15, Some(on_unix_signal), loop_.cast());
        g_unix_signal_add(2, Some(on_unix_signal), loop_.cast());
        g_signal_connect_data(
            bus.cast(),
            c"disconnected".as_ptr(),
            on_bus_disconnected as *const () as *const c_void,
            loop_.cast(),
            std::ptr::null(),
            0,
        );

        let conn = ibus_bus_get_connection(bus);
        let factory = ibus_factory_new(conn);
        let mut manager = Box::new(Manager { bus, counter: 0 });
        let mgr_ptr = &mut *manager as *mut Manager;
        g_signal_connect_data(
            factory.cast(),
            c"create-engine".as_ptr(),
            create_engine as *const () as *const c_void,
            mgr_ptr.cast(),
            std::ptr::null(),
            0,
        );

        let component = ibus_component_new(
            c"io.github.shakerbr.AccentHoldPlus".as_ptr(),
            c"Accent Hold Plus universal IBus engine".as_ptr(),
            c"1.0.0".as_ptr(),
            c"GPL-2.0".as_ptr(),
            c"Accent Hold Plus".as_ptr(),
            c"https://github.com/shakerbr/accent-hold-plus".as_ptr(),
            c"".as_ptr(),
            c"accent-hold-plus".as_ptr(),
        );
        let desc = ibus_engine_desc_new(
            c"accent-hold-plus:universal".as_ptr(),
            c"Accent Hold Plus (Universal)".as_ptr(),
            c"Universal zero-lag accent and symbol engine for any keyboard layout".as_ptr(),
            c"other".as_ptr(),
            c"GPL-2.0".as_ptr(),
            c"Accent Hold Plus".as_ptr(),
            c"preferences-desktop-keyboard-shortcuts-symbolic".as_ptr(),
            c"default".as_ptr(),
        );
        g_object_set(
            desc.cast(),
            c"symbol".as_ptr(),
            c"AH+".as_ptr(),
            c"rank".as_ptr(),
            0u32,
            std::ptr::null::<c_char>(),
        );
        ibus_component_add_engine(component, desc);
        ibus_bus_register_component(bus, component);
        ibus_bus_request_name(bus, c"io.github.shakerbr.AccentHoldPlus".as_ptr(), 0);

        g_main_loop_run(loop_);
        drop(Box::from_raw(mgr_ptr));
        g_main_loop_unref(loop_);
    }
}
