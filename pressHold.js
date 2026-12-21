import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import IBus from 'gi://IBus';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as KeyboardStatus from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import {HoldMachine, IDLE, SHORTCUT_MASK, describeKey, snapshotSurrounding, planReplacement, installKeyFilter} from './holdMachine.js';
import {recordRecentPick} from './characterSets.js';
import {PopupView} from './popupView.js';

const BACKSPACE_EVCODE = 14;
const RELEASE_MASK = 1 << 30;

export function isLayoutAllowed(layoutMode, customLayouts, source) {
    if (layoutMode === 'disabled')
        return false;
    if (!source || source.type !== 'xkb')
        return false;
    if (layoutMode === 'custom') {
        const list = Array.isArray(customLayouts) ? customLayouts : [];
        return list.includes(source.id) || list.includes(source.xkbId);
    }
    return true;
}

export function isWindowExcluded(window, excludedApps) {
    if (!window || !Array.isArray(excludedApps) || excludedApps.length === 0)
        return false;
    const candidates = new Set();
    const push = val => {
        if (!val || typeof val !== 'string')
            return;
        const norm = val.trim().toLowerCase();
        if (!norm)
            return;
        candidates.add(norm);
        if (norm.endsWith('.desktop'))
            candidates.add(norm.slice(0, -8));
    };
    push(window.get_wm_class?.());
    push(window.get_wm_class_instance?.());
    push(window.get_gtk_application_id?.());
    return excludedApps.some(entry => {
        const norm = (entry ?? '').trim().toLowerCase();
        if (!norm)
            return false;
        const stripped = norm.endsWith('.desktop') ? norm.slice(0, -8) : norm;
        return candidates.has(norm) || candidates.has(stripped);
    });
}

export class PressHold {
    constructor(settings, interfaceSettings, getTable, gettext, isIbusRedirectActive = () => false) {
        this._settings = settings;
        this._interfaceSettings = interfaceSettings;
        this._getTable = getTable;
        this._ = gettext || (s => s);
        this._getTable = getTable;
        this._isIbusRedirectActive = isIbusRedirectActive;
        this._focusExcluded = false;
        this._machine = new HoldMachine(getTable, {
            activationMode: () => this._activationMode,
            pickMode: () => this._pickMode,
            spaceWhenOpen: () => this._spaceWhenOpen,
            spaceMinHoldMs: () => this._spaceMinHoldMs,
            spaceMaxHoldMs: () => this._spaceMaxHoldMs,
            shiftCaseToggle: () => this._shiftCaseToggle,
            useNumberKeys: () => this._useNumberKeys,
            wrapNavigation: () => this._wrapNavigation,
            pageSize: () => this._pageSize,
        });
        this._popupView = new PopupView(settings, interfaceSettings, this._);
        this._holdId = 0;
        this._commitId = 0;
        this._timeoutId = 0;
        this._armSnapshot = null;
        this._armWindow = null;
        this._patch = null;

        this._settings.connectObject(
            'changed::press-and-hold', () => this._readSettings(),
            'changed::paused', () => this._readSettings(),
            'changed::layout-mode', () => this._readSettings(),
            'changed::layouts', () => this._readSettings(),
            'changed::excluded-apps', () => this._readSettings(),
            'changed::activation-mode', () => this._readSettings(),
            'changed::pick-mode', () => this._readSettings(),
            'changed::space-when-open', () => this._readSettings(),
            'changed::space-min-hold-ms', () => this._readSettings(),
            'changed::space-max-hold-ms', () => this._readSettings(),
            'changed::shift-case-toggle', () => this._readSettings(),
            'changed::use-number-keys', () => this._readSettings(),
            'changed::wrap-navigation', () => this._readSettings(),
            'changed::page-size', () => this._readSettings(),
            'changed::terminal-commit-delay-ms', () => this._readSettings(),
            'changed::hold-ms', () => this._readSettings(),
            'changed::popup-timeout-ms', () => this._readSettings(),
            this);
        this._readSettings();

        this._staleRect = Main.inputMethod._cursorRect;
        global.display.connectObject('notify::focus-window', () => {
            this._staleRect = Main.inputMethod._cursorRect;
            this._focusExcluded = isWindowExcluded(global.display.focus_window, this._excludedApps);
            this._cancel();
        }, this);
    }

