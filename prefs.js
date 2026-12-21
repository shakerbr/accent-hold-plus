import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GnomeDesktop from 'gi://GnomeDesktop?version=4.0';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {
    CHARACTER_SETS,
    CHARACTER_SET_BY_ID,
    DEFAULT_ENABLED_SETS,
    compileCharacterTable,
    formatTable,
    parsePresetFile,
    parseTable,
    searchCharacterSets,
    serializePreset,
    tableStats,
} from './characterSets.js';
import {describeText} from './unicodeNames.js';
import {usesHoldTimer, usesSpaceTrigger, usesArrowTrigger} from './holdMachine.js';
import {resolveAccentColor, resolveIsDark} from './popupUtils.js';
import {buildPickGroup} from './demo.js';

const SHORTCUT_KEY = 'accent-hold-plus-shortcut';

function resolveLayoutLabel(xkbInfo, id) {
    try {
        const [exists, displayName, shortName] = xkbInfo.get_layout_info(id);
        if (exists)
            return {display: displayName || id, short: shortName || id};
    } catch {
        // Fall through to raw XKB id.
    }
    return {display: id, short: id};
}

const ACTIVATION_KEYS = ['press-and-hold', 'activation-mode', 'hold-ms', 'space-min-hold-ms', 'space-max-hold-ms', 'space-when-open'];
const SELECTION_KEYS = ['use-number-keys', 'shift-case-toggle', 'wrap-navigation', 'sort-by-recent'];
const SHORTCUT_KEYS = ['enabled', SHORTCUT_KEY, 'delay-ms', 'popup-timeout-ms'];
const TIMING_KEYS = ['terminal-commit-delay-ms', 'show-indicator'];
const THEME_KEYS = ['theme-mode', 'use-system-accent', 'corner-radius'];
const NUMBERS_KEYS = ['show-numbers', 'numbers-below', 'show-case-toggle', 'page-indicator-style', 'show-unicode-name'];
const LAYOUT_STYLE_KEYS = ['popup-position', 'page-size', 'font-size', 'animate-popup'];

function shortcutAcceptable(keyval, mods) {
    const strong = mods & ~(Gdk.ModifierType.SHIFT_MASK | Gdk.ModifierType.LOCK_MASK);
    if (strong !== 0)
        return true;
    return keyval >= Gdk.KEY_F1 && keyval <= Gdk.KEY_F35;
}

