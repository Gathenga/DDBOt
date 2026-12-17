/**
 * Small, optional interface and trade sounds. They use the Web Audio API, so
 * no audio files are downloaded. A sound plays only after the user interacts
 * with the page, and trade sounds play only after the real outcome is known.
 */

export type TSoundName = 'win' | 'loss' | 'purchase' | 'session' | 'click' | 'nav';

export type TSoundSettings = {
    enabled: boolean;
    ui_enabled: boolean;
    volume: number;
};

export const SOUND_KEY = 'davies-sound-settings';
export const SOUND_EVENT = 'davies:sound-settings';

const DEFAULTS: TSoundSettings = { enabled: true, ui_enabled: true, volume: 0.5 };

export const getSoundSettings = (): TSoundSettings => {
    try {
        const raw = window.localStorage.getItem(SOUND_KEY);
        if (!raw) return { ...DEFAULTS };
        const parsed = JSON.parse(raw) as Partial<TSoundSettings>;
        const volume =
            typeof parsed.volume === 'number' && Number.isFinite(parsed.volume) ? parsed.volume : DEFAULTS.volume;
        return {
            enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULTS.enabled,
            ui_enabled: typeof parsed.ui_enabled === 'boolean' ? parsed.ui_enabled : DEFAULTS.ui_enabled,
            volume: Math.max(0, Math.min(1, volume)),
        };
    } catch {
        return { ...DEFAULTS };
    }
};

export const setSoundSettings = (settings: Partial<TSoundSettings>): TSoundSettings => {
    const next = { ...getSoundSettings(), ...settings };
    next.volume = Math.max(0, Math.min(1, next.volume));
    try {
        window.localStorage.setItem(SOUND_KEY, JSON.stringify(next));
    } catch {
        // Storage can be full or blocked. The sound setting then lasts this session only.
    }
    window.dispatchEvent(new CustomEvent(SOUND_EVENT, { detail: next }));
    return next;
};

let context: AudioContext | null = null;

const getContext = (): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const Ctor =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!context) {
        try {
            context = new Ctor();
        } catch {
            return null;
        }
    }
    return context;
};

const TONES: Record<TSoundName, Array<{ frequency: number; start: number; duration: number; type: OscillatorType }>> = {
    win: [
        { frequency: 660, start: 0, duration: 0.12, type: 'sine' },
        { frequency: 880, start: 0.11, duration: 0.16, type: 'sine' },
    ],
    loss: [
        { frequency: 330, start: 0, duration: 0.14, type: 'triangle' },
        { frequency: 220, start: 0.12, duration: 0.2, type: 'triangle' },
    ],
    purchase: [{ frequency: 520, start: 0, duration: 0.1, type: 'sine' }],
    session: [
        { frequency: 440, start: 0, duration: 0.1, type: 'sine' },
        { frequency: 550, start: 0.1, duration: 0.14, type: 'sine' },
    ],
    click: [{ frequency: 900, start: 0, duration: 0.035, type: 'sine' }],
    nav: [{ frequency: 620, start: 0, duration: 0.05, type: 'sine' }],
};

const playTones = (name: TSoundName, volume: number) => {
    const audio = getContext();
    if (!audio) return;

    const play = () => {
        const now = audio.currentTime;
        const gain_level = name === 'click' || name === 'nav' ? 0.07 : 0.18;
        TONES[name].forEach(tone => {
            const oscillator = audio.createOscillator();
            const gain = audio.createGain();
            oscillator.type = tone.type;
            oscillator.frequency.value = tone.frequency;
            gain.gain.setValueAtTime(0.0001, now + tone.start);
            gain.gain.exponentialRampToValueAtTime(
                Math.max(0.0001, gain_level * volume),
                now + tone.start + 0.008
            );
            gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.start + tone.duration);
            oscillator.connect(gain);
            gain.connect(audio.destination);
            oscillator.start(now + tone.start);
            oscillator.stop(now + tone.start + tone.duration + 0.02);
        });
    };

    if (audio.state === 'suspended') {
        audio
            .resume()
            .then(play)
            .catch(() => undefined);
    } else {
        play();
    }
};

export const playTradeSound = (name: TSoundName): void => {
    const settings = getSoundSettings();
    if (!settings.enabled || settings.volume <= 0) return;
    playTones(name, settings.volume);
};

let last_ui_sound = 0;

/** A subtle, throttled click for navigation and buttons. Never repeats rapidly. */
export const playUiSound = (force = false): void => {
    const settings = getSoundSettings();
    if (settings.volume <= 0) return;
    if (!force && !settings.ui_enabled) return;
    const now = Date.now();
    if (!force && now - last_ui_sound < 55) return;
    last_ui_sound = now;
    playTones('click', settings.volume);
};
