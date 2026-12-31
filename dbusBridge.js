import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import * as IBusManager from 'resource:///org/gnome/shell/misc/ibusManager.js';
import * as KeyboardStatus from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PopupView} from './popupView.js';
import {isLayoutAllowed, isWindowExcluded} from './pressHold.js';
import {cursorRectUsable} from './popupUtils.js';

export const UNIVERSAL_ENGINE = 'accent-hold-plus:universal';

const IFACE_XML = `
<node>
  <interface name="io.github.shakerbr.AccentHoldPlus">
    <method name="ShowPopup">
      <arg type="s" direction="in" name="payloadJson"/>
      <arg type="i" direction="in" name="cx"/>
      <arg type="i" direction="in" name="cy"/>
      <arg type="i" direction="in" name="cw"/>
      <arg type="i" direction="in" name="ch"/>
    </method>
    <method name="MoveSelection">
      <arg type="i" direction="in" name="index"/>
    </method>
    <method name="HidePopup"/>
    <method name="IsFocusExcluded">
      <arg type="b" direction="out" name="excluded"/>
    </method>
    <method name="GetContextState">
      <arg type="b" direction="out" name="excluded"/>
      <arg type="b" direction="out" name="layoutAllowed"/>
    </method>
    <method name="IsLayoutAllowed">
      <arg type="s" direction="in" name="layoutId"/>
      <arg type="b" direction="out" name="allowed"/>
    </method>
    <method name="SendBackspace">
      <arg type="i" direction="in" name="count"/>
    </method>
    <signal name="Picked">
      <arg type="i" name="index"/>
    </signal>
    <signal name="PageStepped">
      <arg type="i" name="delta"/>
    </signal>
    <signal name="CaseToggled"/>
    <signal name="ContextChanged">
      <arg type="b" name="layoutAllowed"/>
    </signal>
  </interface>
</node>`;

const BUS_PATH = '/io/github/shakerbr/AccentHoldPlus';

// Session D-Bus bridge letting the bundled zero-sudo IBus engine render its popup
// through the extension's native PopupView (with Blur my Shell Plus, themes, Unicode
// footer, page indicator styles, and click interactions).
export class DbusBridge {
    constructor(settings, interfaceSettings, gettext) {
        this._settings = settings;
        this._ = gettext || (s => s);
        this._popupView = new PopupView(settings, interfaceSettings, this._);
        this._timeoutId = 0;
        this._lastAnchor = {};
        this._dbus = null;
        this._virtualKbd = null;
        this._mgr = IBusManager.getIBusManager();
        this._panelService = null;
        this._panelCursorRect = null;
        this._panelCursorWindow = null;
        this._lastCursorKind = '';
        this._lastCursorX = 0;
        this._lastCursorY = 0;
        this._lastCursorW = 0;
        this._lastCursorH = 0;
        this._excludedApps = this._settings.get_strv('excluded-apps');
        this._layoutMode = this._settings.get_string('layout-mode');
        this._layouts = this._settings.get_strv('layouts');
        this._popupTimeoutMs = Math.max(1000, this._settings.get_int('popup-timeout-ms'));

        this._settings.connectObject(
            'changed::excluded-apps', () => { this._excludedApps = this._settings.get_strv('excluded-apps'); },
            'changed::layout-mode', () => { this._layoutMode = this._settings.get_string('layout-mode'); },
            'changed::layouts', () => { this._layouts = this._settings.get_strv('layouts'); },
            'changed::popup-timeout-ms', () => { this._popupTimeoutMs = Math.max(1000, this._settings.get_int('popup-timeout-ms')); },
            this);

        this._mgr.connectObject('ready', (_mgr, ready) => {
            if (ready)
                this._attachPanelService();
            else
                this._detachPanelService(true);
        }, this);
        global.display.connectObject('notify::focus-window', () => {
            this._panelCursorRect = null;
            this._panelCursorWindow = global.display.focus_window;
            this._lastCursorKind = '';
        }, this);
        this._attachPanelService();
        this._export();
    }

