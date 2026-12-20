import React from 'react';

/**
 * Three real bot execution modes.
 *
 * - SLOW: normal execution. Every unique tick is passed to the strategy, with
 *   the normal retry waits.
 * - FAST: skip one tick, capture the next, evaluate, purchase, then repeat.
 * - SUPER: every unique tick is passed to the strategy. Ticks that arrive while
 *   a purchase is pending go into a controlled queue instead of being dropped
 *   or sent twice.
 *
 * No mode skips currency, stake, balance, risk, contract or confirmation checks.
 * The timing helpers are display-only measurements and never change a trade.
 */
export type TExecutionMode = 'slow' | 'fast' | 'super';

export const EXECUTION_MODES: TExecutionMode[] = ['slow', 'fast', 'super'];
export const EXECUTION_MODE_KEY = 'davies-execution-mode';
export const EXECUTION_MODE_EVENT = 'davies:execution-mode';
export const EXECUTION_TIMING_EVENT = 'davies:execution-timing';
export const MAX_CONCURRENCY_KEY = 'davies-max-open-contracts';
export const MAX_CONCURRENCY_EVENT = 'davies:max-open-contracts';
export const DEFAULT_MAX_OPEN_CONTRACTS = 3;
export const MAX_OPEN_CONTRACTS_LIMIT = 10;
export const MAX_SUPER_QUEUE = 50;

export type TExecutionTiming = {
    id: string;
    mode: TExecutionMode;
    tick_received_at: number | null;
    tick_processed_at: number | null;
    signal_detected_at: number | null;
    proposal_requested_at: number | null;
    proposal_received_at: number | null;
    purchase_requested_at: number | null;
    purchase_confirmed_at: number | null;
    settlement_at: number | null;
    purchase_interval_ms: number | null;
    total_latency_ms: number | null;
    queued: boolean;
};

export type TExecutionTimingHistory = {
    mode: TExecutionMode;
    samples: number;
    average_latency_ms: number | null;
    last_latency_ms: number | null;
};

export type TExecutionStats = {
    signals_received: number;
    signals_evaluated: number;
    signals_skipped: number;
    eligible_signals: number;
    proposals_requested: number;
    proposals_received: number;
    purchases_requested: number;
    purchases_confirmed: number;
    purchases_failed: number;
    settlements: number;
    open_contracts: number;
    concurrency_skipped: number;
    queued_signals: number;
    queued_released: number;
    queued_dropped: number;
    last_confirmation_at: number | null;
    last_settlement_at: number | null;
    average_confirmation_interval_ms: number | null;
    purchase_pending: boolean;
    queue_length: number;
    active: boolean;
};

type TSignal = { epoch: number; received_at: number };

export type TTickDecision = {
    unique: boolean;
    accepted: boolean;
    queued: boolean;
    skipped: boolean;
};

const readWindow = (): (Window & typeof globalThis) | null => (typeof window !== 'undefined' ? window : null);
const now = (): number => Date.now();
const makeId = (): string => `${now()}-${Math.random().toString(36).slice(2, 8)}`;

export const isExecutionMode = (value: unknown): value is TExecutionMode =>
    value === 'fast' || value === 'slow' || value === 'super';

export const getExecutionMode = (): TExecutionMode => {
    try {
        const stored = readWindow()?.localStorage.getItem(EXECUTION_MODE_KEY);
        return isExecutionMode(stored) ? stored : 'slow';
    } catch {
        return 'slow';
    }
};

const freshStats = (): TExecutionStats => ({
    signals_received: 0,
    signals_evaluated: 0,
    signals_skipped: 0,
    eligible_signals: 0,
    proposals_requested: 0,
    proposals_received: 0,
    purchases_requested: 0,
    purchases_confirmed: 0,
    purchases_failed: 0,
    settlements: 0,
    open_contracts: 0,
    concurrency_skipped: 0,
    queued_signals: 0,
    queued_released: 0,
    queued_dropped: 0,
    last_confirmation_at: null,
    last_settlement_at: null,
    average_confirmation_interval_ms: null,
    purchase_pending: false,
    queue_length: 0,
    active: false,
});

