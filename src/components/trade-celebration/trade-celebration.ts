import { useSyncExternalStore } from 'react';

/**
 * Premium trade-result celebration store.
 *
 * A celebration is created only from a confirmed Deriv settlement (won or
 * lost). Open, unknown or duplicate settlements are ignored. The same module
 * controls the optional celebration sounds. Sounds are OFF by default until
 * the user turns them on.
 */

export type TCelebrationOutcome = 'won' | 'lost';

export type TCelebrationResult = {
    id: string;
    kind: 'result';
    contract_id: number;
    outcome: TCelebrationOutcome;
    profit: number;
    currency: string;
    market_name?: string;
    symbol?: string;
    rule_label?: string;
    source?: string;
    created_at: number;
};

export type TCelebrationBulkSummary = {
    id: string;
    kind: 'bulk_summary';
    batch_id: string;
    won: number;
    lost: number;
    settled: number;
    total_profit: number;
    currency: string;
    created_at: number;
};

export type TCelebrationItem = TCelebrationResult | TCelebrationBulkSummary;

export type TCelebrationSoundSettings = {
    win_sound: boolean;
    loss_sound: boolean;
    volume: number;
};

export const CELEBRATION_SOUND_KEY = 'khabib-celebration-sound';
export const CELEBRATION_SOUND_EVENT = 'khabib:celebration-sound';

/** Sound is disabled by default until the user enables it. */
export const DEFAULT_CELEBRATION_SOUND: TCelebrationSoundSettings = {
    win_sound: false,
    loss_sound: false,
    volume: 0.6,
};

const clampVolume = (value: unknown, fallback: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.max(0, Math.min(1, value));
};

export const getCelebrationSoundSettings = (): TCelebrationSoundSettings => {
    try {
        const raw = window.localStorage.getItem(CELEBRATION_SOUND_KEY);
        if (!raw) return { ...DEFAULT_CELEBRATION_SOUND };
        const parsed = JSON.parse(raw) as Partial<TCelebrationSoundSettings>;
        return {
            win_sound: typeof parsed.win_sound === 'boolean' ? parsed.win_sound : DEFAULT_CELEBRATION_SOUND.win_sound,
            loss_sound:
                typeof parsed.loss_sound === 'boolean' ? parsed.loss_sound : DEFAULT_CELEBRATION_SOUND.loss_sound,
            volume: clampVolume(parsed.volume, DEFAULT_CELEBRATION_SOUND.volume),
        };
    } catch {
        return { ...DEFAULT_CELEBRATION_SOUND };
    }
};

export const setCelebrationSoundSettings = (
    patch: Partial<TCelebrationSoundSettings>
): TCelebrationSoundSettings => {
    const current = getCelebrationSoundSettings();
    const next: TCelebrationSoundSettings = {
        win_sound: typeof patch.win_sound === 'boolean' ? patch.win_sound : current.win_sound,
        loss_sound: typeof patch.loss_sound === 'boolean' ? patch.loss_sound : current.loss_sound,
        volume: clampVolume(patch.volume, current.volume),
    };
    try {
        window.localStorage.setItem(CELEBRATION_SOUND_KEY, JSON.stringify(next));
    } catch {
        // Storage can be blocked. The setting then lasts this session only.
    }
    window.dispatchEvent(new CustomEvent(CELEBRATION_SOUND_EVENT, { detail: next }));
    return next;
};

/* ------------------------------------------------------------------ */
/* Sound playback: one sound at a time, never overlapping.            */
/* ------------------------------------------------------------------ */

type TCelebrationSoundName = 'win' | 'loss';

let audio_context: AudioContext | null = null;
let sound_playing = false;
let sound_preview_timer: ReturnType<typeof setTimeout> | null = null;

const getAudioContext = (): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const Ctor =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!audio_context) {
        try {
            audio_context = new Ctor();
        } catch {
            return null;
        }
    }
    return audio_context;
};

type TTone = { frequency: number; start: number; duration: number; type: OscillatorType };

const TONES: Record<TCelebrationSoundName, TTone[]> = {
    // A subtle rising success chime.
    win: [
        { frequency: 659.25, start: 0, duration: 0.14, type: 'sine' },
        { frequency: 783.99, start: 0.1, duration: 0.16, type: 'sine' },
        { frequency: 1046.5, start: 0.2, duration: 0.28, type: 'sine' },
    ],
    // A soft, short falling tone. Never harsh.
    loss: [
        { frequency: 392, start: 0, duration: 0.16, type: 'triangle' },
        { frequency: 293.66, start: 0.13, duration: 0.26, type: 'triangle' },
    ],
};

