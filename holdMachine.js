// Press-and-hold & PowerToys-style trigger state machine (pure ES module, zero Shell imports).
// Derived from Accent Hold (d101c/accent-hold, GPL-2.0) and extended with:
//   - activationMode: hold | space | arrows | space-or-arrows | hold-or-space
//   - spaceWhenOpen: dismiss | cycle | confirm
//   - keycode-based _swallowed tracking (fixes stuck entries when Shift changes mid-press)
//   - arbitrary pageSize (0 = All variants without pagination, or 5..60 per page)
//   - live Shift-tap case toggle and explicit toggleCase() / stepPage() actions

const DIGIT_ROW_FIRST = 2;  // KEY_1 = 2 (evdev)
const DIGIT_ROW_LAST = 10;  // KEY_9 = 10 (evdev)
export const MAX_DIGIT_LABELS = DIGIT_ROW_LAST - DIGIT_ROW_FIRST + 1;

export const IDLE = 'idle';
export const ARMED = 'armed';
export const OPEN = 'open';

const NAV_PREV = new Set(['Left', 'Up', 'KP_Left', 'KP_Up', 'ISO_Left_Tab']);
const NAV_NEXT = new Set(['Right', 'Down', 'KP_Right', 'KP_Down', 'Tab']);
const TRIGGER_PREV = new Set(['Left', 'KP_Left']);
const TRIGGER_NEXT = new Set(['Right', 'KP_Right']);
const NAV_PAGE_PREV = new Set(['Page_Up', 'KP_Page_Up']);
const NAV_PAGE_NEXT = new Set(['Page_Down', 'KP_Page_Down']);
const NAV_CONFIRM = new Set(['Return', 'KP_Enter']);
const NAV_SPACE = new Set(['space']);
const NAV_CANCEL = new Set(['Escape']);
const SHIFT_KEYS = new Set(['Shift_L', 'Shift_R']);

export const NAV_KEYS = new Set([
    ...NAV_PREV, ...NAV_NEXT, ...NAV_PAGE_PREV, ...NAV_PAGE_NEXT,
    ...NAV_CONFIRM, ...NAV_SPACE, ...NAV_CANCEL,
]);

const RELEASE_MASK = 1 << 30;
export const SHORTCUT_MASK = (1 << 2) | (1 << 3) | (1 << 5) | (1 << 6) |
    (1 << 26) | (1 << 27) | (1 << 28);

export const MODIFIER_KEYS = new Set([
    'Shift_L', 'Shift_R', 'Control_L', 'Control_R', 'Alt_L', 'Alt_R',
    'Meta_L', 'Meta_R', 'Super_L', 'Super_R', 'Hyper_L', 'Hyper_R',
    'Caps_Lock', 'Shift_Lock', 'Num_Lock', 'Scroll_Lock',
    'ISO_Level3_Shift', 'ISO_Level5_Shift', 'Mode_switch',
    'ISO_Next_Group', 'ISO_Prev_Group', 'Multi_key',
]);

export function makeKey(fields) {
    return {
        keyval: 0, keycode: 0, state: 0, char: '', release: false,
        shortcut: false, modifier: false, shiftKey: false, name: '',
        keypadDigit: -1, ...fields,
    };
}

export function describeKey(keyval, keycode, state, name, unicode) {
    let char = unicode;
    if (typeof char === 'number')
        char = char > 0 ? String.fromCodePoint(char) : '';
    if (!char) {
        char = '';
    } else {
        const c = char.length === 1 ? char.charCodeAt(0) : -1;
        const printable = (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff);
        if (!printable && /\p{C}/u.test(char))
            char = '';
    }
    let keypadDigit = -1;
    if (name.length === 4 && name.charCodeAt(0) === 75 && name.charCodeAt(1) === 80 &&
        name.charCodeAt(2) === 95) {
        const d = name.charCodeAt(3) - 49;
        if (d >= 0 && d <= 8)
            keypadDigit = d;
    }
    return {
        keyval,
        keycode,
        state: state & ~RELEASE_MASK,
        char,
        release: (state & RELEASE_MASK) !== 0,
        shortcut: (state & SHORTCUT_MASK) !== 0,
        modifier: MODIFIER_KEYS.has(name),
        shiftKey: SHIFT_KEYS.has(name),
        name: NAV_KEYS.has(name) ? name : '',
        keypadDigit,
    };
}

