import {
    APPEARANCE_STORAGE_KEY,
    DEFAULT_APPEARANCE,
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

    it('ignores bad stored data', () => {
        window.localStorage.setItem(APPEARANCE_STORAGE_KEY, 'not json');
        expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE);
        window.localStorage.setItem(
            APPEARANCE_STORAGE_KEY,
            JSON.stringify({ theme: 'pink', accent: 'pink', glow: 'x', animations: 'yes' })
        );
        expect(loadAppearance()).toEqual(DEFAULT_APPEARANCE);
    });

    it('normalizes the glow range', () => {
        expect(normalizeAppearance({ glow: 240 }).glow).toBe(100);
        expect(normalizeAppearance({ glow: -20 }).glow).toBe(0);
        expect(normalizeAppearance({ glow: 55 }).glow).toBe(55);
    });

    it('applies and persists each theme', () => {
        updateAppearance({ theme: 'glass-neon', interface_mode: 'glass' });

        expect(document.documentElement.dataset.daviesTheme).toBe('glass-neon');
        expect(document.body.classList.contains('theme--dark')).toBe(true);
        expect(document.body.classList.contains('theme--glass')).toBe(true);
        expect(loadAppearance().theme).toBe('glass-neon');

        updateAppearance({ theme: 'light' });

        expect(document.documentElement.dataset.daviesTheme).toBe('light');
        expect(document.body.classList.contains('theme--light')).toBe(true);
        expect(document.body.classList.contains('theme--dark')).toBe(false);
        expect(window.localStorage.getItem('theme')).toBe('light');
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
        updateAppearance({ theme: 'glass-full', accent: 'gold', glow: 90 });
        resetAppearance();

        expect(getAppearanceSnapshot()).toEqual(DEFAULT_APPEARANCE);
        expect(document.body.classList.contains('theme--glass')).toBe(false);
    });

    it('applies a complete settings object', () => {
        applyAppearance({ ...DEFAULT_APPEARANCE, theme: 'light', interface_mode: 'glass' });
        expect(document.documentElement.dataset.daviesInterface).toBe('glass');
        expect(document.body.classList.contains('theme--glass')).toBe(true);
    });

    it('writes settings without throwing', () => {
        expect(() => saveAppearance(DEFAULT_APPEARANCE)).not.toThrow();
    });
});
