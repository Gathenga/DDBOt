import React from 'react';

/**
 * Three real bot execution modes and the shared execution telemetry store.
 *
 * - Every new session first takes one unique tick only as the reference tick
 *   and skips it. The next eligible tick is evaluated and can buy. The exit
 *   tick is never required before a purchase.
 * - SLOW: normal execution. After the reference tick, every unique tick is
 *   passed to the strategy, with the normal retry waits.
 * - FAST: after the reference tick, skip one tick, capture the next, evaluate,
 *   purchase, then repeat.
 * - SUPER: after the reference tick, every unique tick is passed to the
 *   strategy. Ticks that arrive while a purchase is pending go into a
 *   controlled queue instead of being dropped or sent twice.
 *
 * No mode skips currency, stake, balance, risk, contract or confirmation checks.
 *
 * Timing uses Date.now() for wall-clock timestamps (kept for the old fields)
 * and performance.now() for local elapsed-time measurements.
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
export const EXECUTION_LOG_LIMIT = 100;

export type TExecutionOutcome = 'pending' | 'confirmed' | 'settled' | 'rejected' | 'failed';

export type TExecutionTiming = {
    id: string;
    request_id: string | null;
    tick_id: string | null;
    contract_id: number | null;
    proposal_id: string | null;
    mode: TExecutionMode | string;
    tick_received_at: number | null;
    tick_received_perf: number | null;
    tick_server_epoch: number | null;
    tick_processed_at: number | null;
    signal_detected_at: number | null;
    signal_generated_at: number | null;
    signal_generated_perf: number | null;
    proposal_requested_at: number | null;
    proposal_requested_perf: number | null;
    proposal_received_at: number | null;
    proposal_received_perf: number | null;
    purchase_requested_at: number | null;
    purchase_requested_perf: number | null;
    purchase_confirmed_at: number | null;
    purchase_confirmed_perf: number | null;
    contract_opened_at: number | null;
    contract_settled_at: number | null;
    settlement_at: number | null;
    purchase_interval_ms: number | null;
    total_latency_ms: number | null;
    tick_to_signal_ms: number | null;
    proposal_response_ms: number | null;
    buy_ack_ms: number | null;
    signal_to_purchase_ms: number | null;
    opened_to_settled_ms: number | null;
    queued: boolean;
    proposal_reused: boolean;
    outcome: TExecutionOutcome;
    reject_reason: string | null;
};

export type TExecutionTimingHistory = {
    mode: TExecutionMode | string;
    samples: number;
    average_latency_ms: number | null;
    median_latency_ms: number | null;
    p95_latency_ms: number | null;
    last_latency_ms: number | null;
};

export type TExecutionStats = {
    signals_received: number;
    signals_evaluated: number;
    signals_skipped: number;
    eligible_signals: number;
    eligible_skipped: number;
    missed_signals: number;
    rejected_purchases: number;
    duplicate_requests: number;
    reconnects: number;
    proposals_requested: number;
    proposals_received: number;
    proposals_reused: number;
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

export type TLatencySummary = {
    samples: number;
    average_ms: number | null;
    median_ms: number | null;
    p95_ms: number | null;
};

export type TExecutionMetrics = {
    confirmed_purchases: number;
    rejected_purchases: number;
    failed_purchases: number;
    purchase_rejection_rate: number;
    missed_signals: number;
    missed_signal_rate: number;
    skipped_eligible_ticks: number;
    duplicate_requests_blocked: number;
    reconnects: number;
    proposals_reused: number;
    proposals_requested: number;
    proposals_received: number;
    tick_to_signal: TLatencySummary;
    proposal_response: TLatencySummary;
    buy_acknowledgement: TLatencySummary;
    signal_to_purchase: TLatencySummary;
    contract_open_to_settle: TLatencySummary;
};

type TSignal = { epoch: number; received_at: number; received_perf?: number; tick_id?: string };

export type TTickDecision = {
    unique: boolean;
    accepted: boolean;
    queued: boolean;
    skipped: boolean;
};

const readWindow = (): (Window & typeof globalThis) | null => (typeof window !== 'undefined' ? window : null);
const now = (): number => Date.now();
export const perfNow = (): number =>
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : now();
let id_counter = 0;
const makeId = (prefix = 'trade'): string => {
    id_counter += 1;
    return `${prefix}-${now()}-${id_counter}-${Math.random().toString(36).slice(2, 7)}`;
};
export const makeExecutionId = (prefix = 'trade'): string => makeId(prefix);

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
    eligible_skipped: 0,
    missed_signals: 0,
    rejected_purchases: 0,
    duplicate_requests: 0,
    reconnects: 0,
    proposals_requested: 0,
    proposals_received: 0,
    proposals_reused: 0,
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
    EXECUTION_MODES.map(mode => ({
        mode,
        samples: 0,
        average_latency_ms: null,
        median_latency_ms: null,
        p95_latency_ms: null,
        last_latency_ms: null,
    }));

const emptyLatency = (): TLatencySummary => ({ samples: 0, average_ms: null, median_ms: null, p95_ms: null });

export const percentile = (values: number[], p: number): number | null => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const clamped = Math.max(0, Math.min(1, p));
    const index = clamped * (sorted.length - 1);
    const lower = Math.floor(index);
    const upper = Math.ceil(index);
    if (lower === upper) return sorted[lower];
    const weight = index - lower;
    return sorted[lower] * (1 - weight) + sorted[upper] * weight;
};

export const summariseLatency = (values: number[]): TLatencySummary => {
    const valid = values.filter(value => Number.isFinite(value));
    if (!valid.length) return emptyLatency();
    const sum = valid.reduce((total, value) => total + value, 0);
    const median = percentile(valid, 0.5);
    const p95 = percentile(valid, 0.95);
    return {
        samples: valid.length,
        average_ms: Math.round((sum / valid.length) * 100) / 100,
        median_ms: median === null ? null : Math.round(median * 100) / 100,
        p95_ms: p95 === null ? null : Math.round(p95 * 100) / 100,
    };
};

let current: TExecutionTiming | null = null;
let history: TExecutionTimingHistory[] = freshHistory();
let stats: TExecutionStats = freshStats();
let session_active = false;
let purchase_pending = false;
let seen_epoch: number | null = null;
let reference_tick_skipped = false;
let fast_tick_index = 0;
let last_received: TSignal | null = null;
let queue: TSignal[] = [];
let last_confirmation_at: number | null = null;
let interval_count = 0;
let interval_total = 0;
let open_contract_ids = new Set<string>();
let log: TExecutionTiming[] = [];
const latency_samples: Record<string, number[]> = { slow: [], fast: [], super: [] };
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

const cloneTiming = (timing: TExecutionTiming): TExecutionTiming => ({ ...timing });

/** Keep the log entry in sync with the current trade without duplicates. */
const syncLog = (entry: TExecutionTiming | null) => {
    if (!entry) return;
    const index = log.findIndex(item => item.id === entry.id);
    const snapshot = cloneTiming(entry);
    if (index === -1) {
        log = [snapshot, ...log].slice(0, EXECUTION_LOG_LIMIT);
    } else {
        const next = [...log];
        next[index] = snapshot;
        log = next;
    }
};

