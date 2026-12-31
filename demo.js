// Animated pick-mode demonstrations for Preferences (theme & accent-color aware).
// Derived from Accent Hold (d101c/accent-hold, GPL-2.0).
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import {KEY_ORDER, play, frameAt} from './demoScript.js';
import {resolveAccentColor, resolveIsDark, roundedRect} from './popupUtils.js';

const HEIGHT = 114;
const MIN_WIDTH = 380;
const KEY = 40, KEY_GAP = 8;
const KEY_LABELS = {e: 'e', right: '→', two: '2', enter: '↵'};
const FINGER = 0.28;

function smooth(x) {
    x = Math.min(1, Math.max(0, x));
    return x * x * (3 - 2 * x);
}

// Cache Pango layouts per DrawingArea (string/size/weight), so 60 fps demos and
// slider drags reuse shaped text instead of re-creating layouts every frame.
export function createTextRenderer(area) {
    const cache = new Map();
    area.connect('destroy', () => cache.clear());
    return (string, size, weight = Pango.Weight.NORMAL) => {
        const scale = area.get_scale_factor?.() ?? 1;
        const serial = area.get_pango_context().get_serial?.() ?? 0;
        const key = `${scale}|${serial}|${size}|${weight}|${string}`;
        const hit = cache.get(key);
        if (hit)
            return hit;
        const layout = area.create_pango_layout(string);
        const font = area.get_pango_context().get_font_description().copy();
        font.set_absolute_size(size * Pango.SCALE);
        font.set_weight(weight);
        layout.set_font_description(font);
        const [, logical] = layout.get_pixel_extents();
        const entry = {layout, width: logical.width, height: logical.height};
        if (cache.size < 256)
            cache.set(key, entry);
        return entry;
    };
}

function buildDemo(mode, captions, settings, interfaceSettings) {
    const demo = play(mode);
    const popupAt = demo.frames.find(f => f.popup)?.at ?? 0;
    const area = new Gtk.DrawingArea({
        content_width: MIN_WIDTH,
        content_height: HEIGHT,
        hexpand: true,
        accessible_role: Gtk.AccessibleRole.PRESENTATION,
    });
    const label = new Gtk.Label({
        xalign: 0,
        wrap: true,
        css_classes: ['caption', 'dim-label'],
    });
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 6,
    });
    box.append(area);
    box.append(label);

    let start = 0, now = 0, shown = null, lastFrame = null;
    const setCaption = name => {
        if (name === shown)
            return;
        shown = name;
        label.label = captions[name] ?? ' ';
    };
    setCaption('');

    area.add_tick_callback((_widget, clock) => {
        // Skip all work while the preferences window/page is not mapped.
        if (!area.get_mapped())
            return GLib.SOURCE_CONTINUE;
        const seconds = clock.get_frame_time() / 1e6;
        if (!start)
            start = seconds;
        now = (seconds - start) % demo.duration;
        const frame = frameAt(demo, now);
        setCaption(frame.caption);
        // With animations disabled the frame only changes at script steps.
        if (Gtk.Settings.get_default().gtk_enable_animations || frame !== lastFrame) {
            lastFrame = frame;
            area.queue_draw();
        }
        return GLib.SOURCE_CONTINUE;
    });

    const text = createTextRenderer(area);
    const show = (cr, t, x, y) => {
        cr.moveTo(x, y);
        PangoCairo.show_layout(cr, t.layout);
    };

    area.set_draw_func((_area, cr, width) => {
        const fg = area.get_color();
        const ink = alpha => cr.setSourceRGBA(fg.red, fg.green, fg.blue, alpha);
        const accentObj = resolveAccentColor(interfaceSettings, settings.get_boolean('use-system-accent'));
        const accent = accentObj.rgb.map(c => c / 255);
        const isDark = resolveIsDark(settings.get_string('theme-mode'), interfaceSettings);
        const popupBg = isDark ? [34 / 255, 34 / 255, 38 / 255, 0.94] : [250 / 255, 250 / 255, 252 / 255, 0.96];
        const popupFg = isDark ? [1, 1, 1] : [0.12, 0.12, 0.14];
        const popupBorder = isDark ? [1, 1, 1, 0.14] : [0, 0, 0, 0.14];

        const animated = Gtk.Settings.get_default().gtk_enable_animations;
        const frame = frameAt(demo, now);
        const keysWidth = KEY_ORDER.length * KEY + (KEY_ORDER.length - 1) * KEY_GAP;
        const keysX = width - keysWidth - 2;
        const screenWidth = Math.max(120, keysX - 24);

        // Text field
        roundedRect(cr, 1, 1, screenWidth, 36, 8);
        ink(0.06);
        cr.fillPreserve();
        ink(0.18);
        cr.setLineWidth(1);
        cr.stroke();
        const typed = text(frame.text, 17);
        ink(0.9);
        show(cr, typed, 14, 1 + (36 - typed.height) / 2);
        const cursorX = 14 + typed.width + 2;
        cr.rectangle(cursorX, 9, 1.5, 20);
        cr.setSourceRGB(...accent);
        cr.fill();

        // Popup under cursor
        if (frame.popup) {
            const chip = 31, pad = 6;
            const n = frame.popup.candidates.length;
            const w = n * chip + (n - 1) * 4 + 2 * pad;
            const x = Math.max(1, Math.min(cursorX - 20, screenWidth - w));
            const y = 44;
            roundedRect(cr, x, y, w, 54, Math.min(14, settings.get_int('corner-radius')));
            cr.setSourceRGBA(...popupBg);
            cr.fillPreserve();
            cr.setSourceRGBA(...popupBorder);
            cr.setLineWidth(1);
            cr.stroke();
            frame.popup.candidates.forEach((variant, i) => {
                const cx = x + pad + i * (chip + 4);
                const selected = i === frame.popup.index;
                if (selected) {
                    roundedRect(cr, cx, y + pad, chip, 54 - 2 * pad, 7);
                    cr.setSourceRGB(...accent);
                    cr.fill();
                }
                const ch = text(variant, 17);
                if (selected)
                    cr.setSourceRGB(1, 1, 1);
                else
                    cr.setSourceRGB(...popupFg);
                show(cr, ch, cx + (chip - ch.width) / 2, y + pad + 2);
                const num = text(String(i + 1), 10);
                if (selected)
                    cr.setSourceRGBA(1, 1, 1, 0.92);
                else
                    cr.setSourceRGBA(...popupFg, 0.58);
                show(cr, num, cx + (chip - num.width) / 2, y + 54 - pad - num.height - 2);
            });
        }

        // Keys & animated finger
        const keysY = 16;
        KEY_ORDER.forEach((name, i) => {
            const presses = demo.presses[name];
            const down = presses.some(([d, u]) => now >= d && now < u);
            const x = keysX + i * (KEY + KEY_GAP);
            const y = keysY + (down ? 2 : 0);
            if (!down) {
                roundedRect(cr, x, keysY + 3, KEY, KEY, 8);
                ink(0.16);
                cr.fill();
            }
            roundedRect(cr, x, y, KEY, KEY, 8);
            if (down) {
                cr.setSourceRGBA(...accent, 0.25);
                cr.fillPreserve();
                cr.setSourceRGB(...accent);
            } else {
                ink(presses.length ? 0.08 : 0.03);
                cr.fillPreserve();
                ink(presses.length ? 0.35 : 0.14);
            }
            cr.setLineWidth(1.2);
            cr.stroke();
            const cap = text(KEY_LABELS[name], 16, Pango.Weight.MEDIUM);
            ink(presses.length ? 0.9 : 0.35);
            show(cr, cap, x + (KEY - cap.width) / 2, y + 2);

            let reach = 0;
            for (const [d, u] of presses) {
                if (now >= d && now < u)
                    reach = 1;
                else if (now < d)
                    reach = Math.max(reach, smooth(1 - (d - now) / FINGER));
                else
                    reach = Math.max(reach, smooth(1 - (now - u) / FINGER));
            }
            if (!animated)
                reach = down ? 1 : 0;
            if (reach > 0) {
                const fx = x + KEY / 2;
                const tip = y + KEY / 2 + 4 + (1 - reach) * 18;
                roundedRect(cr, fx - 12, tip, 24, HEIGHT - tip + 14, 12);
                ink(0.32 * reach);
                cr.fillPreserve();
                ink(0.55 * reach);
                cr.setLineWidth(1.2);
                cr.stroke();
                roundedRect(cr, fx - 7, tip + 4, 14, 11, 5);
                ink(0.20 * reach);
                cr.fill();

                const [d, u] = presses[0];
                if (name === 'e' && now >= d && now < Math.min(u, popupAt)) {
                    roundedRect(cr, x, keysY - 9, KEY, 4, 2);
                    ink(0.12);
                    cr.fill();
                    roundedRect(cr, x, keysY - 9, Math.max(4, KEY * (now - d) / (popupAt - d)), 4, 2);
                    cr.setSourceRGB(...accent);
                    cr.fill();
                }
            }
        });
        cr.$dispose();
    });
    return box;
}

