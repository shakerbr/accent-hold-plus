import * as IBusManager from 'resource:///org/gnome/shell/misc/ibusManager.js';
import * as KeyboardStatus from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import {isLayoutAllowed} from './pressHold.js';

export const UNIVERSAL_ENGINE = 'accent-hold-plus:universal';

// Transparently redirects ANY allowed GNOME 'xkb:*' engine request to the single
// universal IBus engine ('accent-hold-plus:universal') while leaving
// org.gnome.desktop.input-sources 100% stock native — zero hardcoded languages,
// zero reinstall needed when adding/removing layouts (en, ar, de, fr, anything).
// Non-XKB IME engines (e.g. CJK input methods) pass through untouched.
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

        this._install();

        this._mgr.connectObject('ready', (_mgr, ready) => {
            if (ready)
                this.syncCurrentSource();
        }, this);

        this._settings.connectObject(
            'changed::press-and-hold', () => this.syncCurrentSource(),
            'changed::paused', () => this.syncCurrentSource(),
            'changed::layout-mode', () => this.syncCurrentSource(),
            'changed::layouts', () => this.syncCurrentSource(),
            this);

        this.syncCurrentSource();
    }

    _install() {
        if (this._origSetEngine)
            return;
        this._hadOwnSetEngine = Object.prototype.hasOwnProperty.call(this._mgr, 'setEngine');
        const orig = this._mgr.setEngine;
        this._origSetEngine = orig;
        this._mgr.setEngine = async id => {
            const {target, layoutKey, redirected} = this._resolveTarget(id);
            this._lastRequested = id;
            this._activeRedirect = redirected;
            this._activeLayoutKey = redirected ? layoutKey : null;
            this._onContextChanged?.(redirected);
            return this._applySerialized(target);
        };
    }

    // Serialize setEngine calls so overlapping unlock/ready/layout events never trigger
    // concurrent set_global_engine_async D-Bus calls (which ibus-daemon cancels, causing
    // GNOME's IBusManager to fall back to stock 'xkb:us::eng').
    async _applySerialized(target) {
        if (!this._origSetEngine || !target)
            return;
        if (this._inFlight) {
            if (this._inFlightTarget === target && !this._pendingTarget)
                return this._inFlight;
            this._pendingTarget = target;
            return this._inFlight;
        }
        if (this._mgr?._currentEngineName === target)
            return;

        this._inFlightTarget = target;
        const p = Promise.resolve(this._origSetEngine.call(this._mgr, target))
            .catch(() => {})
            .finally(() => {
                this._inFlight = null;
                this._inFlightTarget = null;
                const next = this._pendingTarget;
                this._pendingTarget = null;
                if (next && this._origSetEngine && this._mgr?._currentEngineName !== next)
                    this._applySerialized(next);
            });
        this._inFlight = p;
        return p;
    }

    _xkbLayoutKeyFromEngineId(engineId) {
        if (!engineId || !engineId.startsWith('xkb:'))
            return null;
        const parts = engineId.split(':');
        const name = parts[1] ?? '';
        const variant = parts[2] ?? '';
        if (!name)
            return null;
        return variant ? `${name}+${variant}` : name;
    }

    _resolveTarget(engineId) {
        if (!this._settings || !engineId || !engineId.startsWith('xkb:'))
            return {target: engineId, layoutKey: null, redirected: false};
        if (!this._settings.get_boolean('press-and-hold') || this._settings.get_boolean('paused'))
            return {target: engineId, layoutKey: null, redirected: false};
        const layoutKey = this._xkbLayoutKeyFromEngineId(engineId);
        if (!layoutKey)
            return {target: engineId, layoutKey: null, redirected: false};
        const mode = this._settings.get_string('layout-mode');
        const list = this._settings.get_strv('layouts');
        if (!isLayoutAllowed(mode, list, {type: 'xkb', id: layoutKey, xkbId: layoutKey}))
            return {target: engineId, layoutKey, redirected: false};
        if (!this._mgr.getEngineDesc(UNIVERSAL_ENGINE))
            return {target: engineId, layoutKey, redirected: false};
        return {target: UNIVERSAL_ENGINE, layoutKey, redirected: true};
    }

    _currentNativeEngineId() {
        const src = KeyboardStatus.getInputSourceManager().currentSource;
        if (!src)
            return null;
        if (src.type === 'ibus')
            return src.id;
        if (src.type === 'xkb') {
            const [name, variant = ''] = src.id.split('+');
            const xkbInfo = KeyboardStatus.getInputSourceManager()._xkbInfo;
            const lang = xkbInfo?.get_languages_for_layout?.(src.id)?.[0] ?? 'eng';
            return `xkb:${name}:${variant}:${lang}`;
        }
        return null;
    }

    isActiveFor(source) {
        if (!source || source.type !== 'xkb' || !this._activeRedirect)
            return false;
        if (this._activeLayoutKey !== source.id)
            return false;
        // If IBus fell back to the stock XKB engine after an error, let imPatch take over.
        const current = this._mgr?._currentEngineName;
        if (current && current !== UNIVERSAL_ENGINE)
            return false;
        return true;
    }

    syncCurrentSource() {
        const nativeId = this._currentNativeEngineId() ?? this._lastRequested;
        if (!nativeId || !this._origSetEngine)
            return;
        const {target, layoutKey, redirected} = this._resolveTarget(nativeId);
        this._lastRequested = nativeId;
        this._activeRedirect = redirected;
        this._activeLayoutKey = redirected ? layoutKey : null;
        this._onContextChanged?.(redirected);
        this._applySerialized(target);
    }

    destroy() {
        this._settings?.disconnectObject(this);
        this._mgr?.disconnectObject(this);
        this._pendingTarget = null;
        this._inFlight = null;
        this._inFlightTarget = null;
        const orig = this._origSetEngine;
        const restoreId = this._activeRedirect ? this._lastRequested : null;
        if (orig) {
            if (this._hadOwnSetEngine)
                this._mgr.setEngine = orig;
            else
                delete this._mgr.setEngine;
            this._origSetEngine = null;
            this._hadOwnSetEngine = false;
            if (restoreId)
                Promise.resolve(orig.call(this._mgr, restoreId)).catch(() => {});
        }
        this._activeRedirect = false;
        this._activeLayoutKey = null;
        this._lastRequested = null;
        this._onContextChanged = null;
        this._settings = null;
        this._mgr = null;
    }
}