export function alternateCaseChar(ch) {
    if (!ch || ch.length !== 1)
        return null;
    const lower = ch.toLowerCase();
    const upper = ch.toUpperCase();
    if (lower === upper)
        return null;
    return ch === lower ? upper : lower;
}

const SURROGATE_RE = /[\uD800-\uDFFF]/;

// Map a code-point position (as reported by GNOME surrounding text) to its
// UTF-16 index without materializing an Array.from(text) copy. Validates that
// both cursor and anchor lie within the text; returns -1 when out of range.
function codePointIndex(text, cursor, anchor) {
    const pos = Math.min(cursor, anchor);
    const maxPos = Math.max(cursor, anchor);
    if (!Number.isInteger(pos) || !Number.isInteger(maxPos) || pos < 0)
        return -1;
    // Fast path: no surrogate pairs => code-point length === string length.
    if (!SURROGATE_RE.test(text))
        return maxPos <= text.length ? pos : -1;
    const len = text.length;
    let i = 0;
    let units = 0;
    let posUnit = pos === 0 ? 0 : -1;
    while (units < maxPos && i < len) {
        if (units === pos)
            posUnit = i;
        const c = text.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < len) {
            const c2 = text.charCodeAt(i + 1);
            i += c2 >= 0xdc00 && c2 <= 0xdfff ? 2 : 1;
        } else {
            i++;
        }
        units++;
    }
    if (units < maxPos)
        return -1;
    return posUnit === -1 ? i : posUnit;
}

// Count consecutive `base` code points immediately before UTF-16 index `unit`.
function trailingRun(text, unit, base) {
    if (!base)
        return 0;
    const baseCp = base.codePointAt(0);
    if (base.length !== (baseCp > 0xffff ? 2 : 1))
        return 0;
    let i = unit;
    let n = 0;
    if (base.length === 1 && (baseCp < 0xd800 || baseCp > 0xdfff)) {
        while (i > 0 && text.charCodeAt(i - 1) === baseCp) {
            n++;
            i--;
        }
        return n;
    }
    while (i > 0) {
        let prev = i - 1;
        const c = text.charCodeAt(prev);
        if (c >= 0xdc00 && c <= 0xdfff && prev > 0) {
            const h = text.charCodeAt(prev - 1);
            if (h >= 0xd800 && h <= 0xdbff)
                prev--;
        }
        if (text.codePointAt(prev) !== baseCp)
            break;
        n++;
        i = prev;
    }
    return n;
}

export function surroundingInfo(surrounding, base) {
    if (!Array.isArray(surrounding) || surrounding.length < 2)
        return {run: -1, hasSelection: false};
    const [text, cursor] = surrounding;
    const anchor = surrounding.length >= 3 ? surrounding[2] : cursor;
    if (typeof text !== 'string' || typeof cursor !== 'number' || typeof anchor !== 'number')
        return {run: -1, hasSelection: false};
    if (cursor < 0 || anchor < 0)
        return {run: -1, hasSelection: false};
    const unit = codePointIndex(text, cursor, anchor);
    if (unit < 0)
        return {run: -1, hasSelection: false};
    return {run: trailingRun(text, unit, base), hasSelection: cursor !== anchor};
}

export function snapshotSurrounding(surrounding) {
    if (!Array.isArray(surrounding) || surrounding.length < 2)
        return {supported: false, text: null, cursor: -1, anchor: -1};
    const [text, cursor] = surrounding;
    const anchor = surrounding.length >= 3 ? surrounding[2] : cursor;
    if (typeof text !== 'string' || typeof cursor !== 'number' || typeof anchor !== 'number')
        return {supported: false, text: null, cursor: -1, anchor: -1};
    return {supported: true, text, cursor, anchor};
}

