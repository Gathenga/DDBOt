import { getSoundSettings, playTradeSound, setSoundSettings, SOUND_KEY } from '../trade-sounds';

describe('trade sound settings', () => {
    beforeEach(() => window.localStorage.clear());

    it('has safe defaults', () => {
        const settings = getSoundSettings();
        expect(settings.enabled).toBe(true);
        expect(settings.volume).toBeGreaterThan(0);
        expect(settings.volume).toBeLessThanOrEqual(1);
    });

    it('saves the enabled flag and the volume', () => {
        setSoundSettings({ enabled: false, volume: 0.3 });
        expect(getSoundSettings()).toMatchObject({ enabled: false, volume: 0.3, ui_enabled: true });
        expect(window.localStorage.getItem(SOUND_KEY)).toContain('"enabled":false');
    });

    it('saves the interface sound flag', () => {
        setSoundSettings({ ui_enabled: false });
        expect(getSoundSettings().ui_enabled).toBe(false);
        expect(getSoundSettings().enabled).toBe(true);
    });

    it('clamps the volume', () => {
        expect(setSoundSettings({ volume: 5 }).volume).toBe(1);
        expect(setSoundSettings({ volume: -2 }).volume).toBe(0);
    });

    it('ignores a broken stored value', () => {
        window.localStorage.setItem(SOUND_KEY, 'not json');
        expect(getSoundSettings().enabled).toBe(true);
    });

    it('does not throw when audio is unavailable or muted', () => {
        expect(() => playTradeSound('win')).not.toThrow();
        setSoundSettings({ enabled: false });
        expect(() => playTradeSound('loss')).not.toThrow();
    });
});