    destroy() {
        this._settings?.disconnectObject(this);
        this._uninstall();
        global.display.disconnectObject(this);
        this._cancel();
        this._popupView?.dispose();
        this._removeSource('_holdId');
        this._removeSource('_commitId');
        this._popupView = null;
        this._settings = null;
        this._interfaceSettings = null;
    }

    _readSettings() {
        this._layoutMode = this._settings.get_string('layout-mode');
        this._layouts = this._settings.get_strv('layouts');
        this._excludedApps = this._settings.get_strv('excluded-apps');
        this._focusExcluded = isWindowExcluded(global.display.focus_window, this._excludedApps);
        this._activationMode = this._settings.get_string('activation-mode');
        this._pickMode = this._settings.get_string('pick-mode');
        this._spaceWhenOpen = this._settings.get_string('space-when-open');
        this._spaceMinHoldMs = this._settings.get_int('space-min-hold-ms');
        this._spaceMaxHoldMs = this._settings.get_int('space-max-hold-ms');
        this._shiftCaseToggle = this._settings.get_boolean('shift-case-toggle');
        this._useNumberKeys = this._settings.get_boolean('use-number-keys');
        this._wrapNavigation = this._settings.get_boolean('wrap-navigation');
        this._pageSize = this._settings.get_int('page-size');
        this._commitDelayMs = this._settings.get_int('terminal-commit-delay-ms');
        this._holdMs = this._settings.get_int('hold-ms');
        this._popupTimeoutMs = Math.max(1000, this._settings.get_int('popup-timeout-ms'));

        if (this._settings.get_boolean('press-and-hold') &&
            !this._settings.get_boolean('paused'))
            this._install();
        else
            this._uninstall();
    }

    _install() {
        if (this._patch)
            return;
        this._patch = installKeyFilter(IBus.InputContext.prototype,
            (keyval, keycode, state) => this._filter(keyval, keycode, state));
    }

    _uninstall() {
        if (!this._patch)
            return;
        this._patch.remove();
        this._patch = null;
        this._cancel();
    }

    _filter(keyval, keycode, state) {
        try {
            if (!this._settings || !this._active())
                return false;
            const machine = this._machine;
            const release = (state & RELEASE_MASK) !== 0;
            if (release && machine.state === IDLE && machine._swallowed.size === 0)
                return false;
            const unicode = IBus.keyval_to_unicode(keyval);
            if (machine.state === IDLE && machine._swallowed.size === 0) {
                if ((state & SHORTCUT_MASK) !== 0)
                    return false;
                const ch = typeof unicode === 'number'
                    ? (unicode > 0 ? String.fromCodePoint(unicode) : '')
                    : (unicode || '');
                if (!ch || !this._getTable()[ch])
                    return false;
            }
            const nowMs = Math.floor(GLib.get_monotonic_time() / 1000);
            const result = machine.key(describeKey(keyval, keycode, state,
                IBus.keyval_name(keyval) || '', unicode), nowMs);
            if (result.actions.length > 0)
                this._run(result.actions);
            return result.consumed;
        } catch (e) {
            logError(e, 'accent-hold-plus: press-and-hold');
            this._cancel();
            return false;
        }
    }

    _active() {
        const source = KeyboardStatus.getInputSourceManager().currentSource;
        // Skip immediately when the universal IBus engine is already serving this layout.
        if (this._isIbusRedirectActive(source))
            return false;
        if (this._focusExcluded)
            return false;
        return isLayoutAllowed(this._layoutMode, this._layouts, source);
    }