export function planReplacement(before, now, base) {
    if (!now || !now.supported || typeof now.text !== 'string')
        return {strategy: 'backspace', count: 1};

    const {run: nowRun, hasSelection: nowHasSel} = surroundingInfo([now.text, now.cursor, now.anchor], base);
    if (nowRun < 0)
        return {strategy: 'backspace', count: 1};

    const hasBefore = Boolean(before && before.supported && typeof before.text === 'string');
    const unchanged = hasBefore &&
        before.text === now.text && before.cursor === now.cursor && before.anchor === now.anchor;

    if (nowHasSel) {
        if (nowRun > 0 && !unchanged)
            return {strategy: 'backspace', count: 2};
        return {strategy: 'sentinel_delete', count: 2};
    }

    if (unchanged)
        return {strategy: 'sentinel_delete', count: 2};

    if (hasBefore && before.cursor === before.anchor) {
        const beforeRun = surroundingRun([before.text, before.cursor, before.anchor], base);
        if (beforeRun >= 0 && nowRun > beforeRun)
            return {strategy: 'delete_surrounding', count: nowRun - beforeRun};
        return {strategy: 'sentinel_delete', count: 2};
    }

    if (nowRun >= 1)
        return {strategy: 'delete_surrounding', count: 1};
    return {strategy: 'sentinel_delete', count: 2};
}

export function surroundingRun(surrounding, base) {
    if (!Array.isArray(surrounding) || surrounding.length < 2)
        return -1;
    const [text, cursor] = surrounding;
    const anchor = surrounding.length >= 3 ? surrounding[2] : cursor;
    if (typeof text !== 'string' || typeof cursor !== 'number' || cursor !== anchor)
        return -1;
    const unit = codePointIndex(text, cursor, cursor);
    if (unit < 0)
        return -1;
    return trailingRun(text, unit, base);
}

export function deletableCount(before, now) {
    if (now < 1)
        return 0;
    if (before < 0)
        return 1;
    return now > before ? now - before : 0;
}

function digitIndex(key) {
    if (key.keycode >= DIGIT_ROW_FIRST && key.keycode <= DIGIT_ROW_LAST)
        return key.keycode - DIGIT_ROW_FIRST;
    return key.keypadDigit;
}

// 0 means "All variants" (no pagination). Otherwise clamp to 5..60.
export function normalizePageSize(size) {
    const n = Number(size);
    if (!Number.isFinite(n) || n <= 0)
        return 0;
    return Math.max(5, Math.min(60, Math.round(n)));
}

export function effectivePageSize(pageSize, totalCount) {
    const norm = normalizePageSize(pageSize);
    return norm === 0 ? Math.max(1, totalCount) : norm;
}

export function usesHoldTimer(activationMode) {
    return activationMode === 'hold' || activationMode === 'hold-or-space';
}

export function usesSpaceTrigger(activationMode) {
    return activationMode === 'space' || activationMode === 'space-or-arrows' || activationMode === 'hold-or-space';
}

export function usesArrowTrigger(activationMode) {
    return activationMode === 'arrows' || activationMode === 'space-or-arrows';
}

export class HoldMachine {
    constructor(getTable, optionsOrPickOnRelease = {}, sameKeyNextLegacy = null) {
        this._getTable = getTable;
        if (typeof optionsOrPickOnRelease === 'function') {
            const pickOnRelease = optionsOrPickOnRelease;
            const sameKeyNext = sameKeyNextLegacy || (() => false);
            this._opts = {
                activationMode: () => 'hold',
                pickMode: () => pickOnRelease() ? 'release' : (sameKeyNext() ? 'same-key' : 'stay'),
                spaceWhenOpen: () => 'dismiss',
                spaceMinHoldMs: () => 180,
                spaceMaxHoldMs: () => 480,
                shiftCaseToggle: () => false,
                useNumberKeys: () => true,
                wrapNavigation: () => true,
                pageSize: () => MAX_DIGIT_LABELS,
            };
        } else {
            const opts = optionsOrPickOnRelease || {};
            this._opts = {
                activationMode: opts.activationMode ?? (() => 'hold'),
                pickMode: opts.pickMode ?? (() => 'stay'),
                spaceWhenOpen: opts.spaceWhenOpen ?? (() => 'dismiss'),
                spaceMinHoldMs: opts.spaceMinHoldMs ?? (() => 180),
                spaceMaxHoldMs: opts.spaceMaxHoldMs ?? (() => 480),
                shiftCaseToggle: opts.shiftCaseToggle ?? (() => true),
                useNumberKeys: opts.useNumberKeys ?? (() => true),
                wrapNavigation: opts.wrapNavigation ?? (() => true),
                pageSize: opts.pageSize ?? (() => MAX_DIGIT_LABELS),
            };
        }
        this._swallowed = new Set();
        this._toIdle();
    }