    _attachPanelService() {
        const ps = this._mgr?._panelService ?? null;
        if (ps === this._panelService)
            return;
        this._detachPanelService();
        if (!ps)
            return;
        this._panelService = ps;

        // Track both absolute and Wayland-relative IBus caret locations (matching GNOME Shell's
        // ibusCandidatePopup.js) because GTK3/GTK4 with GTK_IM_MODULE=ibus send set-cursor-location-relative.
        // Use connectObject so GJS automatically cleans up if IBus disposes PanelService on restart.
        ps.connectObject('set-cursor-location', (_ps, x, y, w, h) => {
            if (!x && !y && !w && !h)
                return;
            const focusWindow = global.display.focus_window;
            if (this._sameCursor('a', x, y, w, h, focusWindow))
                return;
            let rect = new Mtk.Rectangle({x, y, width: Math.max(0, w), height: Math.max(0, h)});
            if (!global.stage.key_focus && focusWindow?.protocol_to_stage_rect)
                rect = focusWindow.protocol_to_stage_rect(rect);
            this._panelCursorRect = {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
            this._panelCursorWindow = focusWindow;
        }, this);
        try {
            ps.connectObject('set-cursor-location-relative', (_ps, x, y, w, h) => {
                if (!x && !y && !w && !h)
                    return;
                const focusWindow = global.display.focus_window;
                if (!focusWindow)
                    return;
                if (this._sameCursor('r', x, y, w, h, focusWindow))
                    return;
                const windowActor = focusWindow.get_compositor_private?.();
                if (!windowActor)
                    return;
                let rect = new Mtk.Rectangle({x, y, width: Math.max(0, w), height: Math.max(0, h)});
                if (focusWindow.protocol_to_stage_rect)
                    rect = focusWindow.protocol_to_stage_rect(rect);
                const scale = (typeof windowActor.get_resource_scale === 'function'
                    ? windowActor.get_resource_scale()
                    : 1) || 1;
                this._panelCursorRect = {
                    x: windowActor.x + rect.x / scale,
                    y: windowActor.y + rect.y / scale,
                    width: rect.width / scale,
                    height: rect.height / scale,
                };
                this._panelCursorWindow = focusWindow;
            }, this);
        } catch {
            // Older IBus versions without set-cursor-location-relative.
        }
    }

    // Compare cursor tuples without allocating a key string on every IBus cursor update.
    _sameCursor(kind, x, y, w, h, focusWindow) {
        if (kind === this._lastCursorKind && x === this._lastCursorX && y === this._lastCursorY &&
            w === this._lastCursorW && h === this._lastCursorH &&
            focusWindow === this._panelCursorWindow)
            return true;
        this._lastCursorKind = kind;
        this._lastCursorX = x;
        this._lastCursorY = y;
        this._lastCursorW = w;
        this._lastCursorH = h;
        return false;
    }

    _detachPanelService(alreadyDisposed = false) {
        if (this._panelService && !alreadyDisposed) {
            try {
                this._panelService.disconnectObject(this);
            } catch {
                // Already disposed by IBus daemon restart.
            }
        }
        this._panelService = null;
        this._panelCursorRect = null;
        this._lastCursorKind = '';
    }

    getCaretRect() {
        const window = global.display.focus_window;
        const frame = window ? window.get_frame_rect() : null;
        if (this._panelCursorRect && this._panelCursorWindow === window && cursorRectUsable(this._panelCursorRect, frame))
            return this._panelCursorRect;
        return null;
    }

    _export() {
        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE_XML, this);
        this._dbus.export(Gio.DBus.session, BUS_PATH);
    }

    _anchorFromCoords(cx, cy, cw, ch) {
        const window = global.display.focus_window;
        const frame = window ? window.get_frame_rect() : null;
        let rect = this.getCaretRect();

        if (!rect && (cx > 0 || cy > 0)) {
            let candidate = new Mtk.Rectangle({x: cx, y: cy, width: Math.max(0, cw), height: Math.max(0, ch)});
            if (!global.stage.key_focus && window?.protocol_to_stage_rect)
                candidate = window.protocol_to_stage_rect(candidate);
            const absRect = {x: candidate.x, y: candidate.y, width: candidate.width, height: candidate.height};
            if (cursorRectUsable(absRect, frame)) {
                rect = absRect;
            } else if (window) {
                // Fallback if an engine callback delivered window-relative coordinates.
                const windowActor = window.get_compositor_private?.();
                const scale = (typeof windowActor?.get_resource_scale === 'function'
                    ? windowActor.get_resource_scale()
                    : 1) || 1;
                const relRect = {
                    x: (windowActor?.x ?? frame?.x ?? 0) + candidate.x / scale,
                    y: (windowActor?.y ?? frame?.y ?? 0) + candidate.y / scale,
                    width: candidate.width / scale,
                    height: candidate.height / scale,
                };
                if (cursorRectUsable(relRect, frame))
                    rect = relRect;
            }
        }

        if (!rect && Main.inputMethod._cursorRect && cursorRectUsable(Main.inputMethod._cursorRect, frame))
            rect = Main.inputMethod._cursorRect;
        return {
            rect,
            frame,
            pointer: global.get_pointer(),
        };
    }

