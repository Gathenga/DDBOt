import { useSyncExternalStore } from 'react';

/**
 * Premium trade-result celebration store.
 *
 * A celebration is created only from a confirmed Deriv settlement (won or
 * lost) or from a confirmed session Take Profit stop. Open, unknown or
 * duplicate settlements are ignored. The same module controls the optional
 * celebration sounds. Sounds are OFF by default until the user turns them on.
 */

export type TCelebrationOutcome = 'won' | 'lost';

export type TCelebrationVisualOptions = {
    /** Auto-dismiss time in milliseconds. Overrides the saved duration. */
    duration_ms?: number;
    /** When false, confetti and motion are turned off for this item. */
    animations?: boolean;
};

export type TCelebrationResult = TCelebrationVisualOptions & {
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

export type TCelebrationBulkSummary = TCelebrationVisualOptions & {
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

export type TCelebrationTakeProfit = TCelebrationVisualOptions & {
    id: string;
    kind: 'take_profit';
    profit: number;
    target: number;
    currency: string;
    session_id?: string;
    created_at: number;
};

export type TCelebrationItem = TCelebrationResult | TCelebrationBulkSummary | TCelebrationTakeProfit;

export type TCelebrationSoundSettings = {
    win_sound: boolean;
    loss_sound: boolean;
    take_profit_sound: boolean;
    animations: boolean;
    duration: number;
    volume: number;
};

export const CELEBRATION_SOUND_KEY = 'khabib-celebration-sound';
export const CELEBRATION_SOUND_EVENT = 'khabib:celebration-sound';

/** Sound is disabled by default until the user enables it. */
export const DEFAULT_CELEBRATION_SOUND: TCelebrationSoundSettings = {
    win_sound: false,
    loss_sound: false,
    take_profit_sound: false,
    animations: true,
    duration: 5,
    volume: 0.6,
};

const clampVolume = (value: unknown, fallback: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.max(0, Math.min(1, value));
};

const clampDuration = (value: unknown, fallback: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.max(2, Math.min(20, Math.round(value)));
};

export const getCelebrationSoundSettings = (): TCelebrationSoundSettings => {
    try {
        const raw = window.localStorage.getItem(CELEBRATION_SOUND_KEY);
        if (!raw) return { ...DEFAULT_CELEBRATION_SOUND };
        const parsed = JSON.parse(raw) as Partial<TCelebrationSoundSettings>;
        return {
            win_sound: typeof parsed.win_sound === 'boolean' ? parsed.win_sound : DEFAULT_CELEBRATION_SOUND.win_sound,
            loss_sound: typeof parsed.loss_sound === 'boolean' ? parsed.loss_sound : DEFAULT_CELEBRATION_SOUND.loss_sound,
            take_profit_sound:
                typeof parsed.take_profit_sound === 'boolean'
                    ? parsed.take_profit_sound
                    : DEFAULT_CELEBRATION_SOUND.take_profit_sound,
            animations: typeof parsed.animations === 'boolean' ? parsed.animations : DEFAULT_CELEBRATION_SOUND.animations,
            duration: clampDuration(parsed.duration, DEFAULT_CELEBRATION_SOUND.duration),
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
        take_profit_sound:
            typeof patch.take_profit_sound === 'boolean' ? patch.take_profit_sound : current.take_profit_sound,
        animations: typeof patch.animations === 'boolean' ? patch.animations : current.animations,
        duration: clampDuration(patch.duration, current.duration),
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

export type TCelebrationSoundName = 'win' | 'loss' | 'take_profit';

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
    // A bright jackpot fanfare with a rich rising run and final chord.
    take_profit: [
        { frequency: 523.25, start: 0, duration: 0.14, type: 'triangle' },
        { frequency: 659.25, start: 0.11, duration: 0.14, type: 'triangle' },
        { frequency: 783.99, start: 0.22, duration: 0.16, type: 'triangle' },
        { frequency: 1046.5, start: 0.34, duration: 0.2, type: 'sine' },
        { frequency: 1318.51, start: 0.48, duration: 0.24, type: 'sine' },
        { frequency: 1567.98, start: 0.48, duration: 0.42, type: 'sine' },
        { frequency: 783.99, start: 0.48, duration: 0.42, type: 'triangle' },
    ],
};

const soundEnabled = (name: TCelebrationSoundName, settings: TCelebrationSoundSettings): boolean => {
    if (name === 'win') return settings.win_sound;
    if (name === 'loss') return settings.loss_sound;
    return settings.take_profit_sound;
};

const playCelebrationSound = (name: TCelebrationSoundName, volume: number): void => {
    if (typeof window === 'undefined') return;
    const settings = getCelebrationSoundSettings();
    if (!soundEnabled(name, settings)) return;
    if (volume <= 0) return;
    // Do not overlap sounds when several contracts settle together.
    if (sound_playing) return;
    const audio = getAudioContext();
    if (!audio) return;

    sound_playing = true;
    const tones = TONES[name];
    const total_ms = Math.max(...tones.map(tone => tone.start + tone.duration)) * 1000 + 100;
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
    if (!soundEnabled(name, settings)) return;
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
const seen_take_profits = new Set<string>();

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

export type TContractSettlementInput = TCelebrationVisualOptions & {
    contract_id: number;
    outcome: string;
    profit: number | null | undefined;
    currency: string;
    market_name?: string;
    symbol?: string;
    rule_label?: string;
    source?: string;
    /** Play no celebration sound for this item (the page plays its own). */
    silent?: boolean;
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
    const item: TCelebrationResult = {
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
        duration_ms: input.duration_ms,
        animations: input.animations,
        created_at: Date.now(),
    };
    // A new confirmed result replaces the result card that is on screen now,
    // so the newest WIN or LOSS shows at once and never waits behind an old
    // card. A Take Profit jackpot or bulk summary keeps its place.
    if (state.current && state.current.kind === 'result') {
        state = { current: item, queue: state.queue };
        emit();
    } else {
        enqueue(item);
    }

    const settings = getCelebrationSoundSettings();
    if (!input.silent) {
        if (outcome === 'won' && settings.win_sound) playCelebrationSound('win', settings.volume);
        else if (outcome === 'lost' && settings.loss_sound) playCelebrationSound('loss', settings.volume);
    }
    return true;
};

export type TBulkSummaryInput = TCelebrationVisualOptions & {
    batch_id: string;
    won: number;
    lost: number;
    settled: number;
    total_profit: number;
    currency: string;
    silent?: boolean;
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
        duration_ms: input.duration_ms,
        animations: input.animations,
        created_at: Date.now(),
    });

    const settings = getCelebrationSoundSettings();
    if (!input.silent && input.total_profit > 0 && settings.win_sound) {
        playCelebrationSound('win', settings.volume);
    }
    return true;
};

export type TTakeProfitInput = TCelebrationVisualOptions & {
    profit: number;
    target: number;
    currency: string;
    /** A new id for each bot session. It prevents a duplicate celebration. */
    session_id?: string;
    /** Play no celebration sound for this item (the page plays its own). */
    silent?: boolean;
};

/**
 * Show the special Take Profit celebration. It replaces any queued contract
 * wins so the jackpot message is shown at once, and it is queued only once
 * for each session and target.
 */
export const notifyTakeProfit = (input: TTakeProfitInput): boolean => {
    const profit = Number(input.profit);
    const target = Number(input.target);
    if (!Number.isFinite(profit) || !Number.isFinite(target) || target <= 0) return false;
    const key = `tp:${String(input.session_id || 'session')}:${target.toFixed(2)}`;
    if (seen_take_profits.has(key)) return false;
    seen_take_profits.add(key);

    const item: TCelebrationTakeProfit = {
        id: `take-profit-${key}`,
        kind: 'take_profit',
        profit,
        target,
        currency: String(input.currency || 'USD').toUpperCase(),
        session_id: input.session_id,
        duration_ms: input.duration_ms,
        animations: input.animations,
        created_at: Date.now(),
    };
    // The big jackpot celebration replaces queued single-win cards.
    state = { current: item, queue: [] };
    emit();

    const settings = getCelebrationSoundSettings();
    if (!input.silent && settings.take_profit_sound) {
        playCelebrationSound('take_profit', settings.volume);
    }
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
    seen_take_profits.clear();
    sound_playing = false;
    if (sound_preview_timer) {
        clearTimeout(sound_preview_timer);
        sound_preview_timer = null;
    }
    emit();
};
