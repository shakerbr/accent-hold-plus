import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    monitorAt,
    computePopupPosition,
    resolveAccentColor,
    resolveIsDark,
    resolvePopupClasses,
    popupInlineStyle,
    selectedChipStyle,
    normalChipStyle,
} from './popupUtils.js';
import {describeText, displayChipText} from './unicodeNames.js';
import {effectivePageSize, MAX_DIGIT_LABELS} from './holdMachine.js';

const MAX_CHIPS_PER_ROW = 10;

function makeBox(styleClass, vertical = false) {
    const props = {style_class: styleClass};
    if (vertical) {
        if (Clutter.Orientation?.VERTICAL !== undefined)
            props.orientation = Clutter.Orientation.VERTICAL;
        else
            props.vertical = true;
    }
    return new St.BoxLayout(props);
}

function fillChip(chip, {showNumbers = true, below = true, number = 0, text = '', fontSize = 19, charStyle = '', numberStyle = ''} = {}) {
    const shown = displayChipText(text);
    if (!showNumbers || number <= 0) {
        chip.add_style_class_name('ahp-chip-plain');
        chip.label = shown;
        return;
    }
    if (!below) {
        chip.add_style_class_name('ahp-chip-inline');
        chip.label = `${number} ${shown}`;
        return;
    }
    chip.add_style_class_name('ahp-chip-below');
    if (!charStyle) {
        const size = Math.max(14, Math.min(28, Number(fontSize) || 19));
        charStyle = `font-size: ${size}px;`;
        numberStyle = `font-size: ${Math.max(10, Math.round(size * 0.56))}px;`;
    }
    const box = makeBox('', true);
    box.x_align = Clutter.ActorAlign.CENTER;
    box.add_child(new St.Label({text: shown, style_class: 'ahp-chip-char', style: charStyle, x_align: Clutter.ActorAlign.CENTER}));
    box.add_child(new St.Label({text: String(number), style_class: 'ahp-chip-number', style: numberStyle, x_align: Clutter.ActorAlign.CENTER}));
    chip.set_child(box);
}

// Flat St.BoxLayout root added to uiGroup ONLY after all chips/labels/controls are built,
// so GNOME Shell and Blur my Shell Plus measure the true final size on first frame.
export class PopupView {
    constructor(settings, interfaceSettings, gettext) {
        this._settings = settings;
        this._interfaceSettings = interfaceSettings;
        this._ = gettext || (s => s);

        this.actor = null;
        this._chipsArea = null;
        this._unicodeLabel = null;
        this._pageLabel = null;
        this._pageDots = [];
        this._chips = [];
        this._selectedLocalIdx = -1;
        this._idleChipStyle = '';
        this._activeChipStyle = '';
        this._pageStart = 0;
        this._pageSize = 9;
        this._candidates = [];
        this._base = '';
        this._hasAltCase = false;
        this._index = 0;
        this._accentHex = '#3584e4';
        this._cornerRadius = 14;
        this._chipCharStyle = '';
        this._chipNumberStyle = '';
        this._callbacks = {};
        this._cfg = {};

        this._syncConfig();
        this._settings.connectObject(
            'changed::theme-mode', () => this._syncConfig(),
            'changed::use-system-accent', () => this._syncConfig(),
            'changed::corner-radius', () => this._syncConfig(),
            'changed::font-size', () => this._syncConfig(),
            'changed::animate-popup', () => this._syncConfig(),
            'changed::show-case-toggle', () => this._syncConfig(),
            'changed::page-indicator-style', () => this._syncConfig(),
            'changed::show-unicode-name', () => this._syncConfig(),
            'changed::show-numbers', () => this._syncConfig(),
            'changed::use-number-keys', () => this._syncConfig(),
            'changed::numbers-below', () => this._syncConfig(),
            'changed::popup-position', () => this._syncConfig(),
            this);
        this._interfaceSettings?.connectObject(
            'changed::color-scheme', () => this._syncConfig(),
            'changed::accent-color', () => this._syncConfig(),
            this);
    }