    ShowPopup(payloadJson, cx, cy, cw, ch) {
        try {
            const payload = JSON.parse(payloadJson);
            this._removeTimeout();
            this._lastAnchor = this._anchorFromCoords(cx, cy, cw, ch);
            this._popupView.showVariants(payload, {
                onPick: idx => this._dbus?.emit_signal('Picked', new GLib.Variant('(i)', [idx])),
                onStepPage: delta => this._dbus?.emit_signal('PageStepped', new GLib.Variant('(i)', [delta])),
                onToggleCase: () => this._dbus?.emit_signal('CaseToggled', null),
            }, this._lastAnchor);

            this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._popupTimeoutMs, () => {
                this._timeoutId = 0;
                this.HidePopup();
                return GLib.SOURCE_REMOVE;
            });
        } catch (e) {
            logError(e, 'accent-hold-plus: D-Bus ShowPopup');
            this.HidePopup();
        }
    }

    MoveSelection(index) {
        try {
            this._popupView?.updateSelection(index, this._lastAnchor);
        } catch (e) {
            logError(e, 'accent-hold-plus: D-Bus MoveSelection');
        }
    }

    HidePopup() {
        this._removeTimeout();
        this._popupView?.destroy();
    }

    IsFocusExcluded() {
        return isWindowExcluded(global.display.focus_window, this._excludedApps);
    }

    GetContextState() {
        const excluded = this.IsFocusExcluded();
        const source = KeyboardStatus.getInputSourceManager().currentSource;
        const allowed = isLayoutAllowed(this._layoutMode, this._layouts, source);
        return [excluded, allowed];
    }

    notifyContextChanged(layoutAllowed) {
        this._dbus?.emit_signal('ContextChanged', new GLib.Variant('(b)', [Boolean(layoutAllowed)]));
    }

    IsLayoutAllowed(layoutId) {
        return isLayoutAllowed(this._layoutMode, this._layouts, {type: 'xkb', id: layoutId, xkbId: layoutId});
    }

    SendBackspace(count) {
        const n = Math.max(1, Math.min(8, Number(count) || 1));
        if (!this._virtualKbd) {
            const seat = global.stage.context.get_backend().get_default_seat();
            this._virtualKbd = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        }
        const baseTime = GLib.get_monotonic_time();
        const {PRESSED, RELEASED} = Clutter.KeyState;
        for (let i = 0; i < n; i++) {
            this._virtualKbd.notify_keyval(baseTime + i * 2000, Clutter.KEY_BackSpace, PRESSED);
            this._virtualKbd.notify_keyval(baseTime + i * 2000 + 1000, Clutter.KEY_BackSpace, RELEASED);
        }
    }

    _removeTimeout() {
        if (this._timeoutId) {
            GLib.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }
    }

    destroy() {
        this.HidePopup();
        this._popupView?.dispose();
        this._detachPanelService();
        this._settings?.disconnectObject(this);
        this._mgr?.disconnectObject(this);
        global.display.disconnectObject(this);
        this._panelCursorRect = null;
        this._panelCursorWindow = null;
        this._lastCursorKind = '';
        this._mgr = null;
        if (this._dbus) {
            try {
                this._dbus.unexport();
            } catch {
                // Already unexported.
            }
            this._dbus = null;
        }
        this._popupView = null;
        this._virtualKbd = null;
        this._settings = null;
    }
}

