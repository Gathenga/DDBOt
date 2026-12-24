/**
 * K-FORCE — Autonomous Trade Executor
 * Shared types for the Bot Builder signal bridge and the K-FORCE engine.
 */

/** Digit contract types that K-FORCE can confirm with a digit rule. */
export type TKforceDigitContractType =
    | 'DIGITEVEN'
    | 'DIGITODD'
    | 'DIGITOVER'
    | 'DIGITUNDER'
    | 'DIGITMATCH'
    | 'DIGITDIFF';

export const KFORCE_DIGIT_CONTRACT_TYPES: TKforceDigitContractType[] = [
    'DIGITEVEN',
    'DIGITODD',
    'DIGITOVER',
    'DIGITUNDER',
    'DIGITMATCH',
    'DIGITDIFF',
];

export const KFORCE_CONTRACT_LABELS: Record<TKforceDigitContractType, string> = {
    DIGITEVEN: 'Even',
    DIGITODD: 'Odd',
    DIGITOVER: 'Over',
    DIGITUNDER: 'Under',
    DIGITMATCH: 'Matches',
    DIGITDIFF: 'Differs',
};

/** Contract types whose digit rule needs a barrier (the Bot Builder prediction). */
export const KFORCE_BARRIER_CONTRACTS = new Set<string>(['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF']);

/** A live entry signal produced by the Bot Builder purchase block. */
export type TKforceSignal = {
    /** Unique id for this signal. The same id can never be executed twice. */
    signal_id: string;
    /** Monotonic number in this K-FORCE session. */
    sequence: number;
    /** Local wall clock when the signal reached K-FORCE. */
    at: number;
    /** Local monotonic time (performance.now) when the signal reached K-FORCE. */
    at_perf: number;
    /** Deriv server epoch of the tick the Bot Builder evaluated. */
    tick_epoch: number | null;
    /** Contract type asked by the Bot Builder purchase block, for example DIGITEVEN. */
    contract_type: string;
    symbol: string;
    stake: number;
    duration: number | null;
    duration_unit: string;
    /** Barrier value for Over/Under/Matches/Differs, from the trade options. */
    prediction: number | null;
    currency: string;
    /** Decimal places used by the Bot Builder for this market. */
    pip_decimals: number;
};

export type TKforceSignalDecision =
    | 'pending'
    | 'dispatched'
    | 'shadow'
    | 'skipped'
    | 'rejected'
    | 'uncertain';

export type TKforceSignalRecord = {
    signal_id: string;
    sequence: number;
    at: number;
    tick_epoch: number | null;
    contract_type: string;
    symbol: string;
    stake: number;
    digit: number | null;
    quote: number | null;
    decision: TKforceSignalDecision;
    reason: string;
    reason_code: string | null;
    contract_id: number | null;
    purchase_id: string | null;
    dispatch_at: number | null;
    ack_at: number | null;
};

export type TKforcePurchaseStatus = 'sending' | 'open' | 'won' | 'lost' | 'rejected' | 'uncertain';

export type TKforcePurchaseRecord = {
    purchase_id: string;
    signal_id: string;
    contract_id: number | null;
    status: TKforcePurchaseStatus;
    symbol: string;
    contract_type: string;
    stake: number;
    buy_price: number | null;
    payout: number | null;
    proposal_id: string | null;
    proposal_mode: 'reused' | 'fresh' | null;
    attempts: number;
    /** Signal tick */
    signal_at: number;
    tick_epoch: number | null;
    tick_digit: number | null;
    tick_quote: number | null;
    /** Dispatch of the buy request to Deriv */
    dispatch_at: number | null;
    /** Deriv purchase acknowledgement */
    ack_at: number | null;
    /** Local wall clock when the contract settled (Deriv confirmation). */
    settled_at: number | null;
    /** Server-confirmed entry, read from proposal_open_contract. */
    entry_spot: number | null;
    entry_digit: number | null;
    entry_epoch: number | null;
    /** True only when the Deriv entry tick epoch equals the signal tick epoch. */
    entry_matches_signal_tick: boolean | null;
    exit_spot: number | null;
    exit_digit: number | null;
    exit_epoch: number | null;
    profit: number | null;
    /** Measured latencies in milliseconds. */
    signal_to_dispatch_ms: number | null;
    dispatch_to_ack_ms: number | null;
    tick_to_ack_ms: number | null;
    error: string | null;
    note: string | null;
};

export type TKforceTick = {
    epoch: number;
    quote: number;
    digit: number;
    received_at: number;
    received_perf: number;
};