export function buildPickGroup(settings, interfaceSettings, _, headerSuffix = null) {
    const group = new Adw.PreferencesGroup({
        title: _('Pick Mode'),
    });
    if (headerSuffix)
        group.set_header_suffix(headerSuffix);
    const captions = {
        hold: _('Hold the letter: it is typed, then its variants appear.'),
        stays: _('Let go: the variants stay.'),
        number: _('Press a number (or arrows + Enter, or click).'),
        arrows: _('Keep holding and move with the arrows.'),
        released: _('Let go: the highlighted variant is picked.'),
        letgo: _('Let go: the variants stay.'),
        again: _('Tap the same letter again: next variant.'),
        enter: _('Enter picks it.'),
    };
    const checks = new Map();
    let first = null;
    for (const [mode, title] of [
        ['stay', _('Stay open')],
        ['release', _('Pick on release')],
        ['same-key', _('Same letter cycles')],
    ]) {
        const check = new Gtk.CheckButton({valign: Gtk.Align.CENTER});
        if (first)
            check.set_group(first);
        else
            first = check;
        checks.set(mode, check);

        const titles = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 2, hexpand: true});
        titles.append(new Gtk.Label({label: title, xalign: 0, css_classes: ['heading']}));
        const head = new Gtk.Box({spacing: 12});
        head.append(check);
        head.append(titles);

        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 12, margin_bottom: 10, margin_start: 14, margin_end: 14,
        });
        content.append(head);
        content.append(buildDemo(mode, captions, settings, interfaceSettings));

        const row = new Adw.PreferencesRow({activatable: true, child: content});
        const click = new Gtk.GestureClick();
        click.connect('released', () => check.set_active(true));
        row.add_controller(click);
        row.connect('activate', () => check.set_active(true));
        group.add(row);

        check.connect('toggled', () => {
            if (check.active && settings.get_string('pick-mode') !== mode)
                settings.set_string('pick-mode', mode);
        });
    }
    const sync = () => checks.get(settings.get_string('pick-mode'))?.set_active(true);
    sync();
    const changedId = settings.connect('changed::pick-mode', sync);
    group.connect('destroy', () => settings.disconnect(changedId));
    return group;
}
