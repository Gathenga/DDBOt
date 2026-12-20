import React from 'react';

/**
 * FAST / SLOW execution preference for the Bot Builder.
 * FAST removes unnecessary recovery waits and keeps the existing socket,
 * proposal and purchase flow. It never skips validation or confirmation.
 */
export type TExecutionMode = 'fast' | 'slow';

export const EXECUTION_MODE_KEY = 'davies-execution-mode';
export const EXECUTION_MODE_EVENT = 'davies:execution-mode';
export const EXECUTION_TIMING_EVENT = 'davies:execution-timing';

export type TExecutionTiming = {
    id: string;
    mode: TExecutionMode;
    signal_detected_at: number | null;
    proposal_requested_at: number | null;
    proposal_received_at: number | null;
    purchase_requested_at: number | null;
    purchase_confirmed_at: number | null;
    total_latency_ms: number | null;
};

export type TExecutionTimingHistory = {
    mode: TExecutionMode;
    samples: number;
    average_latency_ms: number | null;
    last_latency_ms: number | null;
};

const readWindow = (): (Window & typeof globalThis) | null => (typeof window !== 'undefined' ? window : null);

export const isExecutionMode = (value: unknown): value is TExecutionMode => value === 'fast' || value === 'slow';

export const getExecutionMode = (): TExecutionMode => {
    try {
        const stored = readWindow()?.localStorage.getItem(EXECUTION_MODE_KEY);
        return isExecutionMode(stored) ? stored : 'slow';
    } catch {
        return 'slow';
    }
};

export const setExecutionMode = (mode: TExecutionMode): void => {
    if (!isExecutionMode(mode)) return;
    try {
        readWindow()?.localStorage.setItem(EXECUTION_MODE_KEY, mode);
    } catch {
        // The mode still lasts for this session.
    }
    readWindow()?.dispatchEvent(new CustomEvent(EXECUTION_MODE_EVENT, { detail: mode }));
};

/** Delay used only after an API error before a retry. FAST retries sooner. */
export const getRetryDelayMs = (attempt: number): number => {
    const safe_attempt = Math.max(1, Math.trunc(attempt));
    if (getExecutionMode() === 'fast') {
        return Math.min(800, 150 * safe_attempt);
    }
    return Math.min(15000, 2500 * safe_attempt);
};

const now = (): number => Date.now();

const makeId = (): string => `${now()}-${Math.random().toString(36).slice(2, 8)}`;

let current: TExecutionTiming | null = null;
let history: TExecutionTimingHistory[] = [
    { mode: 'fast', samples: 0, average_latency_ms: null, last_latency_ms: null },
    { mode: 'slow', samples: 0, average_latency_ms: null, last_latency_ms: null },
];
const listeners = new Set<() => void>();

const emit = (timing: TExecutionTiming | null) => {
    if (timing) {
        readWindow()?.dispatchEvent(new CustomEvent(EXECUTION_TIMING_EVENT, { detail: timing }));
    }
};

export const subscribeExecutionTiming = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const getExecutionTimingSnapshot = (): {
    current: TExecutionTiming | null;
    history: TExecutionTimingHistory[];
} => ({
    current,
    history,
});

export const resetExecutionTiming = (): void => {
    current = null;
    emit(null);
    listeners.forEach(listener => listener());
};

export const beginExecutionTiming = (): TExecutionTiming => {
    current = {
        id: makeId(),
        mode: getExecutionMode(),
        signal_detected_at: now(),
        proposal_requested_at: null,
        proposal_received_at: null,
        purchase_requested_at: null,
        purchase_confirmed_at: null,
        total_latency_ms: null,
    };
    emit(current);
    listeners.forEach(listener => listener());
    return current;
};

export type TExecutionStage = 'proposal_requested' | 'proposal_received' | 'purchase_requested' | 'purchase_confirmed';

export const markExecutionStage = (stage: TExecutionStage): TExecutionTiming | null => {
    if (!current) return null;
    const at = now();
    const key = `${stage}_at` as const;
    // Keep the first timestamp of a stage so a retry does not hide the real wait.
    if (current[key] === null) current[key] = at;
    if (stage === 'purchase_confirmed') {
        current.purchase_confirmed_at = at;
        const start = current.signal_detected_at;
        current.total_latency_ms = start ? Math.max(0, at - start) : null;
        const entry = history.find(item => item.mode === current?.mode);
        if (entry && current.total_latency_ms !== null) {
            const total = (entry.average_latency_ms ?? 0) * entry.samples + current.total_latency_ms;
            entry.samples += 1;
            entry.average_latency_ms = Math.round(total / entry.samples);
            entry.last_latency_ms = current.total_latency_ms;
            history = history.map(item => (item.mode === entry.mode ? { ...entry } : item));
        }
    }
    current = { ...current };
    emit(current);
    listeners.forEach(listener => listener());
    return current;
};

/** React hook for the execution panel. */
export const useExecutionTiming = () => {
    const [snapshot, setSnapshot] = React.useState(getExecutionTimingSnapshot);
    const [mode, setMode] = React.useState<TExecutionMode>(getExecutionMode);

    React.useEffect(() => {
        const on_mode = (event: Event) => {
            const detail = (event as CustomEvent<TExecutionMode>).detail;
            setMode(isExecutionMode(detail) ? detail : getExecutionMode());
        };
        const unsubscribe = subscribeExecutionTiming(() => setSnapshot(getExecutionTimingSnapshot()));
        window.addEventListener(EXECUTION_MODE_EVENT, on_mode);
        return () => {
            unsubscribe();
            window.removeEventListener(EXECUTION_MODE_EVENT, on_mode);
        };
    }, []);

    const changeMode = React.useCallback((next: TExecutionMode) => {
        setExecutionMode(next);
        setMode(next);
    }, []);

    return { mode, setMode: changeMode, timing: snapshot.current, history: snapshot.history };
};