const freshHistory = (): TExecutionTimingHistory[] =>
    EXECUTION_MODES.map(mode => ({ mode, samples: 0, average_latency_ms: null, last_latency_ms: null }));

let current: TExecutionTiming | null = null;
let history: TExecutionTimingHistory[] = freshHistory();
let stats: TExecutionStats = freshStats();
let session_active = false;
let purchase_pending = false;
let seen_epoch: number | null = null;
let fast_tick_index = 0;
let last_received: TSignal | null = null;
let queue: TSignal[] = [];
let last_confirmation_at: number | null = null;
let interval_count = 0;
let interval_total = 0;
let open_contract_ids = new Set<string>();
const listeners = new Set<() => void>();

const notify = () => {
    stats = { ...stats, purchase_pending, queue_length: queue.length, active: session_active };
    listeners.forEach(listener => listener());
};

const emit = (timing: TExecutionTiming | null) => {
    if (timing) {
        readWindow()?.dispatchEvent(new CustomEvent(EXECUTION_TIMING_EVENT, { detail: timing }));
    }
};

/**
 * Change the mode. A change is refused while a purchase is outstanding so the
 * running strategy always finishes that purchase under the mode it started in.
 */
export const setExecutionMode = (mode: TExecutionMode): boolean => {
    // The generated trading loop is chosen when Run is pressed. Changing it
    // mid-run would mix a sequential interpreter loop with SUPER scheduling.
    if (!isExecutionMode(mode) || purchase_pending || session_active) return false;
    try {
        readWindow()?.localStorage.setItem(EXECUTION_MODE_KEY, mode);
    } catch {
        // The mode still lasts for this session.
    }
    // Switching while the bot is running starts the new tick sequence cleanly.
    seen_epoch = null;
    fast_tick_index = 0;
    last_received = null;
    queue = [];
    readWindow()?.dispatchEvent(new CustomEvent(EXECUTION_MODE_EVENT, { detail: mode }));
    notify();
    return true;
};

export const canSwitchExecutionMode = (): boolean => !purchase_pending && !session_active;

export const clampMaxOpenContracts = (value: unknown): number => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return DEFAULT_MAX_OPEN_CONTRACTS;
    return Math.min(MAX_OPEN_CONTRACTS_LIMIT, Math.max(1, Math.trunc(numeric)));
};

export const getMaxOpenContracts = (): number => {
    try {
        const stored = readWindow()?.localStorage.getItem(MAX_CONCURRENCY_KEY);
        return stored === null || stored === undefined
            ? DEFAULT_MAX_OPEN_CONTRACTS
            : clampMaxOpenContracts(stored);
    } catch {
        return DEFAULT_MAX_OPEN_CONTRACTS;
    }
};

export const setMaxOpenContracts = (value: number): number => {
    const next = clampMaxOpenContracts(value);
    try {
        readWindow()?.localStorage.setItem(MAX_CONCURRENCY_KEY, String(next));
    } catch {
        // The limit still applies for this session.
    }
    readWindow()?.dispatchEvent(new CustomEvent(MAX_CONCURRENCY_EVENT, { detail: next }));
    notify();
    return next;
};

/** Reset execution state when a bot run starts. */
export const beginExecutionSession = (): void => {
    session_active = true;
    purchase_pending = false;
    seen_epoch = null;
    fast_tick_index = 0;
    last_received = null;
    queue = [];
    last_confirmation_at = null;
    interval_count = 0;
    interval_total = 0;
    open_contract_ids = new Set<string>();
    stats = { ...freshStats(), active: true };
    notify();
};

/** Stop all signal processing and discard queued ticks. */
export const endExecutionSession = (): void => {
    session_active = false;
    purchase_pending = false;
    seen_epoch = null;
    fast_tick_index = 0;
    last_received = null;
    queue = [];
    last_confirmation_at = null;
    open_contract_ids = new Set<string>();
    stats = { ...stats, open_contracts: 0 };
    notify();
};

