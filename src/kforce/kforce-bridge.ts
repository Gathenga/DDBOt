/**
 * K-FORCE signal bridge.
 *
 * This is the one shared seam between the Bot Builder and K-FORCE.
 *
 *  - The Bot Builder keeps its Blockly workspace, its interpreter and its
 *    before-purchase analysis. It still reaches `Bot.purchase(contract_type)`
 *    on every tick that passes its own conditions.
 *  - While K-FORCE holds exclusive control, `TradeEngine.purchase` sends the
 *    signal here and returns at once. The Bot Builder never sends its own buy.
 *  - K-FORCE listens for those signals, filters them, checks risk and executes
 *    them through its own fast path on the same Deriv connection.
 *
 * Every signal gets a unique id, and a `session | tick epoch | contract type`
 * key blocks the same signal from being handled twice.
 */
import { normaliseContractType, normalisePipDecimals } from './kforce-filter';
import type { TKforceSignal } from './kforce-types';

export type TKforceBridgeSnapshot = {
    exclusive: boolean;
    session_id: string;
    signals_emitted: number;
    duplicates_blocked: number;
};

export type TBotBuilderPurchaseInput = {
    contract_type: string;
    tick_epoch: number | null;
    symbol: string;
    stake: number;
    duration: number | null;
    duration_unit: string;
    prediction: number | null;
    currency: string;
    pip_decimals: number;
};

export type TInterceptResult = { emitted: boolean; duplicate: boolean; signal_id: string | null };

type TTradeEngineLike = {
    store?: { getState?: () => { newTick?: unknown } | undefined };
    tradeOptions?: Record<string, unknown>;
    options?: { symbol?: string };
    getPipSize?: () => number;
};

const perfNow = (): number =>
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

let exclusive = false;
let session_id = '';
let session_counter = 0;
let signal_sequence = 0;
let signals_emitted = 0;
let duplicates_blocked = 0;
let seen_keys = new Set<string>();
let bridge_listeners = new Set<() => void>();
let signal_listeners = new Set<(signal: TKforceSignal) => void>();
let builder_action_depth = 0;

let snapshot: TKforceBridgeSnapshot = {
    exclusive: false,
    session_id: '',
    signals_emitted: 0,
    duplicates_blocked: 0,
};

const notify = () => {
    snapshot = { exclusive, session_id, signals_emitted, duplicates_blocked };
    bridge_listeners.forEach(listener => {
        try {
            listener();
        } catch {
            // A view listener must never break execution control.
        }
    });
};

/** K-FORCE takes exclusive execution control. Bot Builder purchases stop. */
export const beginKforceExclusive = (): string => {
    session_counter += 1;
    session_id = `kfs-${Date.now().toString(36)}-${session_counter}`;
    exclusive = true;
    seen_keys = new Set();
    signal_sequence = 0;
    signals_emitted = 0;
    duplicates_blocked = 0;
    notify();
    return session_id;
};

/** K-FORCE gives execution control back to the Bot Builder. */
export const endKforceExclusive = (): void => {
    if (!exclusive) return;
    exclusive = false;
    notify();
};

export const isKforceExclusive = (): boolean => exclusive;

export const getKforceBridgeSnapshot = (): TKforceBridgeSnapshot => snapshot;

export const subscribeKforceBridge = (listener: () => void): (() => void) => {
    bridge_listeners.add(listener);
    return () => bridge_listeners.delete(listener);
};

/** K-FORCE engine listens here for live Bot Builder signals. */
export const subscribeKforceSignals = (listener: (signal: TKforceSignal) => void): (() => void) => {
    signal_listeners.add(listener);
    return () => signal_listeners.delete(listener);
};

/**
 * Calls that K-FORCE itself makes to the Bot Builder Run/Stop controls pass
 * through here. Direct user clicks are blocked while K-FORCE is exclusive.
 */
export const runKforceBuilderAction = <T>(action: () => T): T => {
    builder_action_depth += 1;
    try {
        return action();
    } finally {
        builder_action_depth -= 1;
    }
};

export const isKforceBuilderAction = (): boolean => builder_action_depth > 0;

/**
 * Called by the Bot Builder trade engine at the start of `purchase()`.
 * It never buys anything. It emits one signal and returns.
 */