    _syncConfig() {
        const themeMode = this._settings.get_string('theme-mode');
        const isDark = resolveIsDark(themeMode, this._interfaceSettings);
        const accent = resolveAccentColor(
            this._interfaceSettings,
            this._settings.get_boolean('use-system-accent'));
        const cornerRadius = this._settings.get_int('corner-radius');
        const fontSize = this._settings.get_int('font-size');
        this._accentHex = accent.hex;
        this._cornerRadius = cornerRadius;
        this._idleChipStyle = `${normalChipStyle(cornerRadius)} font-size: ${fontSize}px;`;
        this._activeChipStyle = `${selectedChipStyle(accent.hex, cornerRadius)} font-size: ${fontSize}px;`;
        const size = Math.max(14, Math.min(28, Number(fontSize) || 19));
        this._chipCharStyle = `font-size: ${size}px;`;
        this._chipNumberStyle = `font-size: ${Math.max(10, Math.round(size * 0.56))}px;`;
        this._cfg = {
            themeMode,
            styleClass: resolvePopupClasses(themeMode, isDark),
            style: popupInlineStyle(cornerRadius),
            animate: this._settings.get_boolean('animate-popup'),
            showCase: this._settings.get_boolean('show-case-toggle'),
            pageIndicatorStyle: this._settings.get_string('page-indicator-style'),
            showUnicode: this._settings.get_boolean('show-unicode-name'),
            showNumbers: this._settings.get_boolean('show-numbers') && this._settings.get_boolean('use-number-keys'),
            numbersBelow: this._settings.get_boolean('numbers-below'),
            position: this._settings.get_string('popup-position'),
        };
    }

    dispose() {
        this.destroy();
        this._settings?.disconnectObject(this);
        this._interfaceSettings?.disconnectObject(this);
        this._settings = null;
        this._interfaceSettings = null;
    }

    _createActor(canFocus = false) {
        const {styleClass, style} = this._cfg;
        const props = {
            style_class: styleClass,
            style,
            reactive: true,
            can_focus: canFocus,
        };
        if (Clutter.Orientation?.VERTICAL !== undefined)
            props.orientation = Clutter.Orientation.VERTICAL;
        else
            props.vertical = true;
        return new St.BoxLayout(props);
    }

