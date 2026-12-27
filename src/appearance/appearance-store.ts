/**
 * Central appearance store for DAVIES TRADING HUB.
 *
 * This is the single place that owns theme choice, light/dark mode, normal /
 * glass interface, navigation accent, glow intensity and background animation.
 * It sets theme tokens on top of the existing DBot CSS variables so every
 * existing page keeps its own styles.
 */

export const APPEARANCE_STORAGE_KEY = 'davies-appearance';

export const THEMES = [
    'rubellite',
    'amethyst',
    'arctic',
    'emerald',
    'solar-flare',
    'obsidian',
    'midnight-dark',
    'cyber-cyan',
    'purple-galaxy',
    'emerald-pro',
    'crimson-night',
    'ocean-blue',
    'arctic-light',
    'neon-fusion',
] as const;
export type ThemeName = (typeof THEMES)[number];

export const THEME_META: Record<ThemeName, { name: string; description: string }> = {
    rubellite: { name: 'Rubellite', description: 'Dark ruby red with warm rose glow.' },
    amethyst: { name: 'Amethyst', description: 'Royal violet with crystal purple light.' },
    arctic: { name: 'Arctic', description: 'Deep ocean blue with ice cyan and turquoise neon.' },
    emerald: { name: 'Emerald', description: 'Deep forest green with jade, mint and emerald neon.' },
    'solar-flare': { name: 'Solar Flare', description: 'Warm brown with amber, orange and golden light.' },
    obsidian: { name: 'Obsidian', description: 'Midnight black, graphite, silver and platinum shine.' },
    'midnight-dark': { name: 'Midnight Dark', description: 'Deep black and dark blue with clean blue light.' },
    'cyber-cyan': { name: 'Cyber Cyan', description: 'Black with sharp neon cyan highlights.' },
    'purple-galaxy': { name: 'Purple Galaxy', description: 'Deep purple with violet and blue gradients.' },
    'emerald-pro': { name: 'Emerald Pro', description: 'Dark backgrounds with emerald green accents.' },
    'crimson-night': { name: 'Crimson Night', description: 'Dark night scene with strong red highlights.' },
    'ocean-blue': { name: 'Ocean Blue', description: 'Modern blue and navy combination.' },
    'arctic-light': { name: 'Arctic Light', description: 'Clean white and cool blue appearance.' },
    'neon-fusion': { name: 'Neon Fusion', description: 'Cyan, purple and blue neon accents together.' },
};

/** Preferred mode for the newer themes. Older themes keep the user's mode. */
export const THEME_PREFERRED_MODE: Record<ThemeName, ThemeMode | null> = {
    rubellite: null,
    amethyst: null,
    arctic: null,
    emerald: null,
    'solar-flare': null,
    obsidian: null,
    'midnight-dark': 'dark',
    'cyber-cyan': 'dark',
    'purple-galaxy': 'dark',
    'emerald-pro': 'dark',
    'crimson-night': 'dark',
    'ocean-blue': 'dark',
    'arctic-light': 'light',
    'neon-fusion': 'dark',
};

export const MODES = ['dark', 'light'] as const;
export type ThemeMode = (typeof MODES)[number];

export const INTERFACE_MODES = ['normal', 'glass'] as const;
export type InterfaceMode = (typeof INTERFACE_MODES)[number];

export const ACCENTS = ['auto', 'cyan', 'purple', 'emerald', 'gold', 'red'] as const;
export type AccentName = (typeof ACCENTS)[number];

export interface AppearanceSettings {
    theme: ThemeName;
    mode: ThemeMode;
    interface_mode: InterfaceMode;
    animations: boolean;
    accent: AccentName;
    glow: number;
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
    theme: 'emerald',
    mode: 'dark',
    interface_mode: 'normal',
    animations: true,
    accent: 'auto',
    glow: 60,
};

const isTheme = (value: unknown): value is ThemeName => THEMES.includes(value as ThemeName);
const isMode = (value: unknown): value is ThemeMode => MODES.includes(value as ThemeMode);
const isInterfaceMode = (value: unknown): value is InterfaceMode =>
    INTERFACE_MODES.includes(value as InterfaceMode);
const isAccent = (value: unknown): value is AccentName => ACCENTS.includes(value as AccentName);

const clampGlow = (value: unknown) => {
    const number_value = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(number_value)) return DEFAULT_APPEARANCE.glow;
    return Math.min(100, Math.max(0, Math.round(number_value)));
};

/** Old theme names from earlier versions still load as one of the six themes. */
const LEGACY_THEMES: Record<string, { theme: ThemeName; mode: ThemeMode; interface_mode?: InterfaceMode }> = {
    dark: { theme: 'obsidian', mode: 'dark' },
    light: { theme: 'arctic', mode: 'light' },
    topaz: { theme: 'solar-flare', mode: 'dark' },
    peridot: { theme: 'emerald', mode: 'dark' },
    tourmaline: { theme: 'arctic', mode: 'dark' },
    onyx: { theme: 'obsidian', mode: 'dark' },
    diamond: { theme: 'arctic', mode: 'dark' },
    'glass-neon': { theme: 'arctic', mode: 'dark', interface_mode: 'glass' },
    'glass-full': { theme: 'amethyst', mode: 'dark', interface_mode: 'glass' },
};

