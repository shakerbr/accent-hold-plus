// Theme, GNOME accent color, and Blur my Shell Plus integration helpers.
// All 4 modes are genuinely distinct:
//   auto  -> follows GNOME color-scheme; opts into BMS+ blur when active
//   dark  -> standalone solid dark surface (never opts into BMS+ blur)
//   light -> standalone solid light surface (never opts into BMS+ blur)
//   glass -> frosted extra-translucent surface with BMS+ blur opt-in and luminous rim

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

export function resolveAccentColor(interfaceSettings, useSystemAccent = true) {
    if (!useSystemAccent || !interfaceSettings)
        return GNOME_ACCENT_COLORS.blue;
    try {
        if (interfaceSettings.settings_schema?.has_key('accent-color')) {
            const name = interfaceSettings.get_string('accent-color');
            if (GNOME_ACCENT_COLORS[name])
                return GNOME_ACCENT_COLORS[name];
        }
    } catch {
        // Older GNOME (< 47) without accent-color key.
    }
    return GNOME_ACCENT_COLORS.blue;
}

export function resolveIsDark(themeMode, interfaceSettings) {
    if (themeMode === 'dark')
        return true;
    if (themeMode === 'light')
        return false;
    try {
        const scheme = interfaceSettings?.get_string('color-scheme') ?? 'prefer-dark';
        return scheme !== 'prefer-light';
    } catch {
        return true;
    }
}

export function resolvePopupClasses(themeMode, isDark) {
    const classes = ['ahp-popup'];
    if (themeMode === 'glass') {
        classes.push('popup-menu-content', 'bms-popup-blur-target', 'ahp-glass');
        classes.push(isDark ? 'ahp-dark' : 'ahp-light');
    } else if (themeMode === 'auto') {
        classes.push('popup-menu-content', 'bms-popup-blur-target', 'ahp-auto');
        classes.push(isDark ? 'ahp-dark' : 'ahp-light');
    } else if (themeMode === 'light') {
        classes.push('ahp-solid', 'ahp-light');
    } else {
        classes.push('ahp-solid', 'ahp-dark');
    }
    return classes.join(' ');
}

export function popupInlineStyle(cornerRadius) {
    const r = Math.max(0, Math.min(28, Number(cornerRadius) || 0));
    return `border-radius: ${r}px;`;
}

export function selectedChipStyle(accentHex, cornerRadius) {
    const inner = Math.max(4, Math.min(18, Math.round((Number(cornerRadius) || 14) * 0.6)));
    return `background-color: ${accentHex}; border-radius: ${inner}px;`;
}

export function normalChipStyle(cornerRadius) {
    const inner = Math.max(4, Math.min(18, Math.round((Number(cornerRadius) || 14) * 0.6)));
    return `border-radius: ${inner}px;`;
}
