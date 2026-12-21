// Popup placement geometry (pure functions, no Shell imports).
// Derived from Accent Hold (d101c/accent-hold, GPL-2.0) and extended with
// configurable cursor and screen-anchor positions.

const EDGE_MARGIN = 12;

export function monitorAt(monitors, primary, x, y) {
    for (const m of monitors) {
        if (x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height)
            return m;
    }
    return primary;
}

export function clampToMonitor(x, y, width, height, monitor) {
    if (!monitor)
        return [x, y];
    const maxX = monitor.x + monitor.width - width - EDGE_MARGIN;
    const maxY = monitor.y + monitor.height - height - EDGE_MARGIN;
    return [
        Math.max(monitor.x + EDGE_MARGIN, Math.min(x, maxX)),
        Math.max(monitor.y + EDGE_MARGIN, Math.min(y, maxY)),
    ];
}

export function cursorRectUsable(rect, frame) {
    if (!rect || typeof rect.x !== 'number' || typeof rect.y !== 'number')
        return false;
    if (!rect.x && !rect.y)
        return false;
    if (!frame)
        return true;
    return rect.x >= frame.x && rect.x < frame.x + frame.width &&
        rect.y >= frame.y && rect.y < frame.y + frame.height;
}

export function anchorPoint(rect, frame, pointer) {
    if (cursorRectUsable(rect, frame))
        return [rect.x, rect.y + (rect.height || 0) + 8];
    const [px, py] = pointer;
    return [px, py + 24];
}

export function computePopupPosition(position, {rect = null, frame = null, pointer = [0, 0], width = 0, height = 0, monitor = null, workArea = null} = {}) {
    const area = workArea || monitor;
    const hasRect = cursorRectUsable(rect, frame);

    if (position === 'above-cursor') {
        const ax = hasRect ? rect.x : pointer[0];
        const topY = hasRect ? rect.y - height - 8 : pointer[1] - height - 16;
        const flipY = hasRect ? rect.y + (rect.height || 0) + 8 : pointer[1] + 24;
        const y = area && topY < area.y + EDGE_MARGIN ? flipY : topY;
        return clampToMonitor(ax, y, width, height, area);
    }

    if (area && position !== 'below-cursor') {
        const cx = area.x + (area.width - width) / 2;
        const cy = area.y + (area.height - height) / 2;
        const left = area.x + EDGE_MARGIN;
        const right = area.x + area.width - width - EDGE_MARGIN;
        const top = area.y + EDGE_MARGIN;
        const bottom = area.y + area.height - height - EDGE_MARGIN;

        switch (position) {
        case 'center':
            return clampToMonitor(cx, cy, width, height, area);
        case 'top':
            return clampToMonitor(cx, top, width, height, area);
        case 'bottom':
            return clampToMonitor(cx, bottom, width, height, area);
        case 'top-left':
            return clampToMonitor(left, top, width, height, area);
        case 'top-right':
            return clampToMonitor(right, top, width, height, area);
        case 'bottom-left':
            return clampToMonitor(left, bottom, width, height, area);
        case 'bottom-right':
            return clampToMonitor(right, bottom, width, height, area);
        default:
            break;
        }
    }

    const [x, y] = anchorPoint(rect, frame, pointer);
    return clampToMonitor(x, y, width, height, area);
}
