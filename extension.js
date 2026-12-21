import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import {AccentPicker} from './accentPicker.js';
import {PressHold} from './pressHold.js';
import {addIndicator} from './panelIndicator.js';
import {DbusBridge} from './dbusBridge.js';
import {IbusRedirect} from './ibusRedirect.js';
import {compileCharacterTable, parseTable} from './characterSets.js';

const SHORTCUT_KEY = 'accent-hold-plus-shortcut';

export default class AccentHoldPlusExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._tableWarned = false;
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
    }

    _addIndicator() {
        if (this._indicator)
            return;
        const iconPath = `${this.path}/icons/accent-hold-plus-symbolic.svg`;
        this._indicator = addIndicator(
            this.uuid,
            this._settings,
            iconPath,
            () => this.openPreferences(),
            () => this._picker?.start(),
            _,
        );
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
        const parsed = parseTable(customRaw);
        if (parsed === null && !this._tableWarned) {
            this._tableWarned = true;
            console.warn('accent-hold-plus: invalid JSON in "custom-accents"; ignoring custom entries');
        } else if (parsed !== null) {
            this._tableWarned = false;
        }
        return compileCharacterTable(enabledSets, parsed ?? {}, {
            customFirst: this._settings.get_boolean('custom-first'),
            overrideOnly: this._settings.get_boolean('override-table-only'),
        });
    }
}