export type TKforceSettings = {
    /** Shadow mode never sends a proposal or a purchase. */
    shadow: boolean;
    /** The contract type K-FORCE is allowed to execute in this session. */
    selected_contract_type: string;
    max_stake: number;
    max_open_contracts: number;
    /** Total stake of open contracts. 0 = no cap. */
    max_exposure: number;
    /** Stop the session after this session loss. 0 = off. */
    stop_loss: number;
    /** Stop the session after this session profit. 0 = off. */
    take_profit: number;
    /** Stop after this many losses in a row. 0 = off. */
    max_consecutive_losses: number;
    /** Stop after this many confirmed trades. 0 = no cap. */
    max_trades: number;
    /** Explicit authorisation for a real (non-demo) Deriv account. */
    real_authorized: boolean;
};

export const DEFAULT_KFORCE_SETTINGS: TKforceSettings = {
    shadow: true,
    selected_contract_type: '',
    max_stake: 10,
    max_open_contracts: 3,
    max_exposure: 30,
    stop_loss: 20,
    take_profit: 0,
    max_consecutive_losses: 5,
    max_trades: 50,
    real_authorized: false,
};

export type TKforceBuilderStatus = {
    /** The Blockly workspace exists. */
    mounted: boolean;
    /** The Bot Builder Run Bot process is active. */
    analysis_running: boolean;
    /** The Bot Builder trade engine instance is present. */
    engine_ready: boolean;
};

export type TKforceAccount = {
    loginid: string;
    currency: string;
    balance: number;
    is_demo: boolean;
    connected: boolean;
};

export type TKforceBuilderStrategy = {
    ready: boolean;
    workspace_ready: boolean;
    error: string | null;
    name: string;
    symbol: string;
    market: string;
    submarket: string;
    trade_type_category: string;
    trade_type: string;
    direction: string;
    currency: string;
    stake: number | null;
    duration: number | null;
    duration_unit: string;
    prediction: number | null;
    purchase_contract_types: string[];
    purchase_block_count: number;
    /** Live values from the Bot Builder trade engine after Run Bot starts. */
    live_trade_options: boolean;
};

export type TKforceEngineStatus = 'idle' | 'starting' | 'running' | 'paused' | 'stopping' | 'stopped' | 'error';

export type TKforceLatencySummary = {
    samples: number;
    average_ms: number | null;
    median_ms: number | null;
    p95_ms: number | null;
};

export type TKforceEngineEvent = {
    at: number;
    level: 'info' | 'success' | 'warning' | 'error';
    message: string;
};

export type TKforceStats = {
    ticks_observed: number;
    signals_observed: number;
    eligible_signals: number;
    dispatched_signals: number;
    shadow_signals: number;
    skipped_signals: number;
    skipped_by_reason: Record<string, number>;
    duplicates_blocked: number;
    purchases_confirmed: number;
    purchases_rejected: number;
    purchases_uncertain: number;
    settled: number;
    wins: number;
    losses: number;
    open_contracts: number;
    exposure: number;
    trades: number;
    realized_pnl: number;
    entry_matches_tick: number;
    entry_later_tick: number;
    entry_unconfirmed: number;
    latency: {
        signal_to_dispatch_ms: TKforceLatencySummary;
        dispatch_to_ack_ms: TKforceLatencySummary;
        tick_to_ack_ms: TKforceLatencySummary;
    };
};

export type TKforceEngineSnapshot = {
    status: TKforceEngineStatus;
    stop_reason: string | null;
    session_id: string | null;
    started_at: number | null;
    stopped_at: number | null;
    shadow: boolean;
    settings: TKforceSettings;
    builder: TKforceBuilderStatus;
    strategy: TKforceBuilderStrategy | null;
    account: TKforceAccount | null;
    /** Working balance in the account currency (starting balance minus stakes plus settlements). */
    balance: number;
    pip_decimals: number;
    tick_status: string;
    last_tick: TKforceTick | null;
    ticks: TKforceTick[];
    signals: TKforceSignalRecord[];
    purchases: TKforcePurchaseRecord[];
    events: TKforceEngineEvent[];
    stats: TKforceStats;
    decision: string;
    last_error: string | null;
};

export const emptyKforceStats = (): TKforceStats => ({
    ticks_observed: 0,
    signals_observed: 0,
    eligible_signals: 0,
    dispatched_signals: 0,
    shadow_signals: 0,
    skipped_signals: 0,
    skipped_by_reason: {},
    duplicates_blocked: 0,
    purchases_confirmed: 0,
    purchases_rejected: 0,
    purchases_uncertain: 0,
    settled: 0,
    wins: 0,
    losses: 0,
    open_contracts: 0,
    exposure: 0,
    trades: 0,
    realized_pnl: 0,
    entry_matches_tick: 0,
    entry_later_tick: 0,
    entry_unconfirmed: 0,
    latency: {
        signal_to_dispatch_ms: { samples: 0, average_ms: null, median_ms: null, p95_ms: null },
        dispatch_to_ack_ms: { samples: 0, average_ms: null, median_ms: null, p95_ms: null },
        tick_to_ack_ms: { samples: 0, average_ms: null, median_ms: null, p95_ms: null },
    },
});
