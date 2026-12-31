#![allow(non_camel_case_types, non_snake_case, dead_code)]

use std::ffi::{c_char, c_int, c_uint, c_ulong, c_void};

pub type gboolean = c_int;
pub type gpointer = *mut c_void;
pub type GQuark = u32;

#[repr(C)]
pub struct GError {
    pub domain: GQuark,
    pub code: c_int,
    pub message: *mut c_char,
}

pub enum GVariant {}
pub enum GVariantType {}
pub enum GSettings {}
pub enum GSettingsSchema {}
pub enum GSettingsSchemaSource {}
pub enum GDBusConnection {}
pub enum GAsyncResult {}
pub enum GMainLoop {}
pub enum IBusBus {}
pub enum IBusComponent {}
pub enum IBusEngine {}
pub enum IBusEngineDesc {}
pub enum IBusFactory {}
pub enum IBusText {}
pub enum IBusLookupTable {}

pub type GSourceFunc = Option<unsafe extern "C" fn(gpointer) -> gboolean>;
pub type GAsyncReadyCallback =
    Option<unsafe extern "C" fn(*mut GDBusConnection, *mut GAsyncResult, gpointer)>;
pub type GDBusSignalCallback = Option<
    unsafe extern "C" fn(
        *mut GDBusConnection,
        *const c_char,
        *const c_char,
        *const c_char,
        *const c_char,
        *mut GVariant,
        gpointer,
    ),
>;
pub type GDestroyNotify = Option<unsafe extern "C" fn(gpointer)>;