export const interceptBotBuilderPurchase = (input: TBotBuilderPurchaseInput): TInterceptResult => {
    if (!exclusive) return { emitted: false, duplicate: false, signal_id: null };
    const now = Date.now();
    const contract_type = normaliseContractType(input.contract_type);
    const tick_epoch = input.tick_epoch !== null && Number.isFinite(Number(input.tick_epoch)) ? Number(input.tick_epoch) : null;
    const key = `${session_id}|${tick_epoch ?? `local-${now}`}|${contract_type}`;
    if (seen_keys.has(key)) {
        duplicates_blocked += 1;
        notify();
        return { emitted: false, duplicate: true, signal_id: null };
    }
    seen_keys.add(key);
    if (seen_keys.size > 500) {
        const oldest = seen_keys.values().next().value;
        if (oldest !== undefined) seen_keys.delete(oldest);
    }
    signal_sequence += 1;
    signals_emitted += 1;
    const signal: TKforceSignal = {
        signal_id: `kf-${session_id}-${signal_sequence}-${tick_epoch ?? 'x'}`,
        sequence: signal_sequence,
        at: now,
        at_perf: perfNow(),
        tick_epoch,
        contract_type,
        symbol: String(input.symbol || ''),
        stake: Number(input.stake) || 0,
        duration: input.duration !== null && Number.isFinite(Number(input.duration)) ? Number(input.duration) : null,
        duration_unit: String(input.duration_unit || ''),
        prediction:
            input.prediction !== null && input.prediction !== undefined && Number.isFinite(Number(input.prediction))
                ? Number(input.prediction)
                : null,
        currency: String(input.currency || '').toUpperCase(),
        pip_decimals: normalisePipDecimals(input.pip_decimals),
    };
    notify();
    let delivered = 0;
    signal_listeners.forEach(listener => {
        try {
            listener(signal);
            delivered += 1;
        } catch (error) {
            // One failing listener must not unlock the Bot Builder purchase path.
            // eslint-disable-next-line no-console
            console.error('K-FORCE signal listener failed', error);
        }
    });
    return { emitted: delivered > 0, duplicate: false, signal_id: signal.signal_id };
};

/**
 * Read the live signal data from the Bot Builder trade engine and pass it to
 * the bridge. The engine is the real interpreter trade engine: its
 * `tradeOptions` were validated when the Bot Builder called `Bot.start(...)`,
 * and `store.newTick` is the server epoch of the tick the strategy evaluated.
 */
export const interceptKforceFromEngine = (engine: TTradeEngineLike | null | undefined, contract_type: string): TInterceptResult => {
    let state: { newTick?: unknown } | undefined;
    try {
        state = engine?.store?.getState?.();
    } catch {
        state = undefined;
    }
    const trade = (engine?.tradeOptions ?? {}) as Record<string, unknown>;
    const epoch_raw = Number(state?.newTick);
    const duration_raw = Number(trade.duration);
    const stake = Number(trade.amount);
    let pip_raw = NaN;
    try {
        pip_raw = typeof engine?.getPipSize === 'function' ? Number(engine.getPipSize()) : NaN;
    } catch {
        pip_raw = NaN;
    }
    const prediction_raw = trade.prediction;
    const prediction =
        prediction_raw === null ||
        prediction_raw === undefined ||
        prediction_raw === '' ||
        !Number.isFinite(Number(prediction_raw))
            ? null
            : Number(prediction_raw);
    return interceptBotBuilderPurchase({
        contract_type,
        tick_epoch: Number.isFinite(epoch_raw) && epoch_raw > 0 ? epoch_raw : null,
        symbol: String(engine?.options?.symbol ?? trade.symbol ?? ''),
        stake: Number.isFinite(stake) ? stake : 0,
        duration: Number.isFinite(duration_raw) ? duration_raw : null,
        duration_unit: String(trade.duration_unit ?? ''),
        prediction,
        currency: String(trade.currency ?? ''),
        pip_decimals: pip_raw,
    });
};

/** Test helper only. */
export const resetKforceBridgeForTests = (): void => {
    exclusive = false;
    session_id = '';
    session_counter = 0;
    signal_sequence = 0;
    signals_emitted = 0;
    duplicates_blocked = 0;
    seen_keys = new Set();
    bridge_listeners = new Set();
    signal_listeners = new Set();
    builder_action_depth = 0;
    snapshot = { exclusive: false, session_id: '', signals_emitted: 0, duplicates_blocked: 0 };
};