// Transparently redirects any allowed GNOME 'xkb:*' source to accent-hold-plus:universal
// while leaving org.gnome.desktop.input-sources 100% native (zero hardcoded languages).
export class IbusRedirect {
    constructor(settings, onContextChanged = null) {
        this._settings = settings;
        this._onContextChanged = onContextChanged;
        this._mgr = IBusManager.getIBusManager();
        this._origSetEngine = null;
        this._hadOwnSetEngine = false;
        this._lastRequested = null;
        this._activeRedirect = false;
        this._activeLayoutKey = null;
        this._inFlight = null;
        this._inFlightTarget = null;
        this._pendingTarget = null;

        this._hadOwnSetEngine = Object.prototype.hasOwnProperty.call(this._mgr, 'setEngine');
        this._origSetEngine = this._mgr.setEngine;
        this._mgr.setEngine = async id => this._routeEngine(id);

        this._mgr.connectObject('ready', (_m, ready) => { if (ready) this.syncCurrentSource(); }, this);
        this._settings.connectObject(
            'changed::press-and-hold', () => this.syncCurrentSource(),
            'changed::paused', () => this.syncCurrentSource(),
            'changed::layout-mode', () => this.syncCurrentSource(),
            'changed::layouts', () => this.syncCurrentSource(),
            this);
        this.syncCurrentSource();
    }

    _routeEngine(id) {
        const {target, layoutKey, redirected} = this._resolveTarget(id);
        this._lastRequested = id;
        this._activeRedirect = redirected;
        this._activeLayoutKey = redirected ? layoutKey : null;
        this._onContextChanged?.(redirected);
        return this._applySerialized(target);
    }

    async _applySerialized(target) {
        if (!this._origSetEngine || !target)
            return;
        if (this._inFlight) {
            if (this._inFlightTarget !== target || this._pendingTarget)
                this._pendingTarget = target;
            return this._inFlight;
        }
        if (this._mgr?._currentEngineName === target)
            return;
        this._inFlightTarget = target;
        this._inFlight = Promise.resolve(this._origSetEngine.call(this._mgr, target))
            .catch(() => {})
            .finally(() => {
                this._inFlight = null;
                this._inFlightTarget = null;
                const next = this._pendingTarget;
                this._pendingTarget = null;
                if (next && this._origSetEngine && this._mgr?._currentEngineName !== next)
                    this._applySerialized(next);
            });
        return this._inFlight;
    }

    _resolveTarget(engineId) {
        if (!this._settings || !engineId?.startsWith('xkb:') ||
            !this._settings.get_boolean('press-and-hold') || this._settings.get_boolean('paused'))
            return {target: engineId, layoutKey: null, redirected: false};
        const [, name = '', variant = ''] = engineId.split(':');
        const layoutKey = name ? (variant ? `${name}+${variant}` : name) : null;
        if (!layoutKey || !isLayoutAllowed(
            this._settings.get_string('layout-mode'), this._settings.get_strv('layouts'),
            {type: 'xkb', id: layoutKey, xkbId: layoutKey},
        ) || !this._mgr.getEngineDesc(UNIVERSAL_ENGINE))
            return {target: engineId, layoutKey, redirected: false};
        return {target: UNIVERSAL_ENGINE, layoutKey, redirected: true};
    }

    isActiveFor(source) {
        const cur = this._mgr?._currentEngineName;
        return Boolean(
            source?.type === 'xkb' && this._activeRedirect &&
            this._activeLayoutKey === source.id && (!cur || cur === UNIVERSAL_ENGINE),
        );
    }

    syncCurrentSource() {
        const mgr = KeyboardStatus.getInputSourceManager();
        const src = mgr.currentSource;
        let nativeId = this._lastRequested;
        if (src?.type === 'ibus') {
            nativeId = src.id;
        } else if (src?.type === 'xkb') {
            const [name, variant = ''] = src.id.split('+');
            const lang = mgr._xkbInfo?.get_languages_for_layout?.(src.id)?.[0] ?? 'eng';
            nativeId = `xkb:${name}:${variant}:${lang}`;
        }
        if (nativeId && this._origSetEngine)
            this._routeEngine(nativeId);
    }

    destroy() {
        this._settings?.disconnectObject(this);
        this._mgr?.disconnectObject(this);
        this._pendingTarget = this._inFlight = this._inFlightTarget = null;
        const orig = this._origSetEngine;
        const restoreId = this._activeRedirect ? this._lastRequested : null;
        if (orig) {
            if (this._hadOwnSetEngine)
                this._mgr.setEngine = orig;
            else
                delete this._mgr.setEngine;
            this._origSetEngine = null;
            if (restoreId)
                Promise.resolve(orig.call(this._mgr, restoreId)).catch(() => {});
        }
        this._activeRedirect = false;
        this._activeLayoutKey = this._lastRequested = this._onContextChanged = this._settings = this._mgr = null;
    }
}