extern "C" {
    // GLib
    pub fn g_free(mem: gpointer);
    pub fn g_strfreev(str_array: *mut *mut c_char);
    pub fn g_error_free(error: *mut GError);
    pub fn g_get_monotonic_time() -> i64;
    pub fn g_get_user_data_dir() -> *const c_char;
    pub fn g_timeout_add(interval: c_uint, function: GSourceFunc, data: gpointer) -> c_uint;
    pub fn g_source_remove(source_id: c_uint) -> gboolean;
    pub fn g_unix_signal_add(
        signum: c_int,
        handler: GSourceFunc,
        user_data: gpointer,
    ) -> c_uint;
    pub fn g_main_loop_new(context: gpointer, is_running: gboolean) -> *mut GMainLoop;
    pub fn g_main_loop_run(loop_: *mut GMainLoop);
    pub fn g_main_loop_quit(loop_: *mut GMainLoop);
    pub fn g_main_loop_unref(loop_: *mut GMainLoop);
    pub fn g_variant_new(format_string: *const c_char, ...) -> *mut GVariant;
    pub fn g_variant_get(value: *mut GVariant, format_string: *const c_char, ...);
    pub fn g_variant_unref(value: *mut GVariant);
    pub fn g_variant_ref_sink(value: *mut GVariant) -> *mut GVariant;
    pub fn g_variant_type_new(type_string: *const c_char) -> *mut GVariantType;
    pub fn g_variant_type_free(type_: *mut GVariantType);

    // GObject
    pub fn g_signal_connect_data(
        instance: gpointer,
        detailed_signal: *const c_char,
        c_handler: *const c_void,
        data: gpointer,
        destroy_data: *const c_void,
        connect_flags: c_uint,
    ) -> c_ulong;
    pub fn g_signal_handler_disconnect(instance: gpointer, handler_id: c_ulong);
    pub fn g_signal_handlers_block_matched(
        instance: gpointer,
        mask: c_uint,
        signal_id: c_uint,
        detail: GQuark,
        closure: gpointer,
        func: gpointer,
        data: gpointer,
    ) -> c_uint;
    pub fn g_signal_handlers_unblock_matched(
        instance: gpointer,
        mask: c_uint,
        signal_id: c_uint,
        detail: GQuark,
        closure: gpointer,
        func: gpointer,
        data: gpointer,
    ) -> c_uint;
    pub fn g_object_ref(object: gpointer) -> gpointer;
    pub fn g_object_unref(object: gpointer);
    pub fn g_object_ref_sink(object: gpointer) -> gpointer;
    pub fn g_object_set_data_full(
        object: gpointer,
        key: *const c_char,
        data: gpointer,
        destroy: GDestroyNotify,
    );
    pub fn g_object_set(object: gpointer, first_property_name: *const c_char, ...);

    // GIO
    pub fn g_settings_schema_source_get_default() -> *mut GSettingsSchemaSource;
    pub fn g_settings_schema_source_new_from_directory(
        directory: *const c_char,
        parent: *mut GSettingsSchemaSource,
        trusted: gboolean,
        error: *mut *mut GError,
    ) -> *mut GSettingsSchemaSource;
    pub fn g_settings_schema_source_lookup(
        source: *mut GSettingsSchemaSource,
        schema_id: *const c_char,
        recursive: gboolean,
    ) -> *mut GSettingsSchema;
    pub fn g_settings_schema_source_unref(source: *mut GSettingsSchemaSource);
    pub fn g_settings_schema_unref(schema: *mut GSettingsSchema);
    pub fn g_settings_new_full(
        schema: *mut GSettingsSchema,
        backend: gpointer,
        path: *const c_char,
    ) -> *mut GSettings;
    pub fn g_settings_get_boolean(settings: *mut GSettings, key: *const c_char) -> gboolean;
    pub fn g_settings_get_int(settings: *mut GSettings, key: *const c_char) -> c_int;
    pub fn g_settings_get_string(settings: *mut GSettings, key: *const c_char) -> *mut c_char;
    pub fn g_settings_get_strv(settings: *mut GSettings, key: *const c_char) -> *mut *mut c_char;
    pub fn g_settings_set_string(
        settings: *mut GSettings,
        key: *const c_char,
        value: *const c_char,
    ) -> gboolean;
    pub fn g_bus_get_sync(
        bus_type: c_int,
        cancellable: gpointer,
        error: *mut *mut GError,
    ) -> *mut GDBusConnection;
    pub fn g_dbus_connection_call_sync(
        connection: *mut GDBusConnection,
        bus_name: *const c_char,
        object_path: *const c_char,
        interface_name: *const c_char,
        method_name: *const c_char,
        parameters: *mut GVariant,
        reply_type: *const GVariantType,
        flags: c_int,
        timeout_msec: c_int,
        cancellable: gpointer,
        error: *mut *mut GError,
    ) -> *mut GVariant;
    pub fn g_dbus_connection_call(
        connection: *mut GDBusConnection,
        bus_name: *const c_char,
        object_path: *const c_char,
        interface_name: *const c_char,
        method_name: *const c_char,
        parameters: *mut GVariant,
        reply_type: *const GVariantType,
        flags: c_int,
        timeout_msec: c_int,
        cancellable: gpointer,
        callback: GAsyncReadyCallback,
        user_data: gpointer,
    );
    pub fn g_dbus_connection_call_finish(
        connection: *mut GDBusConnection,
        res: *mut GAsyncResult,
        error: *mut *mut GError,
    ) -> *mut GVariant;
    pub fn g_dbus_connection_signal_subscribe(
        connection: *mut GDBusConnection,
        sender: *const c_char,
        interface_name: *const c_char,
        member: *const c_char,
        object_path: *const c_char,
        arg0: *const c_char,
        flags: c_int,
        callback: GDBusSignalCallback,
        user_data: gpointer,
        user_data_free_func: GDestroyNotify,
    ) -> c_uint;
    pub fn g_dbus_connection_signal_unsubscribe(
        connection: *mut GDBusConnection,
        subscription_id: c_uint,
    );

    // IBus 1.0 runtime
    pub fn ibus_init();
    pub fn ibus_bus_new() -> *mut IBusBus;
    pub fn ibus_bus_is_connected(bus: *mut IBusBus) -> gboolean;
    pub fn ibus_bus_get_connection(bus: *mut IBusBus) -> *mut GDBusConnection;
    pub fn ibus_bus_register_component(bus: *mut IBusBus, component: *mut IBusComponent) -> gboolean;
    pub fn ibus_bus_request_name(
        bus: *mut IBusBus,
        name: *const c_char,
        flags: u32,
    ) -> u32;
    pub fn ibus_factory_new(connection: *mut GDBusConnection) -> *mut IBusFactory;
    pub fn ibus_component_new(
        name: *const c_char,
        description: *const c_char,
        version: *const c_char,
        license: *const c_char,
        author: *const c_char,
        homepage: *const c_char,
        command_line: *const c_char,
        textdomain: *const c_char,
    ) -> *mut IBusComponent;
    pub fn ibus_component_add_engine(component: *mut IBusComponent, desc: *mut IBusEngineDesc);
    pub fn ibus_engine_desc_new(
        name: *const c_char,
        longname: *const c_char,
        description: *const c_char,
        language: *const c_char,
        license: *const c_char,
        author: *const c_char,
        icon: *const c_char,
        layout: *const c_char,
    ) -> *mut IBusEngineDesc;
    pub fn ibus_engine_new(
        engine_name: *const c_char,
        object_path: *const c_char,
        connection: *mut GDBusConnection,
    ) -> *mut IBusEngine;
    pub fn ibus_engine_commit_text(engine: *mut IBusEngine, text: *mut IBusText);
    pub fn ibus_engine_delete_surrounding_text(
        engine: *mut IBusEngine,
        offset: c_int,
        nchars: c_uint,
    );
    pub fn ibus_engine_get_surrounding_text(
        engine: *mut IBusEngine,
        text: *mut *mut IBusText,
        cursor_pos: *mut c_uint,
        anchor_pos: *mut c_uint,
    );
    pub fn ibus_engine_forward_key_event(
        engine: *mut IBusEngine,
        keyval: c_uint,
        keycode: c_uint,
        state: c_uint,
    );
    pub fn ibus_engine_update_lookup_table(
        engine: *mut IBusEngine,
        table: *mut IBusLookupTable,
        visible: gboolean,
    );
    pub fn ibus_engine_hide_lookup_table(engine: *mut IBusEngine);
    pub fn ibus_text_new_from_string(str_: *const c_char) -> *mut IBusText;
    pub fn ibus_text_get_text(text: *mut IBusText) -> *const c_char;
    pub fn ibus_lookup_table_new(
        page_size: c_uint,
        cursor_pos: c_uint,
        cursor_visible: gboolean,
        round: gboolean,
    ) -> *mut IBusLookupTable;
    pub fn ibus_lookup_table_clear(table: *mut IBusLookupTable);
    pub fn ibus_lookup_table_append_candidate(table: *mut IBusLookupTable, text: *mut IBusText);
    pub fn ibus_lookup_table_set_cursor_pos(table: *mut IBusLookupTable, cursor_pos: c_uint);
    pub fn ibus_keyval_to_unicode(keyval: c_uint) -> u32;
    pub fn ibus_keyval_from_name(keyval_name: *const c_char) -> c_uint;
    pub fn ibus_keyval_name(keyval: c_uint) -> *const c_char;
    pub fn ibus_get_local_machine_id() -> *const c_char;
}
