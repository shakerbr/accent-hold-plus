import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import * as IBusManager from 'resource:///org/gnome/shell/misc/ibusManager.js';
import * as KeyboardStatus from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PopupView} from './popupView.js';
import {isLayoutAllowed, isWindowExcluded} from './pressHold.js';
import {cursorRectUsable} from './placement.js';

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
        this._interfaceSettings = interfaceSettings;
        this._ = gettext || (s => s);
        this._popupView = new PopupView(settings, interfaceSettings, this._);
        this._timeoutId = 0;
        this._lastAnchor = {};
        this._dbus = null;
        this._mgr = IBusManager.getIBusManager();
        this._panelService = null;
        this._panelCursorRect = null;
        this._panelCursorWindow = null;
        this._lastRawCursorKey = '';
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
                this._detachPanelService();
        }, this);
        global.display.connectObject('notify::focus-window', () => {
            this._panelCursorRect = null;
            this._panelCursorWindow = global.display.focus_window;
            this._lastRawCursorKey = '';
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
            const rawKey = `a:${x},${y},${w},${h}`;
            if (rawKey === this._lastRawCursorKey && focusWindow === this._panelCursorWindow)
                return;
            this._lastRawCursorKey = rawKey;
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
                const rawKey = `r:${x},${y},${w},${h}`;
                if (rawKey === this._lastRawCursorKey && focusWindow === this._panelCursorWindow)
                    return;
                this._lastRawCursorKey = rawKey;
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

    _detachPanelService() {
        if (this._panelService) {
            try {
                this._panelService.disconnectObject(this);
            } catch {
                // Already disposed by IBus daemon restart.
            }
        }
        this._panelService = null;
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
        this._settings = null;
        this._interfaceSettings = null;
    }
}