    _activationMode() {
        return this._opts.activationMode();
    }

    _pickMode() {
        return this._opts.pickMode();
    }

    _spaceWhenOpen() {
        return this._opts.spaceWhenOpen();
    }

    _rawPageSize() {
        return normalizePageSize(this._opts.pageSize());
    }

    _hasAltCase(base) {
        const alt = alternateCaseChar(base);
        if (!alt)
            return false;
        const v = this._getTable()[alt];
        return Array.isArray(v) && v.length > 0;
    }

    _popupPayload(initialIndex = this.index) {
        return {
            base: this.base,
            candidates: this.candidates,
            index: initialIndex,
            pageSize: this.pageSize,
            hasAltCase: this._hasAltCase(this.base),
        };
    }

    key(key, nowMs = Date.now()) {
        if (this._swallowed.has(key.keycode)) {
            if (key.release)
                this._swallowed.delete(key.keycode);
            return {consumed: true, actions: []};
        }
        const held = this.held;
        let result;
        if (this.state === OPEN)
            result = this._keyOpen(key);
        else if (this.state === ARMED)
            result = this._keyArmed(key, nowMs);
        else
            result = this._keyIdle(key, nowMs);

        if (result.consumed && !key.release && key.keycode !== held)
            this._swallowed.add(key.keycode);
        return result;
    }

    holdElapsed() {
        if (this.state !== ARMED)
            return [];
        if (!usesHoldTimer(this._activationMode()))
            return [];
        return this._openFromArmed(this._pickMode() === 'release' ? -1 : 0);
    }

    _openFromArmed(initialIndex) {
        const variants = this._getTable()[this.base];
        if (!Array.isArray(variants) || variants.length === 0) {
            this._toIdle();
            return [];
        }
        this.state = OPEN;
        this.candidates = variants.slice();
        this.pageSize = this._rawPageSize();
        this.index = Math.min(initialIndex, this.candidates.length - 1);
        this._shiftTapPending = false;
        return [['release', this.heldKey], ['show', this._popupPayload()]];
    }

    candidateClicked(globalIndex) {
        if (this.state !== OPEN || globalIndex < 0 || globalIndex >= this.candidates.length)
            return [];
        return this._choose(globalIndex);
    }

    stepPage(delta) {
        if (this.state !== OPEN)
            return [];
        const total = this.candidates.length;
        const size = effectivePageSize(this.pageSize, total);
        if (total <= size)
            return [];
        const pages = Math.ceil(total / size);
        const curPage = this.index >= 0 ? Math.floor(this.index / size) : 0;
        const nextPage = (curPage + delta + pages) % pages;
        this.index = Math.min(total - 1, nextPage * size);
        return [['move', this.index]];
    }

    toggleCase() {
        if (this.state !== OPEN)
            return [];
        const alt = alternateCaseChar(this.base);
        if (!alt)
            return [];
        const variants = this._getTable()[alt];
        if (!Array.isArray(variants) || variants.length === 0)
            return [];
        this.base = alt;
        this.candidates = variants.slice();
        this.index = this.index < 0 ? -1 : Math.min(this.index, this.candidates.length - 1);
        return [['show', this._popupPayload()]];
    }