const playCelebrationSound = (name: TCelebrationSoundName, volume: number): void => {
    if (typeof window === 'undefined') return;
    const settings = getCelebrationSoundSettings();
    if (name === 'win' && !settings.win_sound) return;
    if (name === 'loss' && !settings.loss_sound) return;
    if (volume <= 0) return;
    // Do not overlap sounds when several contracts settle together.
    if (sound_playing) return;
    const audio = getAudioContext();
    if (!audio) return;

    sound_playing = true;
    const tones = TONES[name];
    const total_ms = Math.max(...tones.map(tone => tone.start + tone.duration)) * 1000 + 80;
    if (sound_preview_timer) clearTimeout(sound_preview_timer);
    sound_preview_timer = setTimeout(() => {
        sound_playing = false;
        sound_preview_timer = null;
    }, total_ms);

    const play = () => {
        try {
            const now = audio.currentTime;
            tones.forEach(tone => {
                const oscillator = audio.createOscillator();
                const gain = audio.createGain();
                oscillator.type = tone.type;
                oscillator.frequency.value = tone.frequency;
                gain.gain.setValueAtTime(0.0001, now + tone.start);
                gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, 0.16 * volume), now + tone.start + 0.012);
                gain.gain.exponentialRampToValueAtTime(0.0001, now + tone.start + tone.duration);
                oscillator.connect(gain);
                gain.connect(audio.destination);
                oscillator.start(now + tone.start);
                oscillator.stop(now + tone.start + tone.duration + 0.02);
            });
        } catch {
            sound_playing = false;
        }
    };

    if (audio.state === 'suspended') {
        audio.resume()
            .then(play)
            .catch(() => {
                sound_playing = false;
            });
    } else {
        play();
    }
};

/** Play a short preview tone from the settings panel. */
export const previewCelebrationSound = (name: TCelebrationSoundName = 'win'): void => {
    const settings = getCelebrationSoundSettings();
    if (name === 'win' && !settings.win_sound) return;
    if (name === 'loss' && !settings.loss_sound) return;
    playCelebrationSound(name, settings.volume);
};

/* ------------------------------------------------------------------ */
/* Celebration queue and deduplication                                */
/* ------------------------------------------------------------------ */

type TCelebrationState = {
    current: TCelebrationItem | null;
    queue: TCelebrationItem[];
};

let state: TCelebrationState = { current: null, queue: [] };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};
const getSnapshot = () => state;

const seen_contracts = new Set<number>();
const seen_summaries = new Set<string>();

const enqueue = (item: TCelebrationItem) => {
    if (state.current) {
        state = { current: state.current, queue: [...state.queue, item] };
    } else {
        state = { current: item, queue: state.queue };
    }
    emit();
};

export const useCelebrationStore = (): TCelebrationState =>
    useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

/** Read-only snapshot of the current celebration and queue (used by tests). */
export const getCelebrationSnapshot = (): TCelebrationState => state;

export type TContractSettlementInput = {
    contract_id: number;
    outcome: string;
    profit: number | null | undefined;
    currency: string;
    market_name?: string;
    symbol?: string;
    rule_label?: string;
    source?: string;
};

/**
 * Record one confirmed Deriv settlement. Returns true only when a new
 * celebration was queued. Open, unknown and duplicate contracts are ignored.
 */
export const notifyContractSettled = (input: TContractSettlementInput): boolean => {
    if (input.outcome !== 'won' && input.outcome !== 'lost') return false;
    const contract_id = Number(input.contract_id);
    if (!Number.isFinite(contract_id) || contract_id <= 0) return false;
    if (seen_contracts.has(contract_id)) return false;
    const profit = Number(input.profit);
    if (!Number.isFinite(profit)) return false;

    seen_contracts.add(contract_id);
    const outcome: TCelebrationOutcome = input.outcome;
    enqueue({
        id: `result-${contract_id}`,
        kind: 'result',
        contract_id,
        outcome,
        profit,
        currency: String(input.currency || 'USD').toUpperCase(),
        market_name: input.market_name,
        symbol: input.symbol,
        rule_label: input.rule_label,
        source: input.source,
        created_at: Date.now(),
    });

    const settings = getCelebrationSoundSettings();
    if (outcome === 'won' && settings.win_sound) playCelebrationSound('win', settings.volume);
    else if (outcome === 'lost' && settings.loss_sound) playCelebrationSound('loss', settings.volume);
    return true;
};

export type TBulkSummaryInput = {
    batch_id: string;
    won: number;
    lost: number;
    settled: number;
    total_profit: number;
    currency: string;
};

/**
 * Queue the final bulk-trade summary once per batch, after every purchased
 * contract has settled.
 */
export const notifyBulkSummary = (input: TBulkSummaryInput): boolean => {
    const batch_id = String(input.batch_id || '').trim();
    if (!batch_id) return false;
    const key = `bulk:${batch_id}`;
    if (seen_summaries.has(key)) return false;
    if (!Number.isFinite(input.settled) || input.settled <= 0) return false;
    seen_summaries.add(key);

    enqueue({
        id: key,
        kind: 'bulk_summary',
        batch_id,
        won: Math.max(0, Math.trunc(Number(input.won) || 0)),
        lost: Math.max(0, Math.trunc(Number(input.lost) || 0)),
        settled: Math.max(0, Math.trunc(Number(input.settled) || 0)),
        total_profit: Number.isFinite(input.total_profit) ? input.total_profit : 0,
        currency: String(input.currency || 'USD').toUpperCase(),
        created_at: Date.now(),
    });

    const settings = getCelebrationSoundSettings();
    if (input.total_profit > 0 && settings.win_sound) playCelebrationSound('win', settings.volume);
    return true;
};

/** Move to the next queued celebration. */
export const dismissCelebration = (): void => {
    const [next, ...rest] = state.queue;
    state = { current: next ?? null, queue: rest };
    emit();
};

/** Clear the visible celebration and its queue. Used by tests. */
export const resetCelebrationState = (): void => {
    state = { current: null, queue: [] };
    seen_contracts.clear();
    seen_summaries.clear();
    sound_playing = false;
    if (sound_preview_timer) {
        clearTimeout(sound_preview_timer);
        sound_preview_timer = null;
    }
    emit();
};