    _animateIn() {
        if (!this.actor || !this._cfg.animate)
            return;
        try {
            if (!St.Settings.get().enable_animations)
                return;
        } catch {
            return;
        }
        const actor = this.actor;
        // Pure opacity ease from 200 -> 255 (never starts invisible, no transform clipping).
        actor.opacity = 200;
        actor.ease({
            opacity: 255,
            duration: 80,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                if (this.actor === actor)
                    actor.opacity = 255;
            },
        });
    }

    showHint(text, anchorArgs) {
        this.destroy();
        const actor = this._createActor(true);
        actor.add_child(new St.Label({style_class: 'ahp-hint', text}));
        this.actor = actor;
        Main.layoutManager.uiGroup.add_child(actor);
        this.place(anchorArgs);
        this._animateIn();
        return actor;
    }

    showVariants(payload, callbacks, anchorArgs, {canFocus = false} = {}) {
        const {base, candidates, index, pageSize, hasAltCase} = payload;
        if (!Array.isArray(candidates) || candidates.length === 0) {
            console.warn(`accent-hold-plus: empty candidates for key "${base}"`);
            this.destroy();
            return null;
        }

        // Destroy any previous popup BEFORE assigning new state (destroy() resets _candidates/_callbacks!).
        this.destroy();

        this._base = base ?? '';
        this._candidates = candidates.slice();
        this._pageSize = effectivePageSize(pageSize, this._candidates.length);
        this._hasAltCase = Boolean(hasAltCase);
        this._index = index;
        this._callbacks = callbacks || {};

        const actor = this._createActor(canFocus);
        this.actor = actor;

        const topRow = makeBox('ahp-top-row', false);
        topRow.y_align = Clutter.ActorAlign.CENTER;

        this._chipsArea = makeBox('ahp-chips-area', true);
        topRow.add_child(this._chipsArea);

        const showCase = this._cfg.showCase;
        const pageCount = Math.ceil(this._candidates.length / this._pageSize);
        const wantCase = showCase && this._hasAltCase && Boolean(this._callbacks.onToggleCase);
        const wantPages = pageCount > 1;
        this._pageDots = [];
        this._pageLabel = null;

        if (wantCase || wantPages) {
            const controls = makeBox('ahp-controls', false);
            controls.y_align = Clutter.ActorAlign.CENTER;
            if (wantCase) {
                const nextCase = this._base === this._base.toLowerCase()
                    ? this._base.toUpperCase()
                    : this._base.toLowerCase();
                const caseBtn = new St.Button({
                    style_class: 'ahp-badge-btn',
                    label: `${this._base}↔${nextCase}`,
                    can_focus: false,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                caseBtn.connect('clicked', () => this._callbacks.onToggleCase?.());
                controls.add_child(caseBtn);
            }
            if (wantPages) {
                const style = this._cfg.pageIndicatorStyle;
                if (style === 'dots') {
                    const dotsBox = makeBox('ahp-page-dots', false);
                    dotsBox.y_align = Clutter.ActorAlign.CENTER;
                    for (let p = 0; p < pageCount; p++) {
                        const dot = new St.Button({
                            style_class: 'ahp-page-dot',
                            can_focus: false,
                            y_align: Clutter.ActorAlign.CENTER,
                        });
                        dot.connect('clicked', () => {
                            const cur = this._pageFor(this._index);
                            if (p !== cur)
                                this._callbacks.onStepPage?.(p - cur);
                        });
                        dotsBox.add_child(dot);
                        this._pageDots.push(dot);
                    }
                    controls.add_child(dotsBox);
                } else {
                    if (style === 'buttons' || style === 'arrows') {
                        const prevBtn = new St.Button({
                            style_class: 'ahp-page-btn',
                            label: '‹',
                            can_focus: false,
                            y_align: Clutter.ActorAlign.CENTER,
                        });
                        prevBtn.connect('clicked', () => this._callbacks.onStepPage?.(-1));
                        controls.add_child(prevBtn);
                    }
                    if (style === 'buttons' || style === 'counter') {
                        this._pageLabel = new St.Label({
                            style_class: 'ahp-page-label',
                            text: '',
                            y_align: Clutter.ActorAlign.CENTER,
                        });
                        controls.add_child(this._pageLabel);
                    }
                    if (style === 'buttons' || style === 'arrows') {
                        const nextBtn = new St.Button({
                            style_class: 'ahp-page-btn',
                            label: '›',
                            can_focus: false,
                            y_align: Clutter.ActorAlign.CENTER,
                        });
                        nextBtn.connect('clicked', () => this._callbacks.onStepPage?.(1));
                        controls.add_child(nextBtn);
                    }
                }
            }
            topRow.add_child(controls);
        }

        actor.add_child(topRow);

        if (this._cfg.showUnicode) {
            const footer = makeBox('ahp-footer', false);
            this._unicodeLabel = new St.Label({
                style_class: 'ahp-unicode-label',
                text: '',
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
            });
            footer.add_child(this._unicodeLabel);
            actor.add_child(footer);
        } else {
            this._unicodeLabel = null;
        }

        // Populate all chips & selection BEFORE adding actor to uiGroup.
        this._renderPage(this._pageFor(this._index));
        this._applySelection();
        Main.layoutManager.uiGroup.add_child(actor);
        const [pw, ph] = this.place(anchorArgs);
        if (pw <= 40 || ph <= 16) {
            console.warn(
                `accent-hold-plus: small popup detected base="${this._base}" ` +
                `candidates=${this._candidates.length} chips=${this._chips.length} ` +
                `size=${pw}x${ph} theme=${this._cfg.themeMode}`
            );
        }
        this._animateIn();
        return actor;
    }

    _pageFor(globalIndex) {
        if (globalIndex < 0)
            return 0;
        return Math.floor(globalIndex / this._pageSize);
    }

    _renderPage(page) {
        if (!this._chipsArea)
            return;
        this._chipsArea.destroy_all_children();
        const start = page * this._pageSize;
        this._pageStart = start;
        const end = Math.min(start + this._pageSize, this._candidates.length);
        const showNumbers = this._cfg.showNumbers;
        const below = this._cfg.numbersBelow;
        const normalStyle = this._idleChipStyle;
        const charStyle = this._chipCharStyle;
        const numberStyle = this._chipNumberStyle;

        this._chips = [];
        this._selectedLocalIdx = -1;
        let row = null;
        for (let localIdx = 0; localIdx < end - start; localIdx++) {
            if (localIdx % MAX_CHIPS_PER_ROW === 0) {
                row = makeBox('ahp-chips-row', false);
                row.y_align = Clutter.ActorAlign.CENTER;
                this._chipsArea.add_child(row);
            }
            const globalIdx = start + localIdx;
            const digitNum = localIdx < MAX_DIGIT_LABELS ? localIdx + 1 : 0;
            const chip = new St.Button({
                style_class: 'ahp-chip',
                style: normalStyle,
                can_focus: false,
                track_hover: true,
            });
            fillChip(chip, {
                showNumbers, below, number: digitNum, text: this._candidates[globalIdx],
                charStyle, numberStyle,
            });
            chip.connect('clicked', () => this._callbacks.onPick?.(globalIdx));
            row.add_child(chip);
            this._chips.push(chip);
        }

        if (this._pageLabel) {
            const pages = Math.max(1, Math.ceil(this._candidates.length / this._pageSize));
            this._pageLabel.text = `${page + 1} / ${pages}`;
        }
        if (this._pageDots.length > 0) {
            this._pageDots.forEach((dot, i) => {
                if (i === page) {
                    dot.add_style_pseudo_class('active');
                    dot.set_style(`background-color: ${this._accentHex};`);
                } else {
                    dot.remove_style_pseudo_class('active');
                    dot.set_style(null);
                }
            });
        }
    }

    updateSelection(globalIndex, anchorArgs = null) {
        this._index = globalIndex;
        const targetPage = this._pageFor(globalIndex);
        const currentPage = Math.floor(this._pageStart / this._pageSize);
        if (targetPage !== currentPage) {
            this._renderPage(targetPage);
            if (anchorArgs)
                this.place(typeof anchorArgs === 'function' ? anchorArgs() : anchorArgs);
        }
        this._applySelection();
    }

    _applySelection() {
        const nextLocal = this._index >= 0 ? this._index - this._pageStart : -1;
        const prevLocal = this._selectedLocalIdx;
        if (prevLocal !== nextLocal) {
            if (prevLocal >= 0 && prevLocal < this._chips.length) {
                const prevChip = this._chips[prevLocal];
                prevChip.remove_style_pseudo_class('selected');
                prevChip.set_style(this._idleChipStyle);
            }
            if (nextLocal >= 0 && nextLocal < this._chips.length) {
                const nextChip = this._chips[nextLocal];
                nextChip.add_style_pseudo_class('selected');
                nextChip.set_style(this._activeChipStyle);
            }
            this._selectedLocalIdx = nextLocal;
        }
        if (this._unicodeLabel) {
            const chosen = this._index >= 0 ? this._candidates[this._index] : null;
            const label = chosen ? describeText(chosen) : this._('Arrows, Space, or 1–9');
            if (this._unicodeLabel.text !== label)
                this._unicodeLabel.text = label;
        }
    }

    place({rect = null, frame = null, pointer = null} = {}) {
        if (!this.actor)
            return [0, 0];
        const pt = pointer ?? global.get_pointer();
        const layout = Main.layoutManager;
        const monitor = monitorAt(layout.monitors, layout.primaryMonitor, pt[0], pt[1]);
        let workArea = monitor;
        if (monitor && typeof monitor.index === 'number' && layout.getWorkAreaForMonitor) {
            try {
                workArea = layout.getWorkAreaForMonitor(monitor.index) || monitor;
            } catch {
                workArea = monitor;
            }
        }
        const [, width] = this.actor.get_preferred_width(-1);
        const [, height] = this.actor.get_preferred_height(-1);
        const position = this._cfg.position;
        const [x, y] = computePopupPosition(position, {
            rect, frame, pointer: pt, width, height, monitor, workArea,
        });
        this.actor.set_position(Math.round(x), Math.round(y));
        return [width, height];
    }

    destroy() {
        if (this.actor) {
            this.actor.remove_all_transitions();
            if (this.actor.get_parent())
                this.actor.get_parent().remove_child(this.actor);
            this.actor.destroy();
            this.actor = null;
        }
        this._chipsArea = null;
        this._unicodeLabel = null;
        this._pageLabel = null;
        this._pageDots = [];
        this._chips = [];
        this._selectedLocalIdx = -1;
        this._candidates = [];
        this._pageStart = 0;
    }
}