    cancel() {
        const actions = [];
        if (this.state === OPEN)
            actions.push(['hide']);
        else if (this.state === ARMED)
            actions.push(['disarm']);
        this._toIdle();
        this._swallowed.clear();
        return actions;
    }

    _keyIdle(key, nowMs) {
        const variants = this._getTable()[key.char];
        if (!key.release && !key.shortcut && Array.isArray(variants) && variants.length > 0) {
            this.state = ARMED;
            this.base = key.char;
            this.originalBase = key.char;
            this.held = key.keycode;
            this.heldKey = key;
            this.armedAt = nowMs;
            // Only arm the hold timeout when hold-timer activation is enabled.
            const actions = usesHoldTimer(this._activationMode()) ? [['arm', key]] : [['track', key]];
            return {consumed: false, actions};
        }
        return {consumed: false, actions: []};
    }

    _keyArmed(key, nowMs) {
        if (key.keycode === this.held) {
            if (key.release) {
                this._toIdle();
                return {consumed: false, actions: [['disarm']]};
            }
            // Swallow auto-repeat only when hold timer is active; in Space/Arrow modes,
            // keep the key armed until the trigger key is pressed (or released).
            return {consumed: usesHoldTimer(this._activationMode()), actions: []};
        }

        const mode = this._activationMode();
        const elapsed = nowMs - this.armedAt;
        const minMs = Math.max(0, this._opts.spaceMinHoldMs());
        const maxMs = Math.max(0, this._opts.spaceMaxHoldMs());
        const guardOk = elapsed >= minMs && (maxMs === 0 || elapsed <= Math.max(minMs, maxMs));

        if (!key.release && !key.shortcut && guardOk) {
            if (NAV_SPACE.has(key.name) && usesSpaceTrigger(mode)) {
                const actions = this._openFromArmed(0);
                if (actions.length > 0) {
                    actions.unshift(['disarm']);
                    return {consumed: true, actions};
                }
            }
            if (usesArrowTrigger(mode) && (TRIGGER_PREV.has(key.name) || TRIGGER_NEXT.has(key.name))) {
                const variants = this._getTable()[this.base];
                if (Array.isArray(variants) && variants.length > 0) {
                    const startIdx = TRIGGER_PREV.has(key.name) ? variants.length - 1 : 0;
                    const actions = this._openFromArmed(startIdx);
                    if (actions.length > 0) {
                        actions.unshift(['disarm']);
                        return {consumed: true, actions};
                    }
                }
            }
        }

        if (key.release || key.modifier)
            return {consumed: false, actions: []};
        this._toIdle();
        const result = this._keyIdle(key, nowMs);
        result.actions.unshift(['disarm']);
        return result;
    }