export const isExecutionSessionActive = (): boolean => session_active;
export const isPurchasePending = (): boolean => purchase_pending;

export const setPurchasePending = (pending: boolean): void => {
    purchase_pending = pending;
    notify();
};

/**
 * Decide what to do with one incoming tick event. Duplicate epochs are never
 * accepted twice. FAST accepts the second, fourth, sixth ... unique tick.
 * SUPER queues ticks only while a purchase is pending.
 */
export const processIncomingTick = (epoch: number, received_at = now()): TTickDecision => {
    const rejected: TTickDecision = { unique: false, accepted: false, queued: false, skipped: false };
    if (!session_active || !Number.isFinite(epoch) || epoch <= 0) return rejected;
    if (seen_epoch === epoch) return rejected;
    seen_epoch = epoch;
    stats.signals_received += 1;

    const mode = getExecutionMode();
    if (mode === 'fast') {
        fast_tick_index += 1;
        if (fast_tick_index % 2 === 1) {
            // First tick is deliberately skipped: skip, capture, skip, capture.
            stats.signals_skipped += 1;
            notify();
            return { unique: true, accepted: false, queued: false, skipped: true };
        }
    }

    if (mode === 'super' && purchase_pending) {
        if (queue.length < MAX_SUPER_QUEUE) {
            queue.push({ epoch, received_at });
            stats.queued_signals += 1;
            notify();
            return { unique: true, accepted: false, queued: true, skipped: false };
        }
        stats.queued_dropped += 1;
        notify();
        return { unique: true, accepted: false, queued: false, skipped: true };
    }

    last_received = { epoch, received_at };
    notify();
    return { unique: true, accepted: true, queued: false, skipped: false };
};

/** Take the next queued SUPER signal when the strategy is ready for it. */
export const takeQueuedSignal = (): TSignal | null => {
    if (!session_active || getExecutionMode() !== 'super' || purchase_pending || !queue.length) return null;
    const signal = queue.shift() as TSignal;
    stats.queued_released += 1;
    notify();
    return signal;
};

export const getQueuedSignalCount = (): number => queue.length;
export const getLastAcceptedSignal = (): TSignal | null => last_received;

/** Count a signal that reached the configured purchase condition. */
export const markEligibleSignal = (): void => {
    stats.eligible_signals += 1;
    notify();
};

export const recordPurchaseFailed = (): void => {
    stats.purchases_failed += 1;
    notify();
};

export const recordConcurrencySkip = (): void => {
    stats.concurrency_skipped += 1;
    notify();
};

export const markContractOpened = (contract_id: string | number): void => {
    open_contract_ids.add(String(contract_id));
    stats.open_contracts = open_contract_ids.size;
    notify();
};

export const markContractSettled = (contract_id: string | number, at = now()): void => {
    const existed = open_contract_ids.delete(String(contract_id));
    stats.open_contracts = open_contract_ids.size;
    if (existed) {
        stats.settlements += 1;
        stats.last_settlement_at = at;
        if (current) {
            current = { ...current, settlement_at: at };
            emit(current);
        }
    }
    notify();
};

export const getOpenContractCount = (): number => open_contract_ids.size;
export const getExecutionStats = (): TExecutionStats => ({
    ...stats,
    purchase_pending,
    queue_length: queue.length,
    active: session_active,
});
export const getExecutionStatsSnapshotForTests = getExecutionStats;

/** Delay used only after an API error before a retry. Safety checks still run. */
export const getRetryDelayMs = (attempt: number): number => {
    const safe_attempt = Math.max(1, Math.trunc(attempt));
    const mode = getExecutionMode();
    if (mode === 'super') return Math.min(250, 50 * safe_attempt);
    if (mode === 'fast') return Math.min(800, 150 * safe_attempt);
    return Math.min(15000, 2500 * safe_attempt);
};

