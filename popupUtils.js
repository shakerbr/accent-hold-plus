// Pure-JS popup geometry, theme, GNOME accent color, and Blur my Shell Plus helpers.

const EDGE_MARGIN = 12;

export const GNOME_ACCENT_COLORS = {
    blue:   {hex: '#3584e4', rgb: [53, 132, 228]},
    teal:   {hex: '#2190a4', rgb: [33, 144, 164]},
    green:  {hex: '#3a944a', rgb: [58, 148, 74]},
    yellow: {hex: '#c88800', rgb: [200, 136, 0]},
    orange: {hex: '#ed5b00', rgb: [237, 91, 0]},
    red:    {hex: '#e62d42', rgb: [230, 45, 66]},
    pink:   {hex: '#d56199', rgb: [213, 97, 153]},
    purple: {hex: '#9141ac', rgb: [145, 65, 172]},
    slate:  {hex: '#6f8396', rgb: [111, 131, 150]},
};

export function monitorAt(monitors, primary, x, y) {
    return monitors.find(m => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height) ?? primary;
}

export function clampToMonitor(x, y, width, height, monitor) {
    if (!monitor)
        return [x, y];
    return [
        Math.max(monitor.x + EDGE_MARGIN, Math.min(x, monitor.x + monitor.width - width - EDGE_MARGIN)),
        Math.max(monitor.y + EDGE_MARGIN, Math.min(y, monitor.y + monitor.height - height - EDGE_MARGIN)),
    ];
}

export function cursorRectUsable(rect, frame) {
    if (!rect || typeof rect.x !== 'number' || typeof rect.y !== 'number' || (!rect.x && !rect.y))
        return false;
    return !frame || (
        rect.x >= frame.x && rect.x < frame.x + frame.width &&
        rect.y >= frame.y && rect.y < frame.y + frame.height
    );
}

export function anchorPoint(rect, frame, pointer) {
    if (cursorRectUsable(rect, frame))
        return [rect.x, rect.y + (rect.height || 0) + 8];
    return [pointer[0], pointer[1] + 24];
}

export function computePopupPosition(position, {rect = null, frame = null, pointer = [0, 0], width = 0, height = 0, monitor = null, workArea = null} = {}) {
    const area = workArea || monitor;
    const hasRect = cursorRectUsable(rect, frame);

    if (position === 'above-cursor') {
        const ax = hasRect ? rect.x : pointer[0];
        const topY = hasRect ? rect.y - height - 8 : pointer[1] - height - 16;
        const flipY = hasRect ? rect.y + (rect.height || 0) + 8 : pointer[1] + 24;
        return clampToMonitor(ax, area && topY < area.y + EDGE_MARGIN ? flipY : topY, width, height, area);
    }

    if (area && position !== 'below-cursor') {
        const cx = area.x + (area.width - width) / 2;
        const cy = area.y + (area.height - height) / 2;
        const left = area.x + EDGE_MARGIN;
        const right = area.x + area.width - width - EDGE_MARGIN;
        const top = area.y + EDGE_MARGIN;
        const bottom = area.y + area.height - height - EDGE_MARGIN;
        const anchors = {
            center: [cx, cy], top: [cx, top], bottom: [cx, bottom],
            'top-left': [left, top], 'top-right': [right, top],
            'bottom-left': [left, bottom], 'bottom-right': [right, bottom],
        };
        if (anchors[position])
            return clampToMonitor(anchors[position][0], anchors[position][1], width, height, area);
    }

    const [x, y] = anchorPoint(rect, frame, pointer);
    return clampToMonitor(x, y, width, height, area);
}

export function resolveAccentColor(interfaceSettings, useSystemAccent = true) {
    if (!useSystemAccent || !interfaceSettings)
        return GNOME_ACCENT_COLORS.blue;
    try {
        if (interfaceSettings.settings_schema?.has_key('accent-color')) {
            const c = GNOME_ACCENT_COLORS[interfaceSettings.get_string('accent-color')];
            if (c)
                return c;
        }
    } catch { /* GNOME < 47 */ }
    return GNOME_ACCENT_COLORS.blue;
}

export function resolveIsDark(themeMode, interfaceSettings) {
    if (themeMode === 'dark')
        return true;
    if (themeMode === 'light')
        return false;
    try {
        return (interfaceSettings?.get_string('color-scheme') ?? 'prefer-dark') !== 'prefer-light';
    } catch {
        return true;
    }
}

export function resolvePopupClasses(themeMode, isDark) {
    const tone = isDark ? 'ahp-dark' : 'ahp-light';
    if (themeMode === 'glass')
        return `ahp-popup popup-menu-content bms-popup-blur-target ahp-glass ${tone}`;
    if (themeMode === 'auto')
        return `ahp-popup popup-menu-content bms-popup-blur-target ahp-auto ${tone}`;
    return `ahp-popup ahp-solid ${themeMode === 'light' ? 'ahp-light' : 'ahp-dark'}`;
}

export function popupInlineStyle(cornerRadius) {
    return `border-radius: ${Math.max(0, Math.min(28, Number(cornerRadius) || 0))}px;`;
}

const innerRadius = r => Math.max(4, Math.min(18, Math.round((Number(r) || 14) * 0.6)));
export const selectedChipStyle = (accentHex, r) => `background-color: ${accentHex}; border-radius: ${innerRadius(r)}px;`;
export const normalChipStyle = r => `border-radius: ${innerRadius(r)}px;`;