const computeDerived = (entry: TExecutionTiming): TExecutionTiming => {
    const next = { ...entry };
    const tick_wall = next.tick_received_at;
    const tick_perf = next.tick_received_perf;
    if (next.signal_generated_at !== null && tick_wall !== null) {
        next.tick_to_signal_ms = Math.max(0, next.signal_generated_at - tick_wall);
    } else if (next.signal_generated_perf !== null && tick_perf !== null) {
        next.tick_to_signal_ms = Math.max(0, next.signal_generated_perf - tick_perf);
    }
    if (next.proposal_received_at !== null && next.proposal_requested_at !== null) {
        next.proposal_response_ms = Math.max(0, next.proposal_received_at - next.proposal_requested_at);
    } else if (next.proposal_received_perf !== null && next.proposal_requested_perf !== null) {
        next.proposal_response_ms = Math.max(0, next.proposal_received_perf - next.proposal_requested_perf);
    }
    if (next.purchase_confirmed_at !== null && next.purchase_requested_at !== null) {
        next.buy_ack_ms = Math.max(0, next.purchase_confirmed_at - next.purchase_requested_at);
    } else if (next.purchase_confirmed_perf !== null && next.purchase_requested_perf !== null) {
        next.buy_ack_ms = Math.max(0, next.purchase_confirmed_perf - next.purchase_requested_perf);
    }
    if (next.purchase_confirmed_at !== null && tick_wall !== null) {
        next.signal_to_purchase_ms = Math.max(0, next.purchase_confirmed_at - tick_wall);
    } else if (next.purchase_confirmed_perf !== null && tick_perf !== null) {
        next.signal_to_purchase_ms = Math.max(0, next.purchase_confirmed_perf - tick_perf);
    }
    if (next.contract_settled_at !== null && next.contract_opened_at !== null) {
        next.opened_to_settled_ms = Math.max(0, next.contract_settled_at - next.contract_opened_at);
    }
    if (next.total_latency_ms === null && next.signal_to_purchase_ms !== null) {
        next.total_latency_ms = Math.round(next.signal_to_purchase_ms);
    }
    return next;
};