export const subscribeExecutionTiming = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export const getExecutionTimingSnapshot = (): {
    current: TExecutionTiming | null;
    history: TExecutionTimingHistory[];
    stats: TExecutionStats;
    max_open_contracts: number;
} => ({
    current,
    history,
    stats: { ...stats, purchase_pending, queue_length: queue.length, active: session_active },
    max_open_contracts: getMaxOpenContracts(),
});

export const resetExecutionTiming = (): void => {
    current = null;
    emit(null);
    notify();
};

export const beginExecutionTiming = (): TExecutionTiming => {
    current = {
        id: makeId(),
        mode: getExecutionMode(),
        tick_received_at: null,
        tick_processed_at: null,
        signal_detected_at: null,
        proposal_requested_at: null,
        proposal_received_at: null,
        purchase_requested_at: null,
        purchase_confirmed_at: null,
        settlement_at: null,
        purchase_interval_ms: null,
        total_latency_ms: null,
        queued: false,
    };
    emit(current);
    notify();
    return current;
};

/** Record the real tick event that triggered the decision. */
export const markExecutionTickProcessed = (
    epoch: number | null,
    processed_at = now(),
    queued_received_at?: number
): TExecutionTiming | null => {
    if (!current) return null;
    const received = last_received && (epoch === null || last_received.epoch === epoch) ? last_received : null;
    const received_at = queued_received_at ?? received?.received_at ?? processed_at;
    current.tick_received_at = received_at;
    current.tick_processed_at = processed_at;
    current.signal_detected_at = received_at;
    current.queued = queued_received_at !== undefined;
    stats.signals_evaluated += 1;
    current = { ...current };
    emit(current);
    notify();
    return current;
};

export type TExecutionStage = 'proposal_requested' | 'proposal_received' | 'purchase_requested' | 'purchase_confirmed';

export const markExecutionStage = (stage: TExecutionStage): TExecutionTiming | null => {
    if (!current) return null;
    const at = now();
    const key = `${stage}_at` as const;
    // Keep the first timestamp of a stage so a retry does not hide the real wait.
    if (current[key] === null) {
        current[key] = at;
        if (stage === 'proposal_requested') stats.proposals_requested += 1;
        else if (stage === 'proposal_received') stats.proposals_received += 1;
        else if (stage === 'purchase_requested') stats.purchases_requested += 1;
        else if (stage === 'purchase_confirmed') stats.purchases_confirmed += 1;
    }
    if (stage === 'purchase_confirmed') {
        current.purchase_confirmed_at = at;
        if (last_confirmation_at !== null) {
            const interval = Math.max(0, at - last_confirmation_at);
            current.purchase_interval_ms = interval;
            interval_count += 1;
            interval_total += interval;
            stats.average_confirmation_interval_ms = Math.round(interval_total / interval_count);
        }
        last_confirmation_at = at;
        stats.last_confirmation_at = at;
        const start = current.tick_received_at ?? current.signal_detected_at;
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
    notify();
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
        const on_limit = () => setSnapshot(getExecutionTimingSnapshot());
        const unsubscribe = subscribeExecutionTiming(() => setSnapshot(getExecutionTimingSnapshot()));
        window.addEventListener(EXECUTION_MODE_EVENT, on_mode);
        window.addEventListener(MAX_CONCURRENCY_EVENT, on_limit);
        return () => {
            unsubscribe();
            window.removeEventListener(EXECUTION_MODE_EVENT, on_mode);
            window.removeEventListener(MAX_CONCURRENCY_EVENT, on_limit);
        };
    }, []);

    const changeMode = React.useCallback((next: TExecutionMode): boolean => {
        const changed = setExecutionMode(next);
        if (changed) setMode(next);
        return changed;
    }, []);

    return {
        mode,
        setMode: changeMode,
        timing: snapshot.current,
        history: snapshot.history,
        stats: snapshot.stats,
        max_open_contracts: snapshot.max_open_contracts,
        setMaxOpenContracts,
    };
};
