import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {AccentPicker} from './accentPicker.js';
import {PressHold} from './pressHold.js';
import {DbusBridge, IbusRedirect} from './dbusBridge.js';
import {applyRecentPicks, compileCharacterTable, parseTable} from './characterSets.js';

const SHORTCUT_KEY = 'accent-hold-plus-shortcut';

const AccentHoldPlusIndicator = GObject.registerClass(
class AccentHoldPlusIndicator extends PanelMenu.Button {
    _init(settings, iconPath, openPreferences, openPicker) {
        super._init(0.0, _('Accent Hold Plus'));
        this._settings = settings;
        this.add_child(new St.Icon({gicon: Gio.icon_new_for_string(iconPath), style_class: 'system-status-icon'}));

        this._toggle = new PopupMenu.PopupSwitchMenuItem(_('Enabled'), !settings.get_boolean('paused'));
        this._toggle.connectObject('toggled', (_i, state) => {
            if (settings.get_boolean('paused') === state)
                settings.set_boolean('paused', !state);
        }, this);
        this.menu.addMenuItem(this._toggle);
        this.menu.addAction(_('Open Picker…'), () => openPicker?.());
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction(_('Preferences'), () => openPreferences());
        this.menu.addAction(_('Hide this icon'), () => settings.set_boolean('show-indicator', false));
        settings.connectObject('changed::paused', () => this._toggle.setToggleState(!settings.get_boolean('paused')), this);
    }

    destroy() {
        this._settings?.disconnectObject(this);
        this._settings = null;
        this._toggle = null;
        super.destroy();
    }
});

export default class AccentHoldPlusExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._tableWarned = false;
        this._baseKey = null;
        this._baseTable = null;
        this._table = this._loadTable();
        this._bound = false;

        this._picker = new AccentPicker(
            this._settings,
            this._interfaceSettings,
            () => this._table,
            _,
            () => this._dbusBridge?.getCaretRect() ?? null,
        );

        this._bind();

        this._ibusRedirect = new IbusRedirect(
            this._settings,
            allowed => this._dbusBridge?.notifyContextChanged(allowed),
        );

        this._pressHold = new PressHold(
            this._settings,
            this._interfaceSettings,
            () => this._table,
            _,
            source => this._ibusRedirect?.isActiveFor(source) ?? false,
        );

        this._dbusBridge = new DbusBridge(
            this._settings,
            this._interfaceSettings,
            _,
        );

        this._indicator = null;
        if (this._settings.get_boolean('show-indicator'))
            this._addIndicator();
        else
            this._clearPause();

        const rebind = () => {
            this._unbind();
            this._bind();
        };
        const toggleIndicator = () => {
            if (this._settings.get_boolean('show-indicator')) {
                this._addIndicator();
            } else {
                this._removeIndicator();
                this._clearPause();
            }
        };
        const reloadTable = () => {
            this._table = this._loadTable();
        };

        this._settings.connectObject(
            'changed::enabled', rebind,
            'changed::paused', rebind,
            'changed::enabled-sets', reloadTable,
            'changed::custom-accents', reloadTable,
            'changed::custom-first', reloadTable,
            'changed::override-table-only', reloadTable,
            'changed::sort-by-recent', reloadTable,
            'changed::recent-picks', reloadTable,
            'changed::show-indicator', toggleIndicator,
            this);
    }

    disable() {
        this._unbind();
        this._removeIndicator();

        if (this._dbusBridge) {
            this._dbusBridge.destroy();
            this._dbusBridge = null;
        }
        if (this._ibusRedirect) {
            this._ibusRedirect.destroy();
            this._ibusRedirect = null;
        }
        if (this._pressHold) {
            this._pressHold.destroy();
            this._pressHold = null;
        }
        if (this._picker) {
            this._picker.destroy();
            this._picker = null;
        }
        if (this._settings) {
            this._settings.disconnectObject(this);
            this._settings = null;
        }
        this._interfaceSettings = null;
        this._table = null;
        this._baseTable = null;
        this._baseKey = null;
    }

    _addIndicator() {
        if (this._indicator)
            return;
        this._indicator = new AccentHoldPlusIndicator(
            this._settings,
            `${this.path}/icons/accent-hold-plus-symbolic.svg`,
            () => this.openPreferences(),
            () => this._picker?.start(),
        );
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    _removeIndicator() {
        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }

    _clearPause() {
        if (this._settings.get_boolean('paused'))
            this._settings.reset('paused');
    }

    _bind() {
        if (this._bound)
            return;
        if (!this._settings.get_boolean('enabled') ||
            this._settings.get_boolean('paused'))
            return;
        Main.wm.addKeybinding(
            SHORTCUT_KEY,
            this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._picker.start(),
        );
        this._bound = true;
    }

    _unbind() {
        if (!this._bound)
            return;
        Main.wm.removeKeybinding(SHORTCUT_KEY);
        this._bound = false;
    }

    _loadTable() {
        const enabledSets = this._settings.get_strv('enabled-sets');
        const customRaw = this._settings.get_string('custom-accents');
        const customFirst = this._settings.get_boolean('custom-first');
        const overrideOnly = this._settings.get_boolean('override-table-only');
        const baseKey = `${enabledSets.join('\u0000')}\u0001${customFirst ? 1 : 0}${overrideOnly ? 1 : 0}\u0001${customRaw}`;
        // Base catalog only changes when its inputs change; picking a variant only
        // rewrites "recent-picks", which now reorders the cached base in place-free O(k).
        if (baseKey !== this._baseKey || !this._baseTable) {
            const parsed = parseTable(customRaw);
            if (parsed === null && !this._tableWarned) {
                this._tableWarned = true;
                console.warn('accent-hold-plus: invalid JSON in "custom-accents"; ignoring custom entries');
            } else if (parsed !== null) {
                this._tableWarned = false;
            }
            this._baseTable = compileCharacterTable(enabledSets, parsed ?? {}, {
                customFirst,
                overrideOnly,
            });
            this._baseKey = baseKey;
        }
        if (!this._settings.get_boolean('sort-by-recent'))
            return this._baseTable;
        const recentPicks = parseTable(this._settings.get_string('recent-picks')) ?? {};
        return applyRecentPicks(this._baseTable, recentPicks);
    }
}