const pushLatencySample = (mode: string, value: number | null) => {
    if (value === null || !Number.isFinite(value)) return;
    const bucket = latency_samples[mode] ?? (latency_samples[mode] = []);
    bucket.push(value);
    if (bucket.length > 500) bucket.shift();
};

const refreshHistoryForMode = (mode: string) => {
    const bucket = latency_samples[mode] ?? [];
    if (!bucket.length) return;
    const summary = summariseLatency(bucket);
    const existing = history.find(item => item.mode === mode);
    const next: TExecutionTimingHistory = {
        mode,
        samples: summary.samples,
        average_latency_ms: summary.average_ms === null ? null : Math.round(summary.average_ms),
        median_latency_ms: summary.median_ms === null ? null : Math.round(summary.median_ms),
        p95_latency_ms: summary.p95_ms === null ? null : Math.round(summary.p95_ms),
        last_latency_ms: bucket[bucket.length - 1],
    };
    history = existing ? history.map(item => (item.mode === mode ? next : item)) : [...history, next];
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
    reference_tick_skipped = false;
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
        return stored === null || stored === undefined ? DEFAULT_MAX_OPEN_CONTRACTS : clampMaxOpenContracts(stored);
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

const resetSessionTelemetry = () => {
    log = [];
    latency_samples.slow = [];
    latency_samples.fast = [];
    latency_samples.super = [];
    Object.keys(latency_samples).forEach(key => {
        if (key !== 'slow' && key !== 'fast' && key !== 'super') delete latency_samples[key];
    });
    history = freshHistory();
    purchase_pending = false;
    seen_epoch = null;
    reference_tick_skipped = false;
    fast_tick_index = 0;
    last_received = null;
    queue = [];
    last_confirmation_at = null;
    interval_count = 0;
    interval_total = 0;
    open_contract_ids = new Set<string>();
};

/** Reset execution state when a bot run starts. */
export const beginExecutionSession = (): void => {
    session_active = true;
    resetSessionTelemetry();
    stats = { ...freshStats(), active: true };
    notify();
};

/** Stop all signal processing and discard queued ticks. */
export const endExecutionSession = (): void => {
    session_active = false;
    purchase_pending = false;
    seen_epoch = null;
    reference_tick_skipped = false;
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
 * accepted twice. The first unique tick of a session is the reference tick
 * and is skipped in every mode. After it, SLOW and SUPER accept every unique
 * tick and FAST accepts every second unique tick. SUPER queues ticks only
 * while a purchase is pending. Exit ticks are never required to buy.
 */
export const processIncomingTick = (epoch: number, received_at = now()): TTickDecision => {
    const rejected: TTickDecision = { unique: false, accepted: false, queued: false, skipped: false };
    if (!session_active || !Number.isFinite(epoch) || epoch <= 0) return rejected;
    if (seen_epoch === epoch) return rejected;
    seen_epoch = epoch;
    stats.signals_received += 1;

    // The first tick only sets the reference spot. Skip exactly one tick.
    if (!reference_tick_skipped) {
        reference_tick_skipped = true;
        stats.signals_skipped += 1;
        notify();
        return { unique: true, accepted: false, queued: false, skipped: true };
    }

    const mode = getExecutionMode();
    if (mode === 'fast') {
        fast_tick_index += 1;
        if (fast_tick_index % 2 === 0) {
            // FAST: skip one tick, capture the next, skip one, capture the next.
            stats.signals_skipped += 1;
            notify();
            return { unique: true, accepted: false, queued: false, skipped: true };
        }
    }

    if (mode === 'super' && purchase_pending) {
        if (queue.length < MAX_SUPER_QUEUE) {
            queue.push({ epoch, received_at, received_perf: perfNow(), tick_id: `tick-${epoch}` });
            stats.queued_signals += 1;
            notify();
            return { unique: true, accepted: false, queued: true, skipped: false };
        }
        stats.queued_dropped += 1;
        notify();
        return { unique: true, accepted: false, queued: false, skipped: true };
    }

    last_received = { epoch, received_at, received_perf: perfNow(), tick_id: `tick-${epoch}` };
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

/** Count one unique live tick received from the WebSocket. */
export const recordTickReceived = (): void => {
    stats.signals_received += 1;
    notify();
};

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
    stats.eligible_skipped += 1;
    stats.missed_signals += 1;
    notify();
};

/** Count an eligible tick that could not become a purchase. */
export const recordMissedSignal = (): void => {
    stats.missed_signals += 1;
    notify();
};

/** Count an eligible tick skipped by the mode itself (for example FAST). */
export const recordSkippedEligibleTick = (): void => {
    stats.eligible_skipped += 1;
    stats.signals_skipped += 1;
    notify();
};

/** Count a duplicate request that was blocked before reaching Deriv. */
export const recordDuplicateRequest = (): void => {
    stats.duplicate_requests += 1;
    notify();
};

/** Count a WebSocket reconnect that affected the live feed. */
export const recordReconnect = (): void => {
    stats.reconnects += 1;
    notify();
};

/** Count a purchase request that Deriv or the engine rejected. */
export const recordRejectedPurchase = (): void => {
    stats.rejected_purchases += 1;
    notify();
};

/** Count a prepared (streaming) proposal that was reused for a buy. */
export const recordProposalReused = (): void => {
    stats.proposals_reused += 1;
    notify();
};

export const markContractOpened = (contract_id: string | number): void => {
    open_contract_ids.add(String(contract_id));
    stats.open_contracts = open_contract_ids.size;
    const opened_at = now();
    if (current) {
        current = computeDerived({ ...current, contract_id: Number(contract_id), contract_opened_at: opened_at });
        emit(current);
        syncLog(current);
    }
    const id_text = String(contract_id);
    log = log.map(item =>
        String(item.contract_id) === id_text ? computeDerived({ ...item, contract_opened_at: item.contract_opened_at ?? opened_at }) : item
    );
    notify();
};

export const markContractSettled = (contract_id: string | number, at = now()): void => {
    const existed = open_contract_ids.delete(String(contract_id));
    stats.open_contracts = open_contract_ids.size;
    if (existed) {
        stats.settlements += 1;
        stats.last_settlement_at = at;
        if (current && String(current.contract_id) === String(contract_id)) {
            current = computeDerived({ ...current, settlement_at: at, contract_settled_at: at });
            emit(current);
            syncLog(current);
        }
        const id_text = String(contract_id);
        log = log.map(item =>
            String(item.contract_id) === id_text
                ? computeDerived({
                      ...item,
                      settlement_at: at,
                      contract_settled_at: item.contract_settled_at ?? at,
                      outcome: 'settled',
                  })
                : item
        );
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

export const getExecutionMetrics = (): TExecutionMetrics => {
    const confirmed = log.filter(item => item.purchase_confirmed_at !== null);
    const rejected = log.filter(item => item.outcome === 'rejected');
    const rejected_count = Math.max(rejected.length, stats.rejected_purchases);
    const attempted = confirmed.length + rejected_count;
    const collect = (pick: (item: TExecutionTiming) => number | null) =>
        summariseLatency(log.map(pick).filter((value): value is number => value !== null && Number.isFinite(value)));
    const tick_to_signal = collect(item => item.tick_to_signal_ms);
    const proposal_response = collect(item => item.proposal_response_ms);
    const buy_acknowledgement = collect(item => item.buy_ack_ms);
    const signal_to_purchase = collect(item => item.signal_to_purchase_ms ?? item.total_latency_ms);
    const contract_open_to_settle = collect(item => item.opened_to_settled_ms);
    const eligible = stats.eligible_signals;
    return {
        confirmed_purchases: confirmed.length,
        rejected_purchases: rejected_count,
        failed_purchases: stats.purchases_failed,
        purchase_rejection_rate: attempted > 0 ? rejected_count / attempted : 0,
        missed_signals: stats.missed_signals,
        missed_signal_rate: eligible > 0 ? Math.min(1, stats.missed_signals / eligible) : 0,
        skipped_eligible_ticks: stats.eligible_skipped,
        duplicate_requests_blocked: stats.duplicate_requests,
        reconnects: stats.reconnects,
        proposals_reused: stats.proposals_reused,
        proposals_requested: stats.proposals_requested,
        proposals_received: stats.proposals_received,
        tick_to_signal,
        proposal_response,
        buy_acknowledgement,
        signal_to_purchase,
        contract_open_to_settle,
    };
};

export const getExecutionLog = (): TExecutionTiming[] => log.map(cloneTiming);

export const getExecutionTimingSnapshot = (): {
    current: TExecutionTiming | null;
    history: TExecutionTimingHistory[];
    stats: TExecutionStats;
    metrics: TExecutionMetrics;
    log: TExecutionTiming[];
    max_open_contracts: number;
} => ({
    current,
    history,
    stats: { ...stats, purchase_pending, queue_length: queue.length, active: session_active },
    metrics: getExecutionMetrics(),
    log: getExecutionLog(),
    max_open_contracts: getMaxOpenContracts(),
});

export const resetExecutionTiming = (): void => {
    current = null;
    log = [];
    history = freshHistory();
    latency_samples.slow = [];
    latency_samples.fast = [];
    latency_samples.super = [];
    emit(null);
    notify();
};

export const beginExecutionTiming = (mode?: TExecutionMode | string): TExecutionTiming => {
    const next_mode = isExecutionMode(mode) ? mode : getExecutionMode();
    current = {
        id: makeId('exec'),
        request_id: null,
        tick_id: null,
        contract_id: null,
        proposal_id: null,
        mode: next_mode,
        tick_received_at: null,
        tick_received_perf: null,
        tick_server_epoch: null,
        tick_processed_at: null,
        signal_detected_at: null,
        signal_generated_at: null,
        signal_generated_perf: null,
        proposal_requested_at: null,
        proposal_requested_perf: null,
        proposal_received_at: null,
        proposal_received_perf: null,
        purchase_requested_at: null,
        purchase_requested_perf: null,
        purchase_confirmed_at: null,
        purchase_confirmed_perf: null,
        contract_opened_at: null,
        contract_settled_at: null,
        settlement_at: null,
        purchase_interval_ms: null,
        total_latency_ms: null,
        tick_to_signal_ms: null,
        proposal_response_ms: null,
        buy_ack_ms: null,
        signal_to_purchase_ms: null,
        opened_to_settled_ms: null,
        queued: false,
        proposal_reused: false,
        outcome: 'pending',
        reject_reason: null,
    };
    emit(current);
    notify();
    return current;
};

export const getCurrentExecutionTiming = (): TExecutionTiming | null => current;

export type TExecutionTickMeta = {
    tick_id?: string;
    server_epoch?: number | null;
    received_perf?: number | null;
};

/** Record the real tick event that triggered the decision. */
export const markExecutionTickProcessed = (
    epoch: number | null,
    processed_at = now(),
    queued_received_at?: number,
    meta?: TExecutionTickMeta
): TExecutionTiming | null => {
    if (!current) return null;
    const received = last_received && (epoch === null || last_received.epoch === epoch) ? last_received : null;
    const received_at = queued_received_at ?? received?.received_at ?? processed_at;
    const processed_perf = perfNow();
    current.tick_received_at = received_at;
    current.tick_received_perf = meta?.received_perf ?? received?.received_perf ?? received_at;
    current.tick_server_epoch = meta?.server_epoch ?? (Number.isFinite(epoch ?? NaN) ? epoch : null);
    current.tick_id = meta?.tick_id ?? (Number.isFinite(epoch ?? NaN) ? `tick-${epoch}` : null);
    current.tick_processed_at = processed_at;
    current.signal_detected_at = received_at;
    current.queued = queued_received_at !== undefined;
    stats.signals_evaluated += 1;
    current = computeDerived({ ...current });
    emit(current);
    notify();
    void processed_perf;
    return current;
};

/** Mark the moment the strategy produced the entry signal. */
export const markSignalGenerated = (at = now(), perf = perfNow()): TExecutionTiming | null => {
    if (!current) return null;
    if (current.signal_generated_at === null) {
        current.signal_generated_at = at;
        current.signal_generated_perf = perf;
    }
    current = computeDerived({ ...current });
    emit(current);
    notify();
    return current;
};

export const setExecutionTickMeta = (meta: {
    tick_id?: string | null;
    server_epoch?: number | null;
    received_perf?: number | null;
}): void => {
    if (!current) return;
    if (meta.tick_id !== undefined) current.tick_id = meta.tick_id;
    if (meta.server_epoch !== undefined) current.tick_server_epoch = meta.server_epoch;
    if (meta.received_perf !== undefined) current.tick_received_perf = meta.received_perf;
};

export const setExecutionRequestId = (request_id: string): void => {
    if (!current) return;
    current.request_id = request_id;
};

export type TExecutionStage =
    | 'proposal_requested'
    | 'proposal_received'
    | 'purchase_requested'
    | 'purchase_confirmed';

export type TExecutionStageMeta = {
    proposal_id?: string;
    proposal_reused?: boolean;
    contract_id?: number;
    request_id?: string;
};

export const markExecutionStage = (stage: TExecutionStage, meta?: TExecutionStageMeta): TExecutionTiming | null => {
    if (!current) return null;
    const at = now();
    const perf = perfNow();
    const key = `${stage}_at` as const;
    const perf_key = `${stage}_perf` as const;
    // Keep the first timestamp of a stage so a retry does not hide the real wait.
    if (current[key] === null) {
        current[key] = at;
        current[perf_key] = perf;
        if (stage === 'proposal_requested') stats.proposals_requested += 1;
        else if (stage === 'proposal_received') stats.proposals_received += 1;
        else if (stage === 'purchase_requested') stats.purchases_requested += 1;
        else if (stage === 'purchase_confirmed') stats.purchases_confirmed += 1;
    } else if (stage === 'proposal_requested' && meta?.proposal_reused) {
        // A reused prepared proposal was received before this tick. Record
        // the request as immediate for this trade.
        current[key] = at;
        current[perf_key] = perf;
    }
    if (meta?.proposal_id) current.proposal_id = meta.proposal_id;
    if (meta?.proposal_reused) current.proposal_reused = true;
    if (meta?.request_id) current.request_id = meta.request_id;
    if (stage === 'purchase_confirmed') {
        if (meta?.contract_id !== undefined) current.contract_id = meta.contract_id;
        current.purchase_confirmed_at = at;
        current.purchase_confirmed_perf = perf;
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
        if (start) current.total_latency_ms = Math.max(0, at - start);
        if (meta?.contract_id !== undefined) {
            open_contract_ids.add(String(meta.contract_id));
            stats.open_contracts = open_contract_ids.size;
        }
        current.outcome = 'settled' === current.outcome ? 'settled' : 'confirmed';
        current = computeDerived({ ...current });
        pushLatencySample(
            String(current.mode),
            current.signal_to_purchase_ms ?? current.total_latency_ms ?? null
        );
        refreshHistoryForMode(String(current.mode));
        syncLog(current);
    } else {
        current = computeDerived({ ...current });
    }
    emit(current);
    notify();
    return current;
};

/** Mark the current purchase as rejected and keep it in the diagnostic log. */
export const markExecutionRejected = (reason: string): TExecutionTiming | null => {
    if (!current) return null;
    current = computeDerived({
        ...current,
        outcome: 'rejected',
        reject_reason: reason,
        purchase_confirmed_at: null,
        purchase_confirmed_perf: null,
    });
    stats.rejected_purchases += 1;
    syncLog(current);
    emit(current);
    notify();
    return current;
};

/** React hook for the execution panel and the scanner diagnostic panel. */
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
        metrics: snapshot.metrics,
        log: snapshot.log,
        max_open_contracts: snapshot.max_open_contracts,
        setMaxOpenContracts,
    };
};