    _keyOpen(key) {
        if (key.shiftKey && this._opts.shiftCaseToggle()) {
            if (!key.release) {
                this._shiftTapPending = true;
                return {consumed: false, actions: []};
            }
            if (this._shiftTapPending) {
                this._shiftTapPending = false;
                const actions = this.toggleCase();
                if (actions.length > 0)
                    return {consumed: false, actions};
            }
            return {consumed: false, actions: []};
        }

        if (!key.release)
            this._shiftTapPending = false;

        if (key.keycode === this.held) {
            if (key.release) {
                if (this._pickMode() === 'release') {
                    const actions = this.index >= 0 ? this._choose(this.index) : [['hide']];
                    this._toIdle();
                    return {consumed: false, actions};
                }
                this.released = true;
                return {consumed: false, actions: []};
            }
            if (!this.released)
                return {consumed: true, actions: []};
            if (this._pickMode() === 'same-key' && !key.shortcut) {
                this._swallowed.add(key.keycode);
                this.index = (this.index + 1) % this.candidates.length;
                return {consumed: true, actions: [['move', this.index]]};
            }
            return this._newKey(key);
        }
        if (key.release || key.modifier)
            return {consumed: false, actions: []};

        // Digits 1..9 pick from the first 9 items of the active page when enabled.
        const digit = digitIndex(key);
        if (digit >= 0 && !key.shortcut && this._opts.useNumberKeys()) {
            const size = effectivePageSize(this.pageSize, this.candidates.length);
            const pageStart = this.index >= 0
                ? Math.floor(this.index / size) * size
                : 0;
            if (digit < size && digit < MAX_DIGIT_LABELS && pageStart + digit < this.candidates.length)
                return {consumed: true, actions: this._choose(pageStart + digit)};
            return {consumed: true, actions: []};
        }

        if (NAV_PAGE_PREV.has(key.name))
            return {consumed: true, actions: this.stepPage(-1)};
        if (NAV_PAGE_NEXT.has(key.name))
            return {consumed: true, actions: this.stepPage(1)};

        if (NAV_PREV.has(key.name) || NAV_NEXT.has(key.name)) {
            const n = this.candidates.length;
            const step = NAV_PREV.has(key.name) ? -1 : 1;
            if (this._opts.wrapNavigation()) {
                this.index = this.index < 0 && step < 0 ? n - 1 : (this.index + step + n) % n;
            } else {
                const start = this.index < 0 ? (step < 0 ? n - 1 : 0) : this.index + step;
                this.index = Math.max(0, Math.min(n - 1, start));
            }
            return {consumed: true, actions: [['move', this.index]]};
        }

        if (NAV_SPACE.has(key.name) && !key.shortcut) {
            const sp = this._spaceWhenOpen();
            if (sp === 'cycle' || usesSpaceTrigger(this._activationMode())) {
                const n = this.candidates.length;
                this.index = (this.index + 1) % n;
                return {consumed: true, actions: [['move', this.index]]};
            }
            if (sp === 'confirm' && this.index >= 0)
                return {consumed: true, actions: this._choose(this.index)};
            this._toIdle();
            return {consumed: false, actions: [['hide']]};
        }

        if (NAV_CONFIRM.has(key.name) && this.index >= 0)
            return {consumed: true, actions: this._choose(this.index)};
        if (NAV_CONFIRM.has(key.name)) {
            this._toIdle();
            return {consumed: false, actions: [['hide']]};
        }
        if (NAV_CANCEL.has(key.name)) {
            this._toIdle();
            return {consumed: true, actions: [['hide']]};
        }

        return this._newKey(key);
    }

    _newKey(key) {
        this._toIdle();
        const result = this._keyIdle(key, Date.now());
        result.actions.unshift(['hide']);
        return result;
    }

    _choose(index) {
        const base = this.originalBase ?? this.base;
        const text = this.candidates[index];
        this._toIdle();
        return [['hide'], ['replace', base, text]];
    }

    _toIdle() {
        this.state = IDLE;
        this.base = null;
        this.originalBase = null;
        this.held = null;
        this.heldKey = null;
        this.armedAt = 0;
        this.released = false;
        this._shiftTapPending = false;
        this.candidates = [];
        this.pageSize = MAX_DIGIT_LABELS;
        this.index = 0;
    }
}

const IM_CONSUMED = {};

export function installKeyFilter(proto, filter) {
    const origProcess = proto.process_key_event_async;
    const origFinish = proto.process_key_event_async_finish;
    let active = true;

    const wrapProcess = function (a, b, c, d, e) {
        const argc = arguments.length;
        const cb = arguments[argc - 1];
        if (active && typeof cb === 'function' && filter(a, b, c)) {
            cb(this, IM_CONSUMED);
            return undefined;
        }
        if (argc === 5)
            return origProcess.call(this, a, b, c, d, e);
        if (argc === 4)
            return origProcess.call(this, a, b, c, d);
        return origProcess.apply(this, arguments);
    };
    const wrapFinish = function (res) {
        return res === IM_CONSUMED ? true : origFinish.call(this, res);
    };

    proto.process_key_event_async = wrapProcess;
    proto.process_key_event_async_finish = wrapFinish;

    return {
        remove() {
            active = false;
            if (proto.process_key_event_async === wrapProcess)
                proto.process_key_event_async = origProcess;
            if (proto.process_key_event_async_finish === wrapFinish)
                proto.process_key_event_async_finish = origFinish;
        },
    };
}
