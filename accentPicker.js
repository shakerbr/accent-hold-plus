import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as KeyboardStatus from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import {alternateCaseChar, effectivePageSize, MAX_DIGIT_LABELS} from './holdMachine.js';
import {recordRecentPick} from './characterSets.js';
import {isLayoutAllowed} from './pressHold.js';
import {PasteInsert} from './pasteInsert.js';
import {PopupView} from './popupView.js';

const FOCUS_POLL_MS = 20;
const FOCUS_POLL_MAX = 15;
const PASTE_DELAY_MS = 80;

export class AccentPicker {
    constructor(settings, interfaceSettings, getTable, gettext, getCaretRect = () => null) {
        this._settings = settings;
        this._getTable = getTable;
        this._ = gettext || (s => s);
        this._getCaretRect = getCaretRect;

        this._popupView = new PopupView(settings, interfaceSettings, this._);
        this._actor = null;
        this._grab = null;
        this._phase = null;        // 'await-letter' | 'variants'
        this._base = '';
        this._variants = [];
        this._index = 0;
        this._pageSize = 9;
        this._shiftTapPending = false;
        this._timeoutId = 0;
        this._delayId = 0;
        this._commitId = 0;
        this._window = null;
        this._usesIm = false;
        this._anchorArgs = {};
        this._paste = new PasteInsert();
        this._staleRect = Main.inputMethod._cursorRect;
        this._shiftCaseToggle = settings.get_boolean('shift-case-toggle');
        this._useNumberKeys = settings.get_boolean('use-number-keys');
        this._wrapNavigation = settings.get_boolean('wrap-navigation');

        this._settings.connectObject(
            'changed::shift-case-toggle', () => {
                this._shiftCaseToggle = this._settings?.get_boolean('shift-case-toggle') ?? false;
            },
            'changed::use-number-keys', () => {
                this._useNumberKeys = this._settings?.get_boolean('use-number-keys') ?? true;
            },
            'changed::wrap-navigation', () => {
                this._wrapNavigation = this._settings?.get_boolean('wrap-navigation') ?? true;
            },
            this);
        global.display.connectObject('notify::focus-window', () => {
            this._staleRect = Main.inputMethod._cursorRect;
        }, this);
    }

