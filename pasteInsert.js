import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

// Clipboard paste fallback for apps without Wayland text-input (XWayland, Qt 5).
// Derived from Accent Hold (d101c/accent-hold, GPL-2.0); fixes dropped rapid second inserts.

const RESTORE_DELAY_MS = 400;
const SELECTIONS = [St.ClipboardType.CLIPBOARD, St.ClipboardType.PRIMARY];

export class PasteInsert {
    constructor() {
        this._device = null;
        this._restoreId = 0;
        this._saved = null;
        this._job = null;
        this._pendingText = null;
    }

    insert(text) {
        if (!text)
            return;
        // If a clipboard snapshot is still in flight, queue the latest character
        // instead of dropping it silently.
        if (this._job) {
            this._pendingText = text;
            return;
        }
        const clipboard = St.Clipboard.get_default();
        if (this._restoreId) {
            this._paste(clipboard, text);
            return;
        }
        const job = {};
        this._job = job;
        this._pendingText = null;
        const saved = [];
        let pending = SELECTIONS.length;
        SELECTIONS.forEach((type, i) => {
            this._save(clipboard, type, content => {
                saved[i] = content;
                if (--pending === 0) {
                    if (this._job !== job)
                        return;
                    this._job = null;
                    this._saved = saved;
                    const chosen = this._pendingText ?? text;
                    this._pendingText = null;
                    this._paste(clipboard, chosen);
                }
            });
        });
    }

    _save(clipboard, type, done) {
        clipboard.get_text(type, (_c, text) => {
            if (text !== null) {
                done({text});
                return;
            }
            const mimetype = clipboard.get_mimetypes(type)[0];
            if (!mimetype) {
                done(null);
                return;
            }
            clipboard.get_content(type, mimetype, (_c2, bytes) =>
                done(bytes ? {mimetype, bytes} : null));
        });
    }

    _paste(clipboard, text) {
        for (const type of SELECTIONS)
            clipboard.set_text(type, text);

        if (!this._device) {
            const seat = global.stage.context.get_backend().get_default_seat();
            this._device = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        }
        const time = GLib.get_monotonic_time();
        const {PRESSED, RELEASED} = Clutter.KeyState;
        this._device.notify_keyval(time, Clutter.KEY_Shift_L, PRESSED);
        this._device.notify_keyval(time, Clutter.KEY_Insert, PRESSED);
        this._device.notify_keyval(time, Clutter.KEY_Insert, RELEASED);
        this._device.notify_keyval(time, Clutter.KEY_Shift_L, RELEASED);

        if (this._restoreId) {
            GLib.source_remove(this._restoreId);
            this._restoreId = 0;
        }
        this._restoreId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESTORE_DELAY_MS, () => {
            this._restoreId = 0;
            this._restore(clipboard);
            return GLib.SOURCE_REMOVE;
        });
    }

    _restore(clipboard) {
        const saved = this._saved;
        this._saved = null;
        if (!saved)
            return;
        SELECTIONS.forEach((type, i) => {
            const content = saved[i];
            if (!content)
                clipboard.set_text(type, '');
            else if ('text' in content)
                clipboard.set_text(type, content.text);
            else
                clipboard.set_content(type, content.mimetype, content.bytes);
        });
    }

    destroy() {
        this._job = null;
        this._pendingText = null;
        if (this._restoreId) {
            GLib.source_remove(this._restoreId);
            this._restoreId = 0;
            this._restore(St.Clipboard.get_default());
        }
        this._saved = null;
        this._device = null;
    }
}