    _anchorArgs() {
        const rect = Main.inputMethod._cursorRect;
        const window = global.display.focus_window;
        const frame = window ? window.get_frame_rect() : null;
        return {
            rect: rect === this._staleRect ? null : rect,
            frame,
            pointer: global.get_pointer(),
        };
    }

    _run(actions) {
        for (const [kind, ...args] of actions) {
            if (kind === 'track') {
                this._removeSource('_holdId');
                this._armSnapshot = snapshotSurrounding(Main.inputMethod.getSurroundingText());
                this._armWindow = global.display.focus_window;
            } else if (kind === 'arm') {
                this._removeSource('_holdId');
                this._armSnapshot = snapshotSurrounding(Main.inputMethod.getSurroundingText());
                this._armWindow = global.display.focus_window;
                this._holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._holdMs, () => {
                    this._holdId = 0;
                    this._run(this._machine.holdElapsed());
                    return GLib.SOURCE_REMOVE;
                });
            } else if (kind === 'disarm') {
                this._removeSource('_holdId');
            } else if (kind === 'release') {
                this._forwardRelease(args[0]);
            } else if (kind === 'show') {
                this._show(args[0]);
            } else if (kind === 'move') {
                this._popupView?.updateSelection(args[0], this._anchorArgs());
            } else if (kind === 'hide') {
                this._hide();
            } else if (kind === 'replace') {
                this._replace(...args);
            }
        }
    }

    _cancel() {
        this._run(this._machine.cancel());
        this._removeSource('_commitId');
        this._armWindow = null;
    }

    _show(payload) {
        this._removeSource('_timeoutId');
        this._popupView?.showVariants(payload, {
            onPick: idx => this._run(this._machine.candidateClicked(idx)),
            onStepPage: delta => this._run(this._machine.stepPage(delta)),
            onToggleCase: () => this._run(this._machine.toggleCase()),
        }, this._anchorArgs());

        this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._popupTimeoutMs, () => {
            this._timeoutId = 0;
            this._cancel();
            return GLib.SOURCE_REMOVE;
        });
    }

    _hide() {
        this._removeSource('_timeoutId');
        this._popupView?.destroy();
    }

    _forwardRelease(key) {
        const im = Main.inputMethod;
        const time = global.display.get_current_time_roundtrip();
        im.forward_key(key.keyval, key.keycode + 8,
            key.state & Clutter.ModifierType.MODIFIER_MASK, time, false);
    }

    _replace(base, text) {
        recordRecentPick(this._settings, this._getTable(), base, text);
        const im = Main.inputMethod;
        const window = this._armWindow;
        const before = this._armSnapshot;
        this._armWindow = null;
        this._armSnapshot = null;
        if (global.display.focus_window !== window)
            return;
        const now = snapshotSurrounding(im.getSurroundingText());
        const {strategy, count} = planReplacement(before, now, base);
        if (strategy === 'delete_surrounding' && count > 0) {
            im.delete_surrounding(-count, count);
            im.commit(text);
            return;
        }
        if (strategy === 'sentinel_delete') {
            im.commit('\u00A0');
            im.delete_surrounding(-count, count);
            im.commit(text);
            return;
        }
        const time = global.display.get_current_time_roundtrip();
        const code = BACKSPACE_EVCODE + 8;
        for (let i = 0; i < Math.max(1, count); i++) {
            im.forward_key(Clutter.KEY_BackSpace, code, 0, time, true);
            im.forward_key(Clutter.KEY_BackSpace, code, 0, time, false);
        }
        this._removeSource('_commitId');
        const delay = Math.max(20, Math.min(250, this._commitDelayMs || 70));
        this._commitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._commitId = 0;
            if (global.display.focus_window === window)
                im.commit(text);
            return GLib.SOURCE_REMOVE;
        });
    }

    _removeSource(field) {
        if (this[field]) {
            GLib.source_remove(this[field]);
            this[field] = 0;
        }
    }
}