    start() {
        if (this._actor || this._delayId)
            return;
        if (!this._layoutAllowed())
            return;

        const delay = Math.max(0, this._settings.get_int('delay-ms'));
        if (delay === 0) {
            this._open();
            return;
        }
        this._delayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._delayId = 0;
            this._open();
            return GLib.SOURCE_REMOVE;
        });
    }

    _layoutAllowed() {
        const mode = this._settings.get_string('layout-mode');
        const list = this._settings.get_strv('layouts');
        const cur = KeyboardStatus.getInputSourceManager().currentSource;
        if (mode === 'enabled')
            return true;
        if (mode === 'disabled')
            return false;
        if (!cur)
            return false;
        if (cur.type === 'ibus' && (cur.id ?? '').startsWith('accent-hold-plus:'))
            return isLayoutAllowed(mode, list, {type: 'xkb', id: cur.id, xkbId: cur.xkbId});
        return isLayoutAllowed(mode, list, cur);
    }

    _captureAnchor() {
        const panelRect = this._getCaretRect?.() ?? null;
        const rect = Main.inputMethod._cursorRect;
        const window = global.display.focus_window;
        const frame = window ? window.get_frame_rect() : null;
        return {
            rect: panelRect ?? (rect === this._staleRect ? null : rect),
            frame,
            pointer: global.get_pointer(),
        };
    }

    _attachModal(actor) {
        if (!actor) {
            this._close();
            return false;
        }
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        this._actor = actor;
        this._grab = Main.pushModal(actor, {actionMode: Shell.ActionMode.NORMAL});
        if (!this._grab) {
            this._close();
            return false;
        }
        try {
            actor.grab_key_focus();
            actor.connectObject(
                'key-press-event', (_a, e) => this._onKeyPress(e),
                'key-release-event', (_a, e) => this._onKeyRelease(e),
                this);
        } catch (e) {
            logError(e, 'accent-hold-plus: shortcut attach');
            this._close();
            return false;
        }
        return true;
    }

    _open() {
        if (this._actor)
            return;

        this._phase = 'await-letter';
        this._base = '';
        this._variants = [];
        this._index = 0;
        this._pageSize = this._settings.get_int('page-size');
        this._shiftTapPending = false;
        this._window = global.display.focus_window;
        this._usesIm = !!Main.inputMethod.currentFocus;
        this._anchorArgs = this._captureAnchor();

        const actor = this._popupView.showHint(this._('Type a key…'), this._anchorArgs);
        if (!this._attachModal(actor))
            return;

        this._armTimeout();
    }

    _armTimeout() {
        const timeout = Math.max(1000, this._settings.get_int('popup-timeout-ms'));
        this._removeSource('_timeoutId');
        this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeout, () => {
            this._timeoutId = 0;
            this._close();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onKeyPress(event) {
        try {
            const sym = event.get_key_symbol();
            if (sym === Clutter.KEY_Escape) {
                this._close();
                return Clutter.EVENT_STOP;
            }
            if (this._phase === 'await-letter')
                return this._onAwaitLetter(event, sym);
            if (this._isShift(sym) && this._shiftCaseToggle) {
                this._shiftTapPending = true;
                return Clutter.EVENT_STOP;
            }
            this._shiftTapPending = false;
            return this._onVariants(event, sym);
        } catch (e) {
            logError(e, 'accent-hold-plus: shortcut key handler');
            this._close();
            return Clutter.EVENT_STOP;
        }
    }

    _onKeyRelease(event) {
        try {
            const sym = event.get_key_symbol();
            if (this._phase === 'variants' && this._isShift(sym) && this._shiftTapPending) {
                this._shiftTapPending = false;
                this._toggleCase();
            }
        } catch (e) {
            logError(e, 'accent-hold-plus: shortcut key release');
            this._close();
        }
        return Clutter.EVENT_STOP;
    }

    _onAwaitLetter(event, sym) {
        if (this._isModifier(sym))
            return Clutter.EVENT_STOP;

        let ch = event.get_key_unicode();
        if (typeof ch === 'number')
            ch = ch > 0 ? String.fromCodePoint(ch) : '';
        if (!ch) {
            this._close();
            return Clutter.EVENT_STOP;
        }
        const table = this._getTable() || {};
        const variants = table[ch];
        if (Array.isArray(variants) && variants.length > 0)
            this._showVariants(ch, variants);
        else
            this._close();
        return Clutter.EVENT_STOP;
    }

    _isShift(sym) {
        return sym === Clutter.KEY_Shift_L || sym === Clutter.KEY_Shift_R;
    }

    _isModifier(sym) {
        return (
            sym === Clutter.KEY_Shift_L || sym === Clutter.KEY_Shift_R ||
            sym === Clutter.KEY_Control_L || sym === Clutter.KEY_Control_R ||
            sym === Clutter.KEY_Alt_L || sym === Clutter.KEY_Alt_R ||
            sym === Clutter.KEY_Super_L || sym === Clutter.KEY_Super_R ||
            sym === Clutter.KEY_Meta_L || sym === Clutter.KEY_Meta_R ||
            sym === Clutter.KEY_Hyper_L || sym === Clutter.KEY_Hyper_R ||
            sym === Clutter.KEY_Caps_Lock || sym === Clutter.KEY_Num_Lock ||
            sym === Clutter.KEY_ISO_Level3_Shift || sym === Clutter.KEY_ISO_Level5_Shift ||
            sym === Clutter.KEY_Mode_switch
        );
    }

    _hasAltCase(base) {
        const alt = alternateCaseChar(base);
        if (!alt)
            return false;
        const table = this._getTable() || {};
        return Array.isArray(table[alt]) && table[alt].length > 0;
    }

    _showVariants(letter, variants) {
        this._phase = 'variants';
        this._base = letter;
        this._variants = variants.slice();
        this._index = Math.min(this._index, this._variants.length - 1);

        // Pop the old grab before PopupView destroys the hint actor so BMS+ tears down cleanly.
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        const actor = this._popupView.showVariants(
            {
                base: this._base,
                candidates: this._variants,
                index: this._index,
                pageSize: this._pageSize,
                hasAltCase: this._hasAltCase(this._base),
            },
            {
                onPick: idx => this._choose(idx),
                onStepPage: delta => this._stepPage(delta),
                onToggleCase: () => this._toggleCase(),
            },
            this._anchorArgs,
            {canFocus: true},
        );
        if (this._attachModal(actor))
            this._armTimeout();
    }

    _toggleCase() {
        const alt = alternateCaseChar(this._base);
        if (!alt)
            return;
        const table = this._getTable() || {};
        const variants = table[alt];
        if (!Array.isArray(variants) || variants.length === 0)
            return;
        this._showVariants(alt, variants);
    }

    _stepPage(delta) {
        const total = this._variants.length;
        const size = effectivePageSize(this._pageSize, total);
        if (total <= size)
            return;
        const pages = Math.ceil(total / size);
        const curPage = Math.floor(this._index / size);
        const nextPage = (curPage + delta + pages) % pages;
        this._index = Math.min(total - 1, nextPage * size);
        this._popupView.updateSelection(this._index, this._anchorArgs);
    }

    _onVariants(event, sym) {
        if (sym === Clutter.KEY_Left || sym === Clutter.KEY_Up ||
            sym === Clutter.KEY_KP_Left || sym === Clutter.KEY_KP_Up ||
            sym === Clutter.KEY_ISO_Left_Tab) {
            this._move(-1);
            return Clutter.EVENT_STOP;
        }
        if (sym === Clutter.KEY_Right || sym === Clutter.KEY_Down ||
            sym === Clutter.KEY_KP_Right || sym === Clutter.KEY_KP_Down ||
            sym === Clutter.KEY_Tab) {
            this._move(1);
            return Clutter.EVENT_STOP;
        }
        if (sym === Clutter.KEY_Page_Up || sym === Clutter.KEY_KP_Page_Up) {
            this._stepPage(-1);
            return Clutter.EVENT_STOP;
        }
        if (sym === Clutter.KEY_Page_Down || sym === Clutter.KEY_KP_Page_Down) {
            this._stepPage(1);
            return Clutter.EVENT_STOP;
        }
        if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter ||
            sym === Clutter.KEY_space) {
            this._choose(this._index);
            return Clutter.EVENT_STOP;
        }
        const n = this._digitIndex(event, sym);
        if (n >= 0 && this._useNumberKeys) {
            const size = effectivePageSize(this._pageSize, this._variants.length);
            const pageStart = Math.floor(this._index / size) * size;
            if (n < size && n < MAX_DIGIT_LABELS && pageStart + n < this._variants.length)
                this._choose(pageStart + n);
            return Clutter.EVENT_STOP;
        }
        this._close();
        return Clutter.EVENT_STOP;
    }

    _digitIndex(event, sym) {
        const code = event.get_key_code();
        if (code >= 10 && code <= 18)
            return code - 10;
        if (sym >= Clutter.KEY_1 && sym <= Clutter.KEY_9)
            return sym - Clutter.KEY_1;
        if (sym >= Clutter.KEY_KP_1 && sym <= Clutter.KEY_KP_9)
            return sym - Clutter.KEY_KP_1;
        return -1;
    }

    _move(d) {
        const n = this._variants.length;
        if (n === 0)
            return;
        if (this._wrapNavigation)
            this._index = (this._index + d + n) % n;
        else
            this._index = Math.max(0, Math.min(n - 1, this._index + d));
        this._popupView.updateSelection(this._index, this._anchorArgs);
    }

    _choose(i) {
        const ch = this._variants[i];
        const base = this._base;
        const window = this._window;
        const usesIm = this._usesIm;
        this._close();
        if (!ch || !window)
            return;
        recordRecentPick(this._settings, this._getTable(), base, ch);
        if (usesIm)
            this._commitWhenFocused(ch, window);
        else
            this._pasteWhenFocused(ch, window);
    }

    _pasteWhenFocused(ch, window) {
        this._removeSource('_commitId');
        this._commitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PASTE_DELAY_MS, () => {
            this._commitId = 0;
            if (global.display.focus_window === window)
                this._paste.insert(ch);
            return GLib.SOURCE_REMOVE;
        });
    }

    _commitWhenFocused(ch, window) {
        this._removeSource('_commitId');
        let turns = 0;
        this._commitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FOCUS_POLL_MS, () => {
            const im = Main.inputMethod;
            if (global.display.focus_window !== window || ++turns > FOCUS_POLL_MAX) {
                this._commitId = 0;
                return GLib.SOURCE_REMOVE;
            }
            if (!im.currentFocus)
                return GLib.SOURCE_CONTINUE;
            this._commitId = 0;
            im.commit(ch);
            return GLib.SOURCE_REMOVE;
        });
    }

    _removeSource(field) {
        if (this[field]) {
            GLib.source_remove(this[field]);
            this[field] = 0;
        }
    }

    _close() {
        this._removeSource('_delayId');
        this._removeSource('_timeoutId');
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        this._popupView?.destroy();
        this._actor = null;
        this._variants = [];
        this._base = '';
        this._index = 0;
        this._phase = null;
        this._shiftTapPending = false;
        this._window = null;
        this._usesIm = false;
    }

    destroy() {
        global.display.disconnectObject(this);
        this._settings?.disconnectObject(this);
        this._close();
        this._removeSource('_commitId');
        this._paste?.destroy();
        this._paste = null;
        this._popupView?.dispose();
        this._popupView = null;
        this._settings = null;
    }
}