/** Convert any stored/partial value into a safe, complete settings object. */
export const normalizeAppearance = (value: unknown): AppearanceSettings => {
    const source = (value && typeof value === 'object' ? value : {}) as Partial<AppearanceSettings> & {
        theme?: string;
    };

    const legacy = typeof source.theme === 'string' ? LEGACY_THEMES[source.theme] : undefined;
    const theme: ThemeName = isTheme(source.theme)
        ? source.theme
        : legacy?.theme ?? DEFAULT_APPEARANCE.theme;
    const mode: ThemeMode = isMode(source.mode)
        ? source.mode
        : legacy?.mode ?? DEFAULT_APPEARANCE.mode;

    return {
        theme,
        mode,
        interface_mode: isInterfaceMode(source.interface_mode)
            ? source.interface_mode
            : legacy?.interface_mode ?? DEFAULT_APPEARANCE.interface_mode,
        animations: typeof source.animations === 'boolean' ? source.animations : DEFAULT_APPEARANCE.animations,
        accent: isAccent(source.accent) ? source.accent : DEFAULT_APPEARANCE.accent,
        glow: clampGlow(source.glow),
    };
};

/** Read the saved settings. Bad or old data falls back to the defaults. */
export const loadAppearance = (): AppearanceSettings => {
    if (typeof window === 'undefined') return { ...DEFAULT_APPEARANCE };

    try {
        const raw_value = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
        if (!raw_value) return { ...DEFAULT_APPEARANCE };
        return normalizeAppearance(JSON.parse(raw_value));
    } catch {
        return { ...DEFAULT_APPEARANCE };
    }
};

/** Write the settings to this browser. */
export const saveAppearance = (settings: AppearanceSettings) => {
    if (typeof window === 'undefined') return;

    try {
        window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(settings));
    } catch {
        // Private browsing can block storage. The theme still works for this visit.
    }
};

/**
 * Apply the settings to the document.
 *
 * Every theme uses the existing `theme--dark` / `theme--light` body classes,
 * so all current pages keep working. The palette is selected by
 * `data-davies-theme` together with `data-davies-mode`.
 */
export const applyAppearance = (settings: AppearanceSettings) => {
    if (typeof document === 'undefined') return;

    const root = document.documentElement;
    const body = document.body;
    const is_dark = settings.mode !== 'light';
    const is_glass = settings.interface_mode === 'glass';

    root.dataset.daviesTheme = settings.theme;
    root.dataset.daviesMode = settings.mode;
    root.dataset.daviesInterface = settings.interface_mode;
    root.dataset.daviesAccent = settings.accent;
    root.dataset.daviesMotion = settings.animations ? 'on' : 'off';
    root.style.setProperty('--nav-glow', (settings.glow / 100).toFixed(2));

    if (body) {
        body.dataset.daviesTheme = settings.theme;
        body.dataset.daviesMode = settings.mode;
        body.dataset.daviesInterface = settings.interface_mode;
        body.dataset.daviesAccent = settings.accent;
        body.dataset.daviesMotion = settings.animations ? 'on' : 'off';
        body.classList.toggle('theme--dark', is_dark);
        body.classList.toggle('theme--light', !is_dark);
        body.classList.toggle('theme--glass', is_glass);
    }

    // Keep the old key in step so older parts of the app read the right mode.
    try {
        window.localStorage.setItem('theme', is_dark ? 'dark' : 'light');
    } catch {
        // Storage can be blocked. Ignore it.
    }

    root.style.colorScheme = is_dark ? 'dark' : 'light';
};

let current_settings: AppearanceSettings = loadAppearance();
const listeners = new Set<() => void>();

const notify = () => listeners.forEach(listener => listener());

/** Use with useSyncExternalStore. The object only changes on a real update. */
export const subscribeToAppearance = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

export const getAppearanceSnapshot = () => current_settings;

/** Replace one or more values, save them and apply them at once. */
export const updateAppearance = (patch: Partial<AppearanceSettings>) => {
    const next_settings = normalizeAppearance({ ...current_settings, ...patch });
    current_settings = next_settings;
    applyAppearance(next_settings);
    saveAppearance(next_settings);
    notify();
};

/** Put every appearance option back to its default. */
export const resetAppearance = () => {
    updateAppearance({ ...DEFAULT_APPEARANCE });
};

// Apply the saved theme before the first React render, so the page does not flash.
if (typeof document !== 'undefined') {
    applyAppearance(current_settings);
}