function roundedRect(cr, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

function clearListBox(box) {
    let child = box.get_first_child();
    while (child) {
        const next = child.get_next_sibling();
        box.remove(child);
        child = next;
    }
}

function parseVariantInput(raw) {
    const trimmed = (raw ?? '').trim();
    if (!trimmed)
        return [];
    const parts = trimmed.includes(',') ? trimmed.split(',') : trimmed.split(/\s+/);
    const out = [];
    for (const part of parts) {
        const v = part.trim();
        if (v && !out.includes(v))
            out.push(v);
    }
    return out;
}

// Reorder reset button LEFT of the Switch inside Adw.SwitchRow for crisp column alignment.
function addSwitchReset(row, resetBtn) {
    row.add_suffix(resetBtn);
    const sw = row.activatable_widget;
    if (sw) {
        const parent = sw.get_parent();
        if (parent?.reorder_child_after) {
            parent.reorder_child_after(resetBtn, null);
            parent.reorder_child_after(sw, resetBtn);
        }
    }
}

export default class AccentHoldPlusPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(680, 740);
        window.set_search_enabled(true);

        const settings = this.getSettings();
        const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._window = window;

        window.add(this._buildGeneralPage(settings, interfaceSettings));
        window.add(this._buildCharactersPage(settings, window));
        window.add(this._buildAppearancePage(settings, interfaceSettings));
        window.add(this._buildAppsAndLayoutsPage(settings, window));
    }

    _toast(msg) {
        try {
            this._window?.add_toast(new Adw.Toast({title: msg, timeout: 2}));
        } catch {
            // Window closing.
        }
    }

    _resetKeys(settings, keys, label) {
        for (const k of keys)
            settings.reset(k);
        this._toast(_('Reset %s').replace('%s', label));
    }

    _makeSectionResetButton(onReset, tooltip = _('Reset section')) {
        const btn = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            tooltip_text: tooltip,
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        btn.connect('clicked', onReset);
        return btn;
    }

    _makeRowResetButton(settings, key, isAtDefault, tooltip = _('Reset')) {
        const btn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: tooltip,
            valign: Gtk.Align.CENTER,
            css_classes: ['flat', 'circular'],
            sensitive: !isAtDefault(),
        });
        btn.connect('clicked', () => settings.reset(key));
        const sync = () => {
            btn.sensitive = !isAtDefault();
        };
        const cid = settings.connect(`changed::${key}`, sync);
        btn.connect('destroy', () => settings.disconnect(cid));
        return btn;
    }

    _makeSwitchRow(settings, key, title, subtitle = '') {
        const row = new Adw.SwitchRow({title, subtitle, use_markup: false});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        const def = settings.get_default_value(key).unpack();
        addSwitchReset(row, this._makeRowResetButton(settings, key, () => settings.get_boolean(key) === def));
        return row;
    }

    _makeSliderRow(settings, key, title, min, max, step, unit = '', {formatValue = null} = {}) {
        const row = new Adw.PreferencesRow({activatable: false});
        const outer = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 2,
            margin_top: 10, margin_bottom: 8, margin_start: 14, margin_end: 14,
        });
        const header = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 8});
        header.append(new Gtk.Label({label: title, xalign: 0, hexpand: true}));

        const fmt = formatValue || (v => (unit ? `${v} ${unit}` : `${v}`));
        const def = settings.get_default_value(key).unpack();
        const valLabel = new Gtk.Label({
            label: fmt(settings.get_int(key)),
            valign: Gtk.Align.CENTER,
            css_classes: ['numeric', 'dim-label'],
        });
        const resetBtn = this._makeRowResetButton(
            settings, key,
            () => settings.get_int(key) === def,
            _('Reset (%s)').replace('%s', fmt(def)),
        );
        header.append(valLabel);
        header.append(resetBtn);

        const adj = new Gtk.Adjustment({
            lower: min,
            upper: max,
            step_increment: step,
            page_increment: step * 5,
            value: Math.max(min, Math.min(max, settings.get_int(key))),
        });
        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: adj,
            draw_value: false,
            hexpand: true,
        });
        let syncing = false;
        adj.connect('value-changed', () => {
            if (syncing)
                return;
            const v = Math.round(adj.value / step) * step;
            valLabel.label = fmt(v);
            if (settings.get_int(key) !== v)
                settings.set_int(key, v);
        });
        const cid = settings.connect(`changed::${key}`, () => {
            const v = settings.get_int(key);
            valLabel.label = fmt(v);
            if (v >= min && v <= max && Math.round(adj.value) !== v) {
                syncing = true;
                adj.value = v;
                syncing = false;
            }
        });
        row.connect('destroy', () => settings.disconnect(cid));

        outer.append(header);
        outer.append(scale);
        row.child = outer;
        return row;
    }

    _makeRangeSliderRow(settings, interfaceSettings, minKey, maxKey, title, sliderMin, sliderMax, step, unit = '', hardMax = 5000) {
        const row = new Adw.PreferencesRow({activatable: false});
        const outer = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            margin_top: 10, margin_bottom: 8, margin_start: 14, margin_end: 14,
        });
        const header = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 6});
        header.append(new Gtk.Label({label: title, xalign: 0, hexpand: true}));

        const defMin = settings.get_default_value(minKey).unpack();
        const defMax = settings.get_default_value(maxKey).unpack();
        const makeEntry = val => new Gtk.Entry({
            text: String(val),
            width_chars: 4,
            max_width_chars: 5,
            xalign: 0.5,
            input_purpose: Gtk.InputPurpose.DIGITS,
            valign: Gtk.Align.CENTER,
            css_classes: ['numeric'],
        });
        const minEntry = makeEntry(settings.get_int(minKey));
        const maxEntry = makeEntry(settings.get_int(maxKey));
        header.append(minEntry);
        header.append(new Gtk.Label({label: '–', css_classes: ['dim-label'], valign: Gtk.Align.CENTER}));
        header.append(maxEntry);
        if (unit)
            header.append(new Gtk.Label({label: unit, css_classes: ['dim-label'], valign: Gtk.Align.CENTER}));

        const resetBtn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: _('Reset (%s–%s %s)').replace('%s', String(defMin)).replace('%s', String(defMax)).replace('%s', unit).trim(),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat', 'circular'],
        });
        resetBtn.connect('clicked', () => {
            settings.reset(minKey);
            settings.reset(maxKey);
        });
        header.append(resetBtn);

        const area = new Gtk.DrawingArea({hexpand: true, content_height: 28});
        const PAD = 11;
        let activeThumb = null;   // 'min' | 'max' | null
        let hoverThumb = null;
        let syncing = false;

        const getBounds = () => {
            const lo = Math.max(0, Math.min(hardMax, settings.get_int(minKey)));
            const hi = Math.max(lo, Math.min(hardMax, settings.get_int(maxKey)));
            return [lo, hi];
        };
        const valToX = (v, w) => {
            const frac = (Math.max(sliderMin, Math.min(sliderMax, v)) - sliderMin) / Math.max(1, sliderMax - sliderMin);
            return PAD + frac * Math.max(1, w - PAD * 2);
        };
        const xToVal = (x, w) => {
            const frac = Math.max(0, Math.min(1, (x - PAD) / Math.max(1, w - PAD * 2)));
            const raw = sliderMin + frac * (sliderMax - sliderMin);
            return Math.max(sliderMin, Math.min(sliderMax, Math.round(raw / step) * step));
        };

        const applyPair = (lo, hi) => {
            lo = Math.max(0, Math.min(hardMax, Math.round(lo)));
            hi = Math.max(lo, Math.min(hardMax, Math.round(hi)));
            syncing = true;
            if (settings.get_int(minKey) !== lo)
                settings.set_int(minKey, lo);
            if (settings.get_int(maxKey) !== hi)
                settings.set_int(maxKey, hi);
            syncing = false;
            syncUi();
        };

        const syncUi = () => {
            const [lo, hi] = getBounds();
            if (minEntry.text !== String(lo))
                minEntry.text = String(lo);
            if (maxEntry.text !== String(hi))
                maxEntry.text = String(hi);
            resetBtn.sensitive = !(settings.get_int(minKey) === defMin && settings.get_int(maxKey) === defMax);
            area.queue_draw();
        };

        const commitEntries = () => {
            const [curLo, curHi] = getBounds();
            const parsedMin = parseInt(minEntry.text.trim(), 10);
            const parsedMax = parseInt(maxEntry.text.trim(), 10);
            let lo = Number.isFinite(parsedMin) ? Math.max(0, Math.min(hardMax, parsedMin)) : curLo;
            let hi = Number.isFinite(parsedMax) ? Math.max(0, Math.min(hardMax, parsedMax)) : curHi;
            if (lo > hi) {
                if (minEntry.has_focus)
                    hi = lo;
                else
                    lo = hi;
            }
            applyPair(lo, hi);
        };
        for (const entry of [minEntry, maxEntry]) {
            entry.connect('activate', commitEntries);
            const fc = new Gtk.EventControllerFocus();
            fc.connect('leave', commitEntries);
            entry.add_controller(fc);
        }

        area.set_draw_func((_a, cr, w, h) => {
            const [lo, hi] = getBounds();
            const isDark = resolveIsDark('auto', interfaceSettings);
            const [ar, ag, ab] = resolveAccentColor(interfaceSettings, true).rgb.map(c => c / 255);
            const cy = h / 2;
            const trackH = 4;
            const x1 = valToX(lo, w);
            const x2 = valToX(hi, w);

            // Background track
            roundedRect(cr, PAD, cy - trackH / 2, Math.max(1, w - PAD * 2), trackH, trackH / 2);
            if (isDark)
                cr.setSourceRGBA(1, 1, 1, 0.18);
            else
                cr.setSourceRGBA(0, 0, 0, 0.16);
            cr.fill();

            // Active [min, max] range highlight
            roundedRect(cr, x1, cy - trackH / 2, Math.max(trackH, x2 - x1), trackH, trackH / 2);
            cr.setSourceRGBA(ar, ag, ab, 0.95);
            cr.fill();

            // Two thumbs
            for (const [which, tx] of [['min', x1], ['max', x2]]) {
                const r = activeThumb === which ? 9 : (hoverThumb === which ? 8.5 : 7.5);
                cr.arc(tx, cy, r + 1.5, 0, Math.PI * 2);
                cr.setSourceRGBA(0, 0, 0, isDark ? 0.35 : 0.18);
                cr.fill();
                cr.arc(tx, cy, r, 0, Math.PI * 2);
                cr.setSourceRGB(1, 1, 1);
                cr.fill();
                cr.arc(tx, cy, r, 0, Math.PI * 2);
                cr.setSourceRGBA(ar, ag, ab, activeThumb === which ? 1 : 0.85);
                cr.setLineWidth(activeThumb === which ? 2.2 : 1.6);
                cr.stroke();
            }
        });

        let dragStartX = 0;
        const drag = new Gtk.GestureDrag();
        drag.connect('drag-begin', (_g, startX) => {
            dragStartX = startX;
            const w = area.get_width();
            const [lo, hi] = getBounds();
            const dMin = Math.abs(startX - valToX(lo, w));
            const dMax = Math.abs(startX - valToX(hi, w));
            activeThumb = dMin <= dMax ? 'min' : 'max';
            const v = xToVal(startX, w);
            applyPair(activeThumb === 'min' ? Math.min(v, hi) : lo, activeThumb === 'max' ? Math.max(v, lo) : hi);
        });
        drag.connect('drag-update', (_g, offsetX) => {
            if (!activeThumb)
                return;
            const w = area.get_width();
            const [lo, hi] = getBounds();
            const v = xToVal(dragStartX + offsetX, w);
            if (activeThumb === 'min')
                applyPair(Math.min(v, hi), hi);
            else
                applyPair(lo, Math.max(v, lo));
        });
        drag.connect('drag-end', () => {
            activeThumb = null;
            area.queue_draw();
        });
        area.add_controller(drag);

        const motion = new Gtk.EventControllerMotion();
        motion.connect('motion', (_m, mx) => {
            if (activeThumb)
                return;
            const w = area.get_width();
            const [lo, hi] = getBounds();
            const dMin = Math.abs(mx - valToX(lo, w));
            const dMax = Math.abs(mx - valToX(hi, w));
            const next = Math.min(dMin, dMax) <= 16 ? (dMin <= dMax ? 'min' : 'max') : null;
            if (next !== hoverThumb) {
                hoverThumb = next;
                area.queue_draw();
            }
        });
        motion.connect('leave', () => {
            hoverThumb = null;
            area.queue_draw();
        });
        area.add_controller(motion);

        const onSettingChanged = () => {
            if (!syncing)
                syncUi();
        };
        const cid1 = settings.connect(`changed::${minKey}`, onSettingChanged);
        const cid2 = settings.connect(`changed::${maxKey}`, onSettingChanged);
        const cid3 = interfaceSettings.connect('changed', () => area.queue_draw());
        row.connect('destroy', () => {
            settings.disconnect(cid1);
            settings.disconnect(cid2);
            interfaceSettings.disconnect(cid3);
        });

        syncUi();
        outer.append(header);
        outer.append(area);
        row.child = outer;
        return row;
    }

    _makeComboRow(settings, key, title, options) {
        const model = Gtk.StringList.new(options.map(o => o[1]));
        const row = new Adw.ComboRow({title, model, use_markup: false});
        const def = settings.get_default_value(key).unpack();
        const resetBtn = this._makeRowResetButton(settings, key, () => settings.get_string(key) === def);
        row.add_suffix(resetBtn);

        const sync = () => {
            const idx = Math.max(0, options.findIndex(o => o[0] === settings.get_string(key)));
            if (row.selected !== idx)
                row.selected = idx;
        };
        sync();
        row.connect('notify::selected', () => {
            const val = options[row.selected]?.[0] ?? def;
            if (settings.get_string(key) !== val)
                settings.set_string(key, val);
        });
        const cid = settings.connect(`changed::${key}`, sync);
        row.connect('destroy', () => settings.disconnect(cid));
        return row;
    }

    // -------------------------------------------------------------------------
    // Page 1: General
    // -------------------------------------------------------------------------
    _buildGeneralPage(settings, interfaceSettings) {
        const page = new Adw.PreferencesPage({
            title: _('General'),
            icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        });

        // Activation — controls dynamically swap visibility per mode (no grayed clutter)
        const activationGroup = new Adw.PreferencesGroup({
            title: _('Activation'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(settings, ACTIVATION_KEYS, _('Activation'))),
        });
        page.add(activationGroup);

        activationGroup.add(this._makeSwitchRow(settings, 'press-and-hold', _('Enable in-place activation')));
        activationGroup.add(this._makeComboRow(settings, 'activation-mode', _('Open popup with'), [
            ['hold', _('Hold key')],
            ['space', _('Key + Space')],
            ['arrows', _('Key + Arrows')],
            ['space-or-arrows', _('Space or Arrows')],
            ['hold-or-space', _('Hold or Space')],
        ]));

        const holdRow = this._makeSliderRow(settings, 'hold-ms', _('Hold duration'), 150, 1500, 25, 'ms');
        const guardRow = this._makeRangeSliderRow(settings, interfaceSettings, 'space-min-hold-ms', 'space-max-hold-ms', _('Rollover guard'), 0, 1000, 10, 'ms', 5000);
        const spaceOpenRow = this._makeComboRow(settings, 'space-when-open', _('Space when open'), [
            ['dismiss', _('Dismiss')],
            ['cycle', _('Cycle')],
            ['confirm', _('Confirm')],
        ]);
        activationGroup.add(holdRow);
        activationGroup.add(guardRow);
        activationGroup.add(spaceOpenRow);

        const syncActivationRows = () => {
            const mode = settings.get_string('activation-mode');
            holdRow.visible = usesHoldTimer(mode);
            guardRow.visible = usesSpaceTrigger(mode) || usesArrowTrigger(mode);
            spaceOpenRow.visible = !usesSpaceTrigger(mode);
        };
        syncActivationRows();
        const actId = settings.connect('changed::activation-mode', syncActivationRows);
        page.connect('destroy', () => settings.disconnect(actId));

        // Separate Selection group
        const selectionGroup = new Adw.PreferencesGroup({
            title: _('Selection'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(settings, SELECTION_KEYS, _('Selection'))),
        });
        page.add(selectionGroup);
        selectionGroup.add(this._makeSwitchRow(settings, 'use-number-keys', _('Select with number keys')));
        selectionGroup.add(this._makeSwitchRow(settings, 'shift-case-toggle', _('Tap Shift to toggle case')));
        selectionGroup.add(this._makeSwitchRow(settings, 'wrap-navigation', _('Wrap arrows at ends')));
        const recentRow = this._makeSwitchRow(settings, 'sort-by-recent', _('Recently used first'));
        const clearHistBtn = new Gtk.Button({
            icon_name: 'user-trash-symbolic',
            tooltip_text: _('Clear recent history'),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat', 'circular'],
        });
        const syncHistBtn = () => {
            const parsed = parseTable(settings.get_string('recent-picks'));
            clearHistBtn.sensitive = Boolean(parsed && Object.keys(parsed).length > 0);
        };
        syncHistBtn();
        clearHistBtn.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: _('Clear Recent History?'),
                body: _('Stored recently used accent order will be cleared.'),
            });
            dialog.add_response('cancel', _('Cancel'));
            dialog.add_response('clear', _('Clear'));
            dialog.set_response_appearance('clear', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.connect('response', (_d, resp) => {
                if (resp === 'clear') {
                    settings.reset('recent-picks');
                    this._toast(_('Recent history cleared'));
                }
            });
            dialog.present(this._window);
        });
        const hid = settings.connect('changed::recent-picks', syncHistBtn);
        page.connect('destroy', () => settings.disconnect(hid));
        recentRow.add_suffix(clearHistBtn);
        const sw = recentRow.activatable_widget;
        const suffixBox = sw?.get_parent();
        if (suffixBox?.reorder_child_after)
            suffixBox.reorder_child_after(clearHistBtn, null);
        selectionGroup.add(recentRow);

        // Animated pick mode demos
        page.add(buildPickGroup(
            settings, interfaceSettings, _,
            this._makeSectionResetButton(() => this._resetKeys(settings, ['pick-mode'], _('Pick mode'))),
        ));

        // Global shortcut picker
        const shortcutGroup = new Adw.PreferencesGroup({
            title: _('Shortcut Picker'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(settings, SHORTCUT_KEYS, _('Shortcut Picker'))),
        });
        page.add(shortcutGroup);
        shortcutGroup.add(this._makeSwitchRow(settings, 'enabled', _('Enable shortcut')));
        shortcutGroup.add(this._buildShortcutCaptureRow(settings));
        shortcutGroup.add(this._makeSliderRow(settings, 'delay-ms', _('Display delay'), 0, 1000, 50, 'ms'));
        shortcutGroup.add(this._makeSliderRow(settings, 'popup-timeout-ms', _('Auto-close timeout'), 1000, 30000, 500, 'ms'));

        // Timing and top bar
        const timingGroup = new Adw.PreferencesGroup({
            title: _('Timing and Panel'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(settings, TIMING_KEYS, _('Timing and Panel'))),
        });
        page.add(timingGroup);
        timingGroup.add(this._makeSliderRow(settings, 'terminal-commit-delay-ms', _('Terminal commit delay'), 20, 250, 5, 'ms'));
        timingGroup.add(this._makeSwitchRow(settings, 'show-indicator', _('Top-bar indicator')));

        return page;
    }

    _buildShortcutCaptureRow(settings) {
        const row = new Adw.ActionRow({title: _('Combination'), use_markup: false});
        const button = new Gtk.Button({valign: Gtk.Align.CENTER, has_frame: true});

        const refresh = () => {
            const arr = settings.get_strv(SHORTCUT_KEY);
            button.label = arr.length && arr[0] ? arr[0] : _('Disabled');
        };
        refresh();

        let capturing = false;
        const controller = new Gtk.EventControllerKey();
        button.add_controller(controller);
        const stop = () => {
            capturing = false;
            refresh();
        };

        button.connect('clicked', () => {
            if (capturing) {
                stop();
                return;
            }
            capturing = true;
            button.label = _('Press keys…');
            button.grab_focus();
        });
        controller.connect('key-pressed', (_c, keyval, _keycode, state) => {
            if (!capturing)
                return Gdk.EVENT_PROPAGATE;
            if (keyval === Gdk.KEY_Escape) {
                stop();
                row.subtitle = '';
                return Gdk.EVENT_STOP;
            }
            if (keyval === Gdk.KEY_BackSpace || keyval === Gdk.KEY_Delete) {
                settings.set_strv(SHORTCUT_KEY, []);
                stop();
                row.subtitle = '';
                return Gdk.EVENT_STOP;
            }
            const mods = state & Gtk.accelerator_get_default_mod_mask();
            if (!Gtk.accelerator_valid(keyval, mods))
                return Gdk.EVENT_STOP;
            if (!shortcutAcceptable(keyval, mods)) {
                row.subtitle = _('Needs modifier or F-key');
                return Gdk.EVENT_STOP;
            }
            const accel = Gtk.accelerator_name(keyval, mods);
            if (accel) {
                settings.set_strv(SHORTCUT_KEY, [accel]);
                row.subtitle = '';
            }
            stop();
            return Gdk.EVENT_STOP;
        });

        const defArr = settings.get_default_value(SHORTCUT_KEY).deep_unpack();
        const resetBtn = this._makeRowResetButton(
            settings, SHORTCUT_KEY,
            () => JSON.stringify(settings.get_strv(SHORTCUT_KEY)) === JSON.stringify(defArr),
        );
        const cid = settings.connect(`changed::${SHORTCUT_KEY}`, refresh);
        row.connect('destroy', () => settings.disconnect(cid));

        row.add_suffix(resetBtn);
        row.add_suffix(button);
        return row;
    }

    // -------------------------------------------------------------------------
    // Page 2: Characters
    // -------------------------------------------------------------------------
    _buildCharactersPage(settings, window) {
        const page = new Adw.PreferencesPage({
            title: _('Characters'),
            icon_name: 'input-keyboard-symbolic',
        });

        const overviewGroup = new Adw.PreferencesGroup({
            title: _('Catalog'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(settings, ['enabled-sets'], _('Catalog'))),
        });
        page.add(overviewGroup);

        const statsRow = new Adw.ActionRow({title: _('Active total'), use_markup: false});
        const statsLabel = new Gtk.Label({css_classes: ['caption', 'dim-label'], valign: Gtk.Align.CENTER});
        statsRow.add_suffix(statsLabel);
        overviewGroup.add(statsRow);

        const testRow = new Adw.ActionRow({title: _('Sandbox'), use_markup: false});
        testRow.add_suffix(new Gtk.Entry({
            placeholder_text: _('Try a, e, s, ='),
            valign: Gtk.Align.CENTER,
            width_chars: 20,
        }));
        overviewGroup.add(testRow);

        const actionsBox = new Gtk.Box({
            spacing: 8, halign: Gtk.Align.START,
            margin_top: 10, margin_bottom: 10, margin_start: 12, margin_end: 12,
        });
        const addAction = (label, fn, css = []) => {
            const b = new Gtk.Button({label, css_classes: css});
            b.connect('clicked', fn);
            actionsBox.append(b);
        };
        addAction(_('Starter'), () => {
            settings.set_strv('enabled-sets', DEFAULT_ENABLED_SETS);
            this._toast(_('Loaded Starter sets'));
        }, ['suggested-action']);
        addAction(_('All Languages'), () => {
            const cur = new Set(settings.get_strv('enabled-sets'));
            for (const s of CHARACTER_SETS) {
                if (s.category === 'languages')
                    cur.add(s.id);
            }
            settings.set_strv('enabled-sets', [...cur]);
            this._toast(_('Enabled all languages'));
        });
        addAction(_('All Symbols'), () => {
            const cur = new Set(settings.get_strv('enabled-sets'));
            for (const s of CHARACTER_SETS) {
                if (s.category === 'symbols')
                    cur.add(s.id);
            }
            settings.set_strv('enabled-sets', [...cur]);
            this._toast(_('Enabled all symbols'));
        });
        addAction(_('Clear'), () => {
            settings.set_strv('enabled-sets', []);
            this._toast(_('Cleared all sets'));
        }, ['destructive-action']);
        overviewGroup.add(new Adw.PreferencesRow({activatable: false, child: actionsBox}));

        // Priority Order (collapsible drag-and-drop)
        const orderGroup = new Adw.PreferencesGroup({title: _('Priority Order')});
        page.add(orderGroup);
        const orderExpander = new Adw.ExpanderRow({
            title: _('Active sets'),
            expanded: false,
            use_markup: false,
        });
        orderGroup.add(orderExpander);
        const orderListBox = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE, css_classes: ['boxed-list']});
        orderExpander.add_row(new Adw.PreferencesRow({activatable: false, child: orderListBox}));

        // Browse Sets (collapsible, searchable, zero raw "&")
        const browseGroup = new Adw.PreferencesGroup({title: _('Browse Sets')});
        page.add(browseGroup);
        const searchEntry = new Gtk.SearchEntry({
            placeholder_text: _('Search name or symbol…'),
            hexpand: true,
            margin_top: 8, margin_bottom: 8, margin_start: 12, margin_end: 12,
        });
        browseGroup.add(new Adw.PreferencesRow({activatable: false, child: searchEntry}));

        const categoryMeta = [
            ['symbols', _('Symbol Sets')],
            ['languages', _('Languages')],
            ['scripts', _('Phonetic and Script Sets')],
        ];
        const categoryExpanders = {};
        const setSwitches = new Map();
        const setRows = new Map();

        const toggleSet = (id, active) => {
            const cur = settings.get_strv('enabled-sets');
            const exists = cur.includes(id);
            if (active && !exists)
                settings.set_strv('enabled-sets', [...cur, id]);
            else if (!active && exists)
                settings.set_strv('enabled-sets', cur.filter(x => x !== id));
        };

        for (const [cat, label] of categoryMeta) {
            const expander = new Adw.ExpanderRow({title: label, expanded: false, use_markup: false});
            browseGroup.add(expander);
            categoryExpanders[cat] = expander;
        }
        for (const set of CHARACTER_SETS) {
            const row = new Adw.SwitchRow({title: set.name, subtitle: set.preview, use_markup: false});
            row.connect('notify::active', () => toggleSet(set.id, row.active));
            categoryExpanders[set.category].add_row(row);
            setSwitches.set(set.id, row);
            setRows.set(set.id, row);
        }

        const applySearch = () => {
            const query = (searchEntry.text ?? '').trim();
            const matchedIds = new Set(searchCharacterSets(query).map(s => s.id));
            const counts = {languages: 0, symbols: 0, scripts: 0};
            for (const set of CHARACTER_SETS) {
                const visible = matchedIds.has(set.id);
                setRows.get(set.id).visible = visible;
                if (visible)
                    counts[set.category]++;
            }
            for (const [cat] of categoryMeta) {
                const exp = categoryExpanders[cat];
                exp.visible = counts[cat] > 0;
                if (query.length > 0 && counts[cat] > 0)
                    exp.expanded = true;
            }
        };
        searchEntry.connect('search-changed', applySearch);

        const syncOrderAndStats = () => {
            const enabled = settings.get_strv('enabled-sets');
            const enabledSet = new Set(enabled);
            for (const [id, sw] of setSwitches.entries()) {
                if (sw.active !== enabledSet.has(id))
                    sw.active = enabledSet.has(id);
            }
            for (const [cat] of categoryMeta) {
                const inCat = CHARACTER_SETS.filter(s => s.category === cat);
                const activeCount = inCat.filter(s => enabledSet.has(s.id)).length;
                categoryExpanders[cat].subtitle = `${activeCount} / ${inCat.length} active`;
            }

            const customParsed = parseTable(settings.get_string('custom-accents')) ?? {};
            const compiled = compileCharacterTable(enabled, customParsed, {
                customFirst: settings.get_boolean('custom-first'),
                overrideOnly: settings.get_boolean('override-table-only'),
            });
            const stats = tableStats(enabled, compiled);
            statsLabel.label = `${stats.sets} sets · ${stats.keys} keys · ${stats.chars} chars`;
            orderExpander.subtitle = enabled.length
                ? enabled.slice(0, 4).map(id => CHARACTER_SET_BY_ID.get(id)?.name ?? id).join(' → ') +
                    (enabled.length > 4 ? ` +${enabled.length - 4}` : '')
                : _('None');

            clearListBox(orderListBox);
            if (enabled.length === 0) {
                orderListBox.append(new Adw.ActionRow({title: _('No active sets'), use_markup: false}));
                return;
            }
            enabled.forEach((id, idx) => {
                const info = CHARACTER_SET_BY_ID.get(id);
                if (!info)
                    return;
                const row = new Adw.ActionRow({
                    title: `${idx + 1}. ${info.name}`,
                    subtitle: info.preview,
                    use_markup: false,
                });
                row.add_prefix(new Gtk.Image({
                    icon_name: 'list-drag-handle-symbolic',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['dim-label'],
                }));
                const rmBtn = new Gtk.Button({
                    icon_name: 'list-remove-symbolic',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                    tooltip_text: _('Remove'),
                });
                rmBtn.connect('clicked', () => toggleSet(id, false));
                row.add_suffix(rmBtn);

                const dragSource = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
                dragSource.connect('prepare', () => Gdk.ContentProvider.new_for_value(id));
                dragSource.connect('drag-begin', (_src, drag) => {
                    row.opacity = 0.45;
                    Gtk.DragIcon.get_for_drag(drag).set_child(new Gtk.Label({
                        label: info.name,
                        css_classes: ['card'],
                        margin_top: 4, margin_bottom: 4, margin_start: 10, margin_end: 10,
                    }));
                });
                dragSource.connect('drag-end', () => {
                    row.opacity = 1.0;
                });
                row.add_controller(dragSource);

                const dropTarget = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.MOVE);
                dropTarget.connect('drop', (_target, draggedId) => {
                    if (typeof draggedId !== 'string' || draggedId === id)
                        return false;
                    const nextOrder = settings.get_strv('enabled-sets');
                    const fromIdx = nextOrder.indexOf(draggedId);
                    const toIdx = nextOrder.indexOf(id);
                    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx)
                        return false;
                    nextOrder.splice(fromIdx, 1);
                    nextOrder.splice(toIdx, 0, draggedId);
                    settings.set_strv('enabled-sets', nextOrder);
                    return true;
                });
                row.add_controller(dropTarget);
                orderListBox.append(row);
            });
        };

        page.add(this._buildCustomCharactersGroup(settings, window));

        syncOrderAndStats();
        applySearch();

        const ids = [
            settings.connect('changed::enabled-sets', syncOrderAndStats),
            settings.connect('changed::custom-accents', syncOrderAndStats),
            settings.connect('changed::custom-first', syncOrderAndStats),
            settings.connect('changed::override-table-only', syncOrderAndStats),
        ];
        page.connect('destroy', () => ids.forEach(id => settings.disconnect(id)));
        return page;
    }

    _buildCustomCharactersGroup(settings, window) {
        const group = new Adw.PreferencesGroup({
            title: _('Custom Characters'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(
                settings, ['custom-accents', 'custom-first', 'override-table-only'], _('Custom Characters'))),
        });

        group.add(this._makeSwitchRow(settings, 'custom-first', _('Custom variants first')));
        group.add(this._makeSwitchRow(settings, 'override-table-only', _('Custom entries only')));

        const formRow = new Gtk.Box({
            spacing: 8,
            margin_top: 10, margin_bottom: 10, margin_start: 12, margin_end: 12,
        });
        const keyEntry = new Gtk.Entry({placeholder_text: _('Key'), max_length: 2, width_chars: 6});
        const variantsEntry = new Gtk.Entry({placeholder_text: _('e.g. ★ ☆ €'), hexpand: true});
        const saveBtn = new Gtk.Button({label: _('Save'), css_classes: ['suggested-action']});
        formRow.append(keyEntry);
        formRow.append(variantsEntry);
        formRow.append(saveBtn);
        group.add(new Adw.PreferencesRow({activatable: false, child: formRow}));

        const entriesList = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE, css_classes: ['boxed-list']});
        const entriesExpander = new Adw.ExpanderRow({title: _('Custom mappings'), expanded: false, use_markup: false});
        entriesExpander.add_row(new Adw.PreferencesRow({activatable: false, child: entriesList}));
        group.add(entriesExpander);

        const jsonExpander = new Adw.ExpanderRow({title: _('Raw JSON, Import and Export'), expanded: false, use_markup: false});
        group.add(jsonExpander);

        const buffer = new Gtk.TextBuffer();
        const view = new Gtk.TextView({
            buffer, monospace: true, wrap_mode: Gtk.WrapMode.WORD_CHAR,
            top_margin: 8, bottom_margin: 8, left_margin: 10, right_margin: 10,
        });
        const scroller = new Gtk.ScrolledWindow({child: view, min_content_height: 140, has_frame: true});
        const statusLabel = new Gtk.Label({xalign: 0, css_classes: ['caption', 'dim-label']});
        let internalWrite = false;

        const getCurrentCustom = () => parseTable(settings.get_string('custom-accents')) ?? {};
        const writeCustom = (table, toastMsg = null) => {
            internalWrite = true;
            const formatted = formatTable(table);
            settings.set_string('custom-accents', formatted);
            buffer.text = formatted;
            internalWrite = false;
            statusLabel.remove_css_class('error');
            statusLabel.label = `${Object.keys(table).length} keys`;
            if (toastMsg)
                this._toast(toastMsg);
        };

        const submitVisual = () => {
            const k = (keyEntry.text ?? '').trim();
            const vals = parseVariantInput(variantsEntry.text);
            if (!k || vals.length === 0) {
                this._toast(_('Enter a key and at least one variant'));
                return;
            }
            const table = getCurrentCustom();
            table[k] = vals;
            writeCustom(table, _('Saved "%s"').replace('%s', k));
            keyEntry.text = '';
            variantsEntry.text = '';
            entriesExpander.expanded = true;
        };
        saveBtn.connect('clicked', submitVisual);
        variantsEntry.connect('activate', submitVisual);
        keyEntry.connect('activate', () => variantsEntry.grab_focus());

        const syncCustomUI = () => {
            const raw = settings.get_string('custom-accents');
            const parsed = parseTable(raw);
            if (!internalWrite)
                buffer.text = parsed !== null ? formatTable(parsed) : (raw || '{}');

            const table = parsed ?? {};
            const keys = Object.keys(table);
            entriesExpander.subtitle = keys.length ? `${keys.length} keys` : _('None');
            if (parsed === null) {
                statusLabel.label = _('Invalid JSON');
                statusLabel.add_css_class('error');
            } else {
                statusLabel.remove_css_class('error');
                statusLabel.label = `${keys.length} keys`;
            }

            clearListBox(entriesList);
            if (keys.length === 0) {
                entriesList.append(new Adw.ActionRow({title: _('No custom entries'), use_markup: false}));
                return;
            }
            for (const k of keys) {
                const row = new Adw.ActionRow({title: k, subtitle: table[k].join('  '), use_markup: false});
                const editBtn = new Gtk.Button({icon_name: 'document-edit-symbolic', valign: Gtk.Align.CENTER, css_classes: ['flat']});
                editBtn.connect('clicked', () => {
                    keyEntry.text = k;
                    variantsEntry.text = table[k].join(' ');
                    variantsEntry.grab_focus();
                });
                const delBtn = new Gtk.Button({icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER, css_classes: ['flat']});
                delBtn.connect('clicked', () => {
                    const next = getCurrentCustom();
                    delete next[k];
                    writeCustom(next, _('Removed "%s"').replace('%s', k));
                });
                row.add_suffix(editBtn);
                row.add_suffix(delBtn);
                entriesList.append(row);
            }
        };

        buffer.connect('changed', () => {
            if (internalWrite)
                return;
            const raw = buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), false);
            const parsed = parseTable(raw);
            if (parsed === null) {
                statusLabel.label = _('Invalid JSON');
                statusLabel.add_css_class('error');
            } else {
                statusLabel.remove_css_class('error');
                statusLabel.label = `Valid · ${Object.keys(parsed).length} keys`;
            }
        });

        const applyJsonBtn = new Gtk.Button({label: _('Save JSON'), css_classes: ['suggested-action']});
        applyJsonBtn.connect('clicked', () => {
            const raw = buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), false);
            const parsed = parseTable(raw);
            if (parsed === null) {
                this._toast(_('Fix JSON syntax first'));
                return;
            }
            writeCustom(parsed, _('Saved JSON'));
        });
        const clearJsonBtn = new Gtk.Button({label: _('Clear'), css_classes: ['destructive-action']});
        clearJsonBtn.connect('clicked', () => writeCustom({}, _('Cleared custom entries')));
        const exportBtn = new Gtk.Button({label: _('Export…')});
        exportBtn.connect('clicked', () => {
            const dialog = new Gtk.FileDialog({title: _('Export JSON'), initial_name: 'accent-hold-plus-table.json'});
            dialog.save(window, null, (_d, res) => {
                try {
                    const file = dialog.save_finish(res);
                    const compiled = compileCharacterTable(
                        settings.get_strv('enabled-sets'), getCurrentCustom(),
                        {
                            customFirst: settings.get_boolean('custom-first'),
                            overrideOnly: settings.get_boolean('override-table-only'),
                        },
                    );
                    const bytes = new GLib.Bytes(new TextEncoder().encode(serializePreset('Accent Hold Plus', compiled)));
                    file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null, null);
                    this._toast(_('Exported'));
                } catch {
                    // Cancelled.
                }
            });
        });
        const importBtn = new Gtk.Button({label: _('Import…')});
        importBtn.connect('clicked', () => {
            const dialog = new Gtk.FileDialog({title: _('Import JSON')});
            dialog.open(window, null, (_d, res) => {
                try {
                    const file = dialog.open_finish(res);
                    const [, bytes] = file.load_contents(null);
                    const parsed = parsePresetFile(new TextDecoder().decode(bytes));
                    if (!parsed) {
                        this._toast(_('Invalid accent JSON'));
                        return;
                    }
                    writeCustom(parsed.table, _('Imported'));
                } catch {
                    // Cancelled.
                }
            });
        });

        const btnBar = new Gtk.Box({spacing: 8, halign: Gtk.Align.END});
        btnBar.append(importBtn);
        btnBar.append(exportBtn);
        btnBar.append(clearJsonBtn);
        btnBar.append(applyJsonBtn);

        const editorBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 8,
            margin_top: 10, margin_bottom: 12, margin_start: 12, margin_end: 12,
        });
        editorBox.append(scroller);
        editorBox.append(statusLabel);
        editorBox.append(btnBar);
        jsonExpander.add_row(new Adw.PreferencesRow({activatable: false, child: editorBox}));

        syncCustomUI();
        const cid = settings.connect('changed::custom-accents', syncCustomUI);
        group.connect('destroy', () => settings.disconnect(cid));
        return group;
    }

    // -------------------------------------------------------------------------
    // Page 3: Appearance
    // -------------------------------------------------------------------------
    _buildAppearancePage(settings, interfaceSettings) {
        const page = new Adw.PreferencesPage({
            title: _('Appearance'),
            icon_name: 'applications-graphics-symbolic',
        });

        const previewGroup = new Adw.PreferencesGroup({title: _('Preview')});
        page.add(previewGroup);
        previewGroup.add(new Adw.PreferencesRow({
            activatable: false,
            child: this._buildPopupPreview(settings, interfaceSettings),
        }));

        const themeGroup = new Adw.PreferencesGroup({
            title: _('Theme'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(settings, THEME_KEYS, _('Theme'))),
        });
        page.add(themeGroup);
        themeGroup.add(this._makeComboRow(settings, 'theme-mode', _('Theme mode'), [
            ['auto', _('Auto (System)')],
            ['glass', _('Glass (Frosted)')],
            ['dark', _('Dark (Solid)')],
            ['light', _('Light (Solid)')],
        ]));
        themeGroup.add(this._makeSwitchRow(settings, 'use-system-accent', _('System accent color')));
        themeGroup.add(this._makeSliderRow(settings, 'corner-radius', _('Corner radius'), 0, 28, 1, 'px'));

        const numbersGroup = new Adw.PreferencesGroup({
            title: _('Numbers and Controls'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(settings, NUMBERS_KEYS, _('Numbers and Controls'))),
        });
        page.add(numbersGroup);
        numbersGroup.add(this._makeSwitchRow(settings, 'show-numbers', _('Show shortcut numbers')));

        const posRow = new Adw.ComboRow({
            title: _('Number position'),
            model: Gtk.StringList.new([_('Below'), _('Beside')]),
            use_markup: false,
        });
        posRow.add_suffix(this._makeRowResetButton(settings, 'numbers-below', () => settings.get_boolean('numbers-below') === true));
        const syncPos = () => {
            const idx = settings.get_boolean('numbers-below') ? 0 : 1;
            if (posRow.selected !== idx)
                posRow.selected = idx;
            posRow.visible = settings.get_boolean('show-numbers');
        };
        syncPos();
        posRow.connect('notify::selected', () => {
            const below = posRow.selected === 0;
            if (settings.get_boolean('numbers-below') !== below)
                settings.set_boolean('numbers-below', below);
        });
        numbersGroup.add(posRow);

        numbersGroup.add(this._makeSwitchRow(settings, 'show-case-toggle', _('Case toggle (a↔A)')));
        const pageIndRow = this._makeComboRow(settings, 'page-indicator-style', _('Page indicator'), [
            ['buttons', _('‹ 1/N ›')],
            ['dots', _('● ○ ○')],
            ['counter', _('1/N')],
            ['arrows', _('‹ ›')],
        ]);
        numbersGroup.add(pageIndRow);
        numbersGroup.add(this._makeSwitchRow(settings, 'show-unicode-name', _('Unicode name footer')));

        const layoutGroup = new Adw.PreferencesGroup({
            title: _('Layout'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(settings, LAYOUT_STYLE_KEYS, _('Layout'))),
        });
        page.add(layoutGroup);

        layoutGroup.add(this._makeComboRow(settings, 'popup-position', _('Position'), [
            ['below-cursor', _('Below cursor')],
            ['above-cursor', _('Above cursor')],
            ['center', _('Center')],
            ['top', _('Top center')],
            ['bottom', _('Bottom center')],
            ['top-left', _('Top left')],
            ['top-right', _('Top right')],
            ['bottom-left', _('Bottom left')],
            ['bottom-right', _('Bottom right')],
        ]));

        let lastNonZeroPageSize = Math.max(5, settings.get_int('page-size') || 9);
        const showAllRow = new Adw.SwitchRow({title: _('Show all variants'), use_markup: false});
        addSwitchReset(showAllRow, this._makeRowResetButton(
            settings, 'page-size',
            () => settings.get_int('page-size') === settings.get_default_value('page-size').unpack(),
        ));
        layoutGroup.add(showAllRow);

        const pageSizeRow = this._makeSliderRow(
            settings, 'page-size', _('Variants per page'), 5, 60, 1, '',
            {formatValue: v => (v <= 0 ? _('All') : String(v))},
        );
        layoutGroup.add(pageSizeRow);

        let syncingPageAll = false;
        const syncPageAll = () => {
            const v = settings.get_int('page-size');
            if (v > 0)
                lastNonZeroPageSize = v;
            syncingPageAll = true;
            showAllRow.active = v === 0;
            pageSizeRow.visible = v !== 0;
            pageIndRow.visible = v !== 0;
            syncingPageAll = false;
        };
        showAllRow.connect('notify::active', () => {
            if (syncingPageAll)
                return;
            if (showAllRow.active)
                settings.set_int('page-size', 0);
            else if (settings.get_int('page-size') === 0)
                settings.set_int('page-size', lastNonZeroPageSize || 9);
        });
        syncPageAll();

        layoutGroup.add(this._makeSliderRow(settings, 'font-size', _('Font size'), 14, 28, 1, 'px'));
        layoutGroup.add(this._makeSwitchRow(settings, 'animate-popup', _('Smooth animations')));

        const ids = [
            settings.connect('changed::show-numbers', syncPos),
            settings.connect('changed::numbers-below', syncPos),
            settings.connect('changed::page-size', syncPageAll),
        ];
        page.connect('destroy', () => ids.forEach(id => settings.disconnect(id)));
        return page;
    }

    _buildPopupPreview(settings, interfaceSettings) {
        const area = new Gtk.DrawingArea({content_width: 520, content_height: 112, hexpand: true});
        const drawText = (str, size, weight = Pango.Weight.NORMAL) => {
            const layout = area.create_pango_layout(str);
            const font = area.get_pango_context().get_font_description().copy();
            font.set_absolute_size(size * Pango.SCALE);
            font.set_weight(weight);
            layout.set_font_description(font);
            const [, logical] = layout.get_pixel_extents();
            return {layout, width: logical.width, height: logical.height};
        };

        area.set_draw_func((_a, cr, width, height) => {
            const themeMode = settings.get_string('theme-mode');
            const isDark = resolveIsDark(themeMode, interfaceSettings);
            const accent = resolveAccentColor(interfaceSettings, settings.get_boolean('use-system-accent')).rgb.map(c => c / 255);
            const radius = settings.get_int('corner-radius');
            const fontSize = Math.min(22, settings.get_int('font-size'));
            const showNumbers = settings.get_boolean('show-numbers') && settings.get_boolean('use-number-keys');
            const below = settings.get_boolean('numbers-below');
            const showUnicode = settings.get_boolean('show-unicode-name');
            const showCase = settings.get_boolean('show-case-toggle');
            const showPages = settings.get_int('page-size') !== 0;
            const pageStyle = settings.get_string('page-indicator-style');

            const sample = ['ä', 'à', 'â', 'á', 'ã', 'æ'];
            const pad = 10;
            const chipW = !showNumbers
                ? Math.max(36, fontSize + 18)
                : (below ? Math.max(36, fontSize + 18) : Math.max(46, fontSize + 30));
            const chipH = showNumbers && below ? fontSize + 24 : fontSize + 16;
            const gap = 4;
            const pagePreview = !showPages ? '' : (
                pageStyle === 'buttons' ? '‹ 1/2 ›'
                    : (pageStyle === 'dots' ? '● ○' : (pageStyle === 'counter' ? '1/2' : '‹ ›'))
            );
            const badgeText = [showCase ? 'a↔A' : '', pagePreview].filter(Boolean).join('   ');
            const badgeW = badgeText ? (showCase && showPages ? 96 : 52) : 0;
            const rowW = sample.length * chipW + (sample.length - 1) * gap + badgeW;
            const footerH = showUnicode ? 22 : 0;
            const boxW = Math.min(width - 24, rowW + pad * 2);
            const boxH = chipH + pad * 2 + footerH;
            const bx = (width - boxW) / 2;
            const by = (height - boxH) / 2;

            if (themeMode === 'glass' || themeMode === 'auto') {
                roundedRect(cr, bx - 14, by - 10, boxW + 28, boxH + 20, radius + 6);
                cr.setSourceRGBA(...accent, themeMode === 'glass' ? 0.34 : 0.14);
                cr.fill();
            }

            let bg, border;
            if (themeMode === 'glass') {
                bg = isDark ? [24 / 255, 24 / 255, 30 / 255, 0.32] : [1, 1, 1, 0.38];
                border = isDark ? [1, 1, 1, 0.28] : [1, 1, 1, 0.72];
            } else if (themeMode === 'auto') {
                bg = isDark ? [34 / 255, 34 / 255, 38 / 255, 0.78] : [250 / 255, 250 / 255, 252 / 255, 0.80];
                border = isDark ? [1, 1, 1, 0.14] : [0, 0, 0, 0.12];
            } else if (themeMode === 'light') {
                bg = [250 / 255, 250 / 255, 252 / 255, 1.0];
                border = [0, 0, 0, 0.16];
            } else {
                bg = [36 / 255, 36 / 255, 41 / 255, 1.0];
                border = [1, 1, 1, 0.14];
            }
            const fg = isDark ? [0.96, 0.96, 0.97] : [0.12, 0.12, 0.14];

            roundedRect(cr, bx, by, boxW, boxH, radius);
            cr.setSourceRGBA(...bg);
            cr.fillPreserve();
            cr.setSourceRGBA(...border);
            cr.setLineWidth(1);
            cr.stroke();

            const innerR = Math.max(4, Math.min(18, Math.round(radius * 0.6)));
            sample.forEach((ch, i) => {
                const cx = bx + pad + i * (chipW + gap);
                const cy = by + pad;
                const sel = i === 0;
                if (sel) {
                    roundedRect(cr, cx, cy, chipW, chipH, innerR);
                    cr.setSourceRGB(...accent);
                    cr.fill();
                }
                const ct = drawText(ch, fontSize, Pango.Weight.SEMIBOLD);
                if (!showNumbers) {
                    cr.setSourceRGB(...(sel ? [1, 1, 1] : fg));
                    cr.moveTo(cx + (chipW - ct.width) / 2, cy + (chipH - ct.height) / 2);
                    PangoCairo.show_layout(cr, ct.layout);
                    return;
                }
                const nt = drawText(String(i + 1), Math.max(10, Math.round(fontSize * 0.56)));
                if (below) {
                    cr.setSourceRGB(...(sel ? [1, 1, 1] : fg));
                    cr.moveTo(cx + (chipW - ct.width) / 2, cy + 4);
                    PangoCairo.show_layout(cr, ct.layout);
                    cr.setSourceRGBA(...(sel ? [1, 1, 1, 0.88] : [...fg, 0.56]));
                    cr.moveTo(cx + (chipW - nt.width) / 2, cy + chipH - nt.height - 4);
                    PangoCairo.show_layout(cr, nt.layout);
                } else {
                    const totalW = nt.width + 5 + ct.width;
                    const sx = cx + (chipW - totalW) / 2;
                    cr.setSourceRGBA(...(sel ? [1, 1, 1, 0.88] : [...fg, 0.56]));
                    cr.moveTo(sx, cy + (chipH - nt.height) / 2);
                    PangoCairo.show_layout(cr, nt.layout);
                    cr.setSourceRGB(...(sel ? [1, 1, 1] : fg));
                    cr.moveTo(sx + nt.width + 5, cy + (chipH - ct.height) / 2);
                    PangoCairo.show_layout(cr, ct.layout);
                }
            });

            if (badgeText) {
                const sx = bx + pad + sample.length * (chipW + gap) + 6;
                cr.setSourceRGBA(0.5, 0.5, 0.5, 0.30);
                cr.rectangle(sx, by + pad + 6, 1, chipH - 12);
                cr.fill();
                const bt = drawText(badgeText, 11, Pango.Weight.SEMIBOLD);
                cr.setSourceRGBA(...fg, 0.78);
                cr.moveTo(sx + 10, by + pad + (chipH - bt.height) / 2);
                PangoCairo.show_layout(cr, bt.layout);
            }

            if (showUnicode) {
                const fy = by + pad + chipH + 4;
                cr.setSourceRGBA(0.5, 0.5, 0.5, 0.24);
                cr.rectangle(bx + pad, fy - 2, boxW - pad * 2, 1);
                cr.fill();
                const ut = drawText(describeText('ä'), 10.5, Pango.Weight.MEDIUM);
                cr.setSourceRGBA(...fg, 0.72);
                cr.moveTo(bx + pad + 4, fy + 3);
                PangoCairo.show_layout(cr, ut.layout);
            }
            cr.$dispose();
        });

        const redraw = () => area.queue_draw();
        const sIds = [
            'theme-mode', 'use-system-accent', 'corner-radius', 'font-size',
            'show-numbers', 'use-number-keys', 'numbers-below', 'show-unicode-name',
            'show-case-toggle', 'page-indicator-style', 'page-size',
        ].map(k => settings.connect(`changed::${k}`, redraw));
        const iIds = [
            interfaceSettings.connect('changed::color-scheme', redraw),
            interfaceSettings.settings_schema?.has_key('accent-color')
                ? interfaceSettings.connect('changed::accent-color', redraw)
                : 0,
        ].filter(Boolean);
        area.connect('destroy', () => {
            sIds.forEach(id => settings.disconnect(id));
            iIds.forEach(id => interfaceSettings.disconnect(id));
        });
        return area;
    }

    // -------------------------------------------------------------------------
    // Page 4: Apps and Layouts + Reset All
    // -------------------------------------------------------------------------
    _buildAppsAndLayoutsPage(settings, window) {
        const page = new Adw.PreferencesPage({
            title: _('Rules'),
            icon_name: 'preferences-system-symbolic',
        });

        const layoutsGroup = new Adw.PreferencesGroup({
            title: _('Keyboard Layouts'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(settings, ['layout-mode', 'layouts'], _('Keyboard Layouts'))),
        });
        page.add(layoutsGroup);

        const modeRow = new Adw.ActionRow({title: _('Mode'), use_markup: false});
        const segBox = new Gtk.Box({css_classes: ['linked'], valign: Gtk.Align.CENTER});
        const modeBtns = {};
        let firstBtn = null;
        for (const [val, label] of [
            ['enabled', _('Enabled')],
            ['disabled', _('Disabled')],
            ['custom', _('Custom')],
        ]) {
            const btn = new Gtk.ToggleButton({label, group: firstBtn});
            if (!firstBtn)
                firstBtn = btn;
            btn.connect('toggled', () => {
                if (btn.active && settings.get_string('layout-mode') !== val)
                    settings.set_string('layout-mode', val);
            });
            segBox.append(btn);
            modeBtns[val] = btn;
        }
        modeRow.add_suffix(this._makeRowResetButton(settings, 'layout-mode', () => settings.get_string('layout-mode') === 'enabled'));
        modeRow.add_suffix(segBox);
        layoutsGroup.add(modeRow);

        const inputSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
        let sources = [];
        try {
            sources = inputSettings.get_value('sources').deep_unpack();
        } catch {
            sources = [];
        }
        const ENGINE_PREFIX = 'accent-hold-plus:';
        const seenIds = new Set();
        const layoutIds = [];
        for (const [type, rawId] of sources) {
            if (type === 'xkb') {
                if (!seenIds.has(rawId)) {
                    seenIds.add(rawId);
                    layoutIds.push(rawId);
                }
            } else if (type === 'ibus' && rawId.startsWith(ENGINE_PREFIX)) {
                const id = rawId.slice(ENGINE_PREFIX.length);
                if (id && !seenIds.has(id)) {
                    seenIds.add(id);
                    layoutIds.push(id);
                }
            }
        }
        const layoutRows = new Map();

        if (layoutIds.length === 0) {
            layoutsGroup.add(new Adw.ActionRow({title: _('No keyboard layouts detected'), use_markup: false}));
        } else {
            const toggleLayout = (id, active) => {
                const cur = settings.get_strv('layouts');
                if (active && !cur.includes(id))
                    settings.set_strv('layouts', [...cur, id]);
                else if (!active && cur.includes(id))
                    settings.set_strv('layouts', cur.filter(x => x !== id));
            };
            const xkbInfo = new GnomeDesktop.XkbInfo();
            for (const id of layoutIds) {
                const {display, short} = resolveLayoutLabel(xkbInfo, id);
                const row = new Adw.SwitchRow({title: display, subtitle: short, use_markup: false});
                row.connect('notify::active', () => toggleLayout(id, row.active));
                layoutsGroup.add(row);
                layoutRows.set(id, row);
            }
        }

        const syncLayoutMode = () => {
            const mode = settings.get_string('layout-mode');
            modeBtns[mode]?.set_active(true);
            const activeSet = new Set(settings.get_strv('layouts'));
            const isCustom = mode === 'custom';
            for (const [id, row] of layoutRows.entries()) {
                row.sensitive = isCustom;
                if (isCustom && row.active !== activeSet.has(id))
                    row.active = activeSet.has(id);
            }
        };
        syncLayoutMode();
        const lmId = settings.connect('changed::layout-mode', syncLayoutMode);
        const lId = settings.connect('changed::layouts', syncLayoutMode);
        page.connect('destroy', () => {
            settings.disconnect(lmId);
            settings.disconnect(lId);
        });

        const exclGroup = new Adw.PreferencesGroup({
            title: _('Excluded Applications'),
            header_suffix: this._makeSectionResetButton(() => this._resetKeys(settings, ['excluded-apps'], _('Excluded Apps'))),
        });
        page.add(exclGroup);

        const addRow = new Adw.ActionRow({title: _('Add app'), use_markup: false});
        const entry = new Gtk.Entry({placeholder_text: _('WM_CLASS'), valign: Gtk.Align.CENTER, width_chars: 16});
        const browseBtn = new Gtk.Button({icon_name: 'list-add-symbolic', valign: Gtk.Align.CENTER, tooltip_text: _('Browse installed apps')});
        const addBtn = new Gtk.Button({label: _('Add'), valign: Gtk.Align.CENTER, css_classes: ['suggested-action']});

        const addExcluded = raw => {
            const val = (raw ?? '').trim();
            if (!val)
                return;
            const cur = settings.get_strv('excluded-apps');
            if (!cur.some(x => x.toLowerCase() === val.toLowerCase())) {
                settings.set_strv('excluded-apps', [...cur, val]);
                this._toast(_('Excluded %s').replace('%s', val));
            }
            entry.text = '';
        };
        addBtn.connect('clicked', () => addExcluded(entry.text));
        entry.connect('activate', () => addExcluded(entry.text));
        browseBtn.connect('clicked', () => this._openAppChooser(window, addExcluded));

        addRow.add_suffix(entry);
        addRow.add_suffix(browseBtn);
        addRow.add_suffix(addBtn);
        exclGroup.add(addRow);

        const exclList = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE, css_classes: ['boxed-list']});
        exclGroup.add(new Adw.PreferencesRow({activatable: false, child: exclList}));

        const syncExcl = () => {
            clearListBox(exclList);
            const items = settings.get_strv('excluded-apps');
            if (items.length === 0) {
                exclList.append(new Adw.ActionRow({title: _('None'), use_markup: false}));
                return;
            }
            for (const app of items) {
                const row = new Adw.ActionRow({title: app, use_markup: false});
                const rm = new Gtk.Button({icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER, css_classes: ['flat']});
                rm.connect('clicked', () => {
                    settings.set_strv('excluded-apps', settings.get_strv('excluded-apps').filter(x => x !== app));
                });
                row.add_suffix(rm);
                exclList.append(row);
            }
        };
        syncExcl();
        const eid = settings.connect('changed::excluded-apps', syncExcl);
        page.connect('destroy', () => settings.disconnect(eid));

        const resetGroup = new Adw.PreferencesGroup({title: _('Reset')});
        page.add(resetGroup);
        const resetRow = new Adw.ActionRow({title: _('Reset All Settings'), use_markup: false});
        const resetBtn = new Gtk.Button({
            label: _('Reset to Defaults'),
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        resetBtn.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: _('Reset All Settings?'),
                body: _('All preferences, custom characters, and excluded apps will be restored to defaults.'),
            });
            dialog.add_response('cancel', _('Cancel'));
            dialog.add_response('reset', _('Reset'));
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.connect('response', (_d, resp) => {
                if (resp === 'reset') {
                    for (const key of settings.settings_schema.list_keys())
                        settings.reset(key);
                    this._toast(_('All settings reset'));
                }
            });
            dialog.present(window);
        });
        resetRow.add_suffix(resetBtn);
        resetGroup.add(resetRow);

        return page;
    }

    _openAppChooser(parent, onPick) {
        const dialog = new Adw.Dialog({title: _('Exclude App'), content_width: 400, content_height: 440});
        const toolbar = new Adw.ToolbarView();
        toolbar.add_top_bar(new Adw.HeaderBar());

        const search = new Gtk.SearchEntry({
            placeholder_text: _('Search apps…'),
            margin_top: 8, margin_bottom: 8, margin_start: 12, margin_end: 12,
        });
        const list = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE,
            css_classes: ['boxed-list'],
            margin_start: 12, margin_end: 12, margin_bottom: 12,
        });
        const apps = Gio.AppInfo.get_all()
            .filter(a => a.should_show())
            .sort((a, b) => a.get_name().localeCompare(b.get_name()));

        const rows = apps.map(app => {
            const id = app.get_id()?.replace(/\.desktop$/i, '') ?? app.get_executable() ?? '';
            const row = new Adw.ActionRow({title: app.get_name(), subtitle: id, activatable: true, use_markup: false});
            const icon = app.get_icon();
            if (icon)
                row.add_prefix(new Gtk.Image({gicon: icon, pixel_size: 24}));
            row.connect('activated', () => {
                onPick(id);
                dialog.close();
            });
            list.append(row);
            return {row, hay: `${app.get_name()} ${id}`.toLowerCase()};
        });

        search.connect('search-changed', () => {
            const q = (search.text ?? '').trim().toLowerCase();
            for (const {row, hay} of rows)
                row.visible = !q || hay.includes(q);
        });

        const body = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        body.append(search);
        body.append(new Gtk.ScrolledWindow({child: list, vexpand: true}));
        toolbar.set_content(body);
        dialog.set_child(toolbar);
        dialog.present(parent);
    }
}
