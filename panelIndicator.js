import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

export const AccentHoldPlusIndicator = GObject.registerClass(
class AccentHoldPlusIndicator extends PanelMenu.Button {
    _init(settings, iconPath, openPreferences, openPicker, gettext) {
        const _ = gettext || ((s) => s);
        super._init(0.0, _('Accent Hold Plus'));

        this._settings = settings;
        this._openPreferences = openPreferences;
        this._openPicker = openPicker;

        this.add_child(new St.Icon({
            gicon: Gio.icon_new_for_string(iconPath),
            style_class: 'system-status-icon',
        }));

        this._toggle = new PopupMenu.PopupSwitchMenuItem(
            _('Enabled'), !this._settings.get_boolean('paused'));
        this._toggle.connectObject('toggled', (_item, state) => {
            if (this._settings.get_boolean('paused') === state)
                this._settings.set_boolean('paused', !state);
        }, this);
        this.menu.addMenuItem(this._toggle);

        const pickerItem = new PopupMenu.PopupMenuItem(_('Open Picker…'));
        pickerItem.connectObject('activate', () => this._openPicker?.(), this);
        this.menu.addMenuItem(pickerItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const prefsItem = new PopupMenu.PopupMenuItem(_('Preferences'));
        prefsItem.connectObject('activate', () => this._openPreferences(), this);
        this.menu.addMenuItem(prefsItem);

        const hideItem = new PopupMenu.PopupMenuItem(_('Hide this icon'));
        hideItem.connectObject('activate',
            () => this._settings.set_boolean('show-indicator', false), this);
        this.menu.addMenuItem(hideItem);

        this._settings.connectObject('changed::paused', () => {
            this._toggle.setToggleState(!this._settings.get_boolean('paused'));
        }, this);
    }

    destroy() {
        this._settings?.disconnectObject(this);
        this._settings = null;
        this._openPreferences = null;
        this._openPicker = null;
        this._toggle = null;
        super.destroy();
    }
});

export function addIndicator(uuid, settings, iconPath, openPreferences, openPicker, gettext) {
    const indicator = new AccentHoldPlusIndicator(settings, iconPath, openPreferences, openPicker, gettext);
    Main.panel.addToStatusArea(uuid, indicator);
    return indicator;
}
