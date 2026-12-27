import {
    APPEARANCE_STORAGE_KEY,
    DEFAULT_APPEARANCE,
    THEMES,
    THEME_META,
    applyAppearance,
    getAppearanceSnapshot,
    loadAppearance,
    normalizeAppearance,
    resetAppearance,
    saveAppearance,
    updateAppearance,
} from '../appearance-store';

describe('appearance store', () => {
    beforeEach(() => {
        window.localStorage.clear();
        resetAppearance();
    });

    it('uses safe defaults when nothing is stored', () => {
        expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE);
    });

    it('has the premium themes and the eight new themes', () => {
        expect(THEMES).toEqual([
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
        ]);
        expect(THEME_META.rubellite.name).toBe('Rubellite');
        expect(THEME_META.amethyst.name).toBe('Amethyst');
        expect(THEME_META.arctic.name).toBe('Arctic');
        expect(THEME_META.emerald.name).toBe('Emerald');
        expect(THEME_META['solar-flare'].name).toBe('Solar Flare');
        expect(THEME_META.obsidian.name).toBe('Obsidian');
        expect(THEME_META['midnight-dark'].name).toBe('Midnight Dark');
        expect(THEME_META['cyber-cyan'].name).toBe('Cyber Cyan');
        expect(THEME_META['purple-galaxy'].name).toBe('Purple Galaxy');
        expect(THEME_META['emerald-pro'].name).toBe('Emerald Pro');
        expect(THEME_META['crimson-night'].name).toBe('Crimson Night');
        expect(THEME_META['ocean-blue'].name).toBe('Ocean Blue');
        expect(THEME_META['arctic-light'].name).toBe('Arctic Light');
        expect(THEME_META['neon-fusion'].name).toBe('Neon Fusion');
    });

    it('ignores bad stored data', () => {
        window.localStorage.setItem(APPEARANCE_STORAGE_KEY, 'not json');
        expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE);
        window.localStorage.setItem(
            APPEARANCE_STORAGE_KEY,
            JSON.stringify({ theme: 'pink', accent: 'pink', mode: 'sepia', glow: 'x', animations: 'yes' })
        );
        expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE);
    });

    it('loads old theme names as one of the six themes', () => {
        expect(normalizeAppearance({ theme: 'dark' })).toMatchObject({ theme: 'obsidian', mode: 'dark' });
        expect(normalizeAppearance({ theme: 'light' })).toMatchObject({ theme: 'arctic', mode: 'light' });
        expect(normalizeAppearance({ theme: 'topaz' })).toMatchObject({ theme: 'solar-flare', mode: 'dark' });
        expect(normalizeAppearance({ theme: 'onyx' })).toMatchObject({ theme: 'obsidian', mode: 'dark' });
        expect(normalizeAppearance({ theme: 'glass-neon' })).toMatchObject({
            theme: 'arctic',
            mode: 'dark',
            interface_mode: 'glass',
        });
    });

    it('normalizes the glow range', () => {
        expect(normalizeAppearance({ glow: 240 }).glow).toBe(100);
        expect(normalizeAppearance({ glow: -20 }).glow).toBe(0);
        expect(normalizeAppearance({ glow: 55 }).glow).toBe(55);
    });

    it('applies and persists each theme and mode', () => {
        updateAppearance({ theme: 'arctic', mode: 'dark', interface_mode: 'glass' });

        expect(document.documentElement.dataset.daviesTheme).toBe('arctic');
        expect(document.documentElement.dataset.daviesMode).toBe('dark');
        expect(document.body.dataset.daviesTheme).toBe('arctic');
        expect(document.body.classList.contains('theme--dark')).toBe(true);
        expect(document.body.classList.contains('theme--glass')).toBe(true);
        expect(loadAppearance().theme).toBe('arctic');
        expect(loadAppearance().mode).toBe('dark');

        updateAppearance({ theme: 'obsidian', mode: 'light' });

        expect(document.documentElement.dataset.daviesTheme).toBe('obsidian');
        expect(document.documentElement.dataset.daviesMode).toBe('light');
        expect(document.body.classList.contains('theme--light')).toBe(true);
        expect(document.body.classList.contains('theme--dark')).toBe(false);
        expect(window.localStorage.getItem('theme')).toBe('light');
    });

    it('keeps every theme valid when switching through the full list', () => {
        for (const theme of THEMES) {
            updateAppearance({ theme });
            expect(document.body.dataset.daviesTheme).toBe(theme);
            expect(loadAppearance().theme).toBe(theme);
        }
    });

    it('saves the accent, glow and animation settings', () => {
        updateAppearance({ accent: 'emerald', glow: 25, animations: false });

        const saved = loadAppearance();
        expect(saved.accent).toBe('emerald');
        expect(saved.glow).toBe(25);
        expect(saved.animations).toBe(false);
        expect(document.documentElement.dataset.daviesAccent).toBe('emerald');
        expect(document.documentElement.dataset.daviesMotion).toBe('off');
        expect(document.documentElement.style.getPropertyValue('--nav-glow')).toBe('0.25');
    });

    it('restores the defaults', () => {
        updateAppearance({ theme: 'amethyst', mode: 'light', accent: 'gold', glow: 90, interface_mode: 'glass' });
        resetAppearance();

        expect(getAppearanceSnapshot()).toEqual(DEFAULT_APPEARANCE);
        expect(document.body.classList.contains('theme--glass')).toBe(false);
    });

    it('applies a complete settings object', () => {
        applyAppearance({ ...DEFAULT_APPEARANCE, theme: 'solar-flare', mode: 'light', interface_mode: 'glass' });
        expect(document.documentElement.dataset.daviesInterface).toBe('glass');
        expect(document.documentElement.dataset.daviesMode).toBe('light');
        expect(document.body.classList.contains('theme--glass')).toBe(true);
    });

    it('writes settings without throwing', () => {
        expect(() => saveAppearance(DEFAULT_APPEARANCE)).not.toThrow();
    });
});
