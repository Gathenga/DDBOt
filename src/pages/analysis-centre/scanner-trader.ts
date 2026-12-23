import { useSyncExternalStore } from 'react';
import { notifyContractSettled } from '@/components/trade-celebration';
import { api_base } from '@/external/bot-skeleton';
import { buyProposal, requestProposal } from '@/pages/trading-tools/trading-api';
import type { TInstrument } from '@/pages/trading-tools/trading-tools-utils';
import {
    beginExecutionSession,
    beginExecutionTiming,
    endExecutionSession,
    getCurrentExecutionTiming,
    getMaxOpenContracts,
    markContractOpened,
    markContractSettled,
    markEligibleSignal,
    markExecutionRejected,
    markExecutionStage,
    markExecutionTickProcessed,
    markSignalGenerated,
    recordConcurrencySkip,
    recordDuplicateRequest,
    recordMissedSignal,
    recordProposalReused,
    recordRejectedPurchase,
    recordSkippedEligibleTick,
    recordTickReceived,
    setExecutionRequestId,
    type TExecutionMode,
} from '@/utils/execution-mode';
import { subscribeToLiveTicks, type TLiveTick } from '@/utils/live-ticks';
import { fetchSupportedContractTypesOrNull } from './analysis-api';
import { digitFromPrice } from './analysis-utils';
import { waitForContractUpdate } from './contract-monitor';
import { proposalKey, scannerProposalStream } from './proposal-stream';
import { fetchLiveBalance } from './signal-execution';

/**
 * Digit Scanner event-driven execution engine.
 *
 * The engine reacts to each live Deriv tick as it arrives. There is no
 * per-tick polling loop and no artificial wait.
 *
 *  - SLOW  : one contract at a time. The next tick is used only after the
 *            previous contract has settled.
 *  - FAST  : after an eligible signal tick, the next tick is skipped and the
 *            following tick is evaluated. The trade lifecycle stays sequential.
 *  - SUPER : every eligible tick is used. Purchases do not wait for earlier
 *            contracts to settle. Each contract is tracked by its own Deriv
 *            contract id up to the configured maximum concurrent contracts.
 *
 * All safety checks stay in place: account, currency, stake, exposure, balance,
 * risk limits, contract validity and Deriv confirmation. A tick-driven signal
 * cannot guarantee an entry at the exact market instant of the observed tick;
 * the entry is set by Deriv's accepted purchase and contract terms.
 */

export type TScannerRule = { side: 'over' | 'under'; barrier: number };
export type TScannerSpeed = 'slow' | 'fast' | 'super';
export type TScannerPhase =
    | 'idle'
    | 'waiting_tick'
    | 'validating'
    | 'quoting'
    | 'purchasing'
    | 'settling'
    | 'paused'
    | 'stopped'
    | 'error';

export type TScannerTraderConfig = {
    symbol: string;
    market_name: string;
    market: string;
    submarket: string;
    initial: TScannerRule;
    recovery: TScannerRule | null;
    recovery_after_losses: number;
    stake: number;
    take_profit: number;
    stop_loss: number;
    martingale_multiplier: number;
    max_recovery_steps: number;
    max_consecutive_losses: number;
    duration_ticks: number;
    execution_speed: TScannerSpeed;
    /** Maximum open contracts in SUPER mode. Defaults to the shared setting. */
    max_concurrent_contracts?: number;
    max_stake: number;
    max_total_exposure: number;
    session_minutes: number;
    max_trades: number;
};

export type TScannerTraderContext = {
    loginid: string;
    currency: string;
    balance: number;
    is_demo: boolean;
    is_connected: boolean;
    is_logged_in: boolean;
    real_authorized: boolean;
};

export type TScannerDiagnostics = {
    tick_id: string | null;
    tick_received_at: number | null;
    tick_server_epoch: number | null;
    signal_detected_at: number | null;
    signal_generated_at: number | null;
    proposal_requested_at: number | null;
    proposal_received_at: number | null;
    purchase_requested_at: number | null;
    purchase_confirmed_at: number | null;
    contract_opened_at: number | null;
    contract_settled_at: number | null;
    tick_to_signal_ms: number | null;
    proposal_response_ms: number | null;
    buy_ack_ms: number | null;
    total_latency_ms: number | null;
    signal_to_purchase_ms: number | null;
    mode: TScannerSpeed;
    proposal_reused: boolean;
    request_id: string | null;
    contract_id: number | null;
    outcome: 'pending' | 'confirmed' | 'settled' | 'rejected' | 'failed';
    reject_reason: string | null;
    /** Last digit of the observed signal tick. It is NOT the Deriv entry digit. */
    observed_digit: number | null;
    /** Accepted entry spot and its last digit, taken from the Deriv contract. */
    entry_spot: number | null;
    entry_digit: number | null;
    /** Exit spot and its last digit, taken from the settled Deriv contract. */
    exit_spot: number | null;
    exit_digit: number | null;
};

export type TScannerTradeRecord = {
    contract_id: number;
    rule_label: string;
    stake: number;
    payout: number | null;
    outcome: 'open' | 'won' | 'lost' | 'unknown';
    profit: number | null;
    step: number;
    started_at: number;
    settled_at: number | null;
    observed_digit: number | null;
    entry_spot: number | null;
    entry_digit: number | null;
    exit_spot: number | null;
    exit_digit: number | null;
};

export type TScannerTraderState = {
    running: boolean;
    paused: boolean;
    phase: TScannerPhase;
    status_text: string;
    error: string;
    stop_reason: string;
    connection_status: string;
    config: TScannerTraderConfig | null;
    account: string;
    currency: string;
    is_demo: boolean;
    symbol: string;
    market_name: string;
    current_rule: TScannerRule | null;
    current_stake: number;
    step: number;
    consecutive_losses: number;
    active_contract_id: number | null;
    open_contracts: number;
    max_concurrent_contracts: number;
    trades: number;
    wins: number;
    losses: number;
    total_stake: number;
    total_payout: number;
    profit: number;
    started_at: number | null;
    ended_at: number | null;
    diagnostics: TScannerDiagnostics | null;
    diagnostics_history: TScannerDiagnostics[];
    records: TScannerTradeRecord[];
};

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const hasAtMostTwoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const ruleLabel = (rule: TScannerRule) => `${rule.side.toUpperCase()} ${rule.barrier}`;
const ruleContract = (rule: TScannerRule) => (rule.side === 'over' ? 'DIGITOVER' : 'DIGITUNDER');
const MAX_SUPER_TICK_QUEUE = 20;
const MAX_DIAGNOSTICS = 50;
const RETRYABLE_QUOTE_ERRORS = new Set(['PriceMoved', 'InvalidContractProposal', 'ContractBuyValidationError']);
// A rejected quote or purchase does not end the session by itself: the next
// live tick can try again. These errors do end it, and so does a run of
// consecutive rejections, so a broken setup cannot loop forever.
const FATAL_REJECT_CODES = new Set([
    'RateLimit',
    'AuthorizationRequired',
    'InvalidToken',
    'AccountNotAuthorized',
    'InvalidCurrency',
    'CurrencyMismatch',
]);
const MAX_CONSECUTIVE_REJECTIONS = 5;
const QUOTE_TIMEOUT_MS = 12000;
const BUY_TIMEOUT_MS = 15000;
/** Reject when a socket request gets no reply in time, so a trade cannot hang. */
const withTimeout = <T>(promise: Promise<T>, ms: number, message: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), ms);
        promise.then(
            value => {
                clearTimeout(timer);
                resolve(value);
            },
            error => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });
const isFatalRejectCode = (code?: string | null): boolean =>
    !!code && (FATAL_REJECT_CODES.has(code) || /authoriz|token|currency/i.test(code));

/** Number of decimal places for a Deriv symbol, from the shared symbol list. */
const symbolDecimals = (symbol: string): number | null => {
    const info = api_base as unknown as { pip_sizes?: Record<string, number | string> };
    const value = Number(info?.pip_sizes?.[symbol]);
    if (!Number.isFinite(value) || value < 0 || value > 8) return null;
    return Math.round(value);
};
const lastDigitOf = (price: number | null, decimals: number | null): number | null => {
    if (price === null || decimals === null || !Number.isFinite(price)) return null;
    return digitFromPrice(price, decimals);
};

export type TValidatedScannerConfig = Omit<TScannerTraderConfig, 'initial' | 'recovery' | 'max_concurrent_contracts'> & {
    initial: TScannerRule;
    recovery: TScannerRule | null;
    max_concurrent_contracts: number;
    max_potential_stake: number;
};

export const validateScannerConfig = (
    config: TScannerTraderConfig,
    balance: number,
    currency = 'USD'
): { ok: true; value: TValidatedScannerConfig } | { ok: false; errors: string[] } => {
    const errors: string[] = [];
    const checkRule = (rule: TScannerRule | null, label: string) => {
        if (!rule) return;
        if (!Number.isInteger(rule.barrier)) {
            errors.push(`${label} barrier must be a whole digit.`);
            return;
        }
        if (rule.side === 'over' && (rule.barrier < 0 || rule.barrier > 8)) {
            errors.push(`${label}: OVER barrier must be a digit from 0 to 8.`);
        }
        if (rule.side === 'under' && (rule.barrier < 1 || rule.barrier > 9)) {
            errors.push(`${label}: UNDER barrier must be a digit from 1 to 9.`);
        }
    };
    if (!config.symbol) errors.push('Choose a market first.');
    checkRule(config.initial, 'Initial trade');
    checkRule(config.recovery, 'Recovery trade');
    if (!Number.isFinite(config.stake) || config.stake <= 0) errors.push('Initial stake must be greater than 0.');
    else if (!hasAtMostTwoDecimals(config.stake)) errors.push('Use at most 2 decimal places for the stake.');
    if (!Number.isInteger(config.duration_ticks) || config.duration_ticks < 1 || config.duration_ticks > 10) {
        errors.push('Contract duration must be a whole number of ticks from 1 to 10.');
    }
    if (!Number.isFinite(config.take_profit) || config.take_profit < 0) errors.push('Take profit must be 0 or more.');
    if (!Number.isFinite(config.stop_loss) || config.stop_loss < 0) errors.push('Stop loss must be 0 or more.');
    if (config.take_profit <= 0 && config.stop_loss <= 0) {
        errors.push('Set a take profit or a stop loss greater than 0 so the session has a profit target or a loss limit.');
    }
    if (!Number.isFinite(config.martingale_multiplier) || config.martingale_multiplier <= 1) {
        errors.push('Martingale multiplier must be greater than 1.');
    } else if (config.martingale_multiplier > 3) {
        errors.push('Martingale multiplier cannot be more than 3.');
    }
    if (!Number.isInteger(config.max_recovery_steps) || config.max_recovery_steps < 1 || config.max_recovery_steps > 10) {
        errors.push('Maximum recovery steps must be a whole number from 1 to 10.');
    }
    if (!Number.isInteger(config.max_consecutive_losses) || config.max_consecutive_losses < 1 || config.max_consecutive_losses > 50) {
        errors.push('Maximum consecutive losses must be a whole number from 1 to 50.');
    }
    if (!Number.isInteger(config.recovery_after_losses) || config.recovery_after_losses < 1 || config.recovery_after_losses > 20) {
        errors.push('Recovery must start after a whole number of losses from 1 to 20.');
    }
    if (!Number.isFinite(config.max_stake) || config.max_stake <= 0) errors.push('Maximum stake must be greater than 0.');
    else if (Number.isFinite(config.stake) && config.max_stake < config.stake) {
        errors.push('Maximum stake cannot be smaller than the initial stake.');
    }
    if (!Number.isFinite(config.max_total_exposure) || config.max_total_exposure <= 0) {
        errors.push('Maximum total exposure must be greater than 0.');
    } else if (Number.isFinite(config.stake) && config.max_total_exposure < config.stake) {
        errors.push('Maximum total exposure cannot be smaller than the initial stake.');
    }
    if (!Number.isInteger(config.session_minutes) || config.session_minutes < 1 || config.session_minutes > 1440) {
        errors.push('Trading session limit must be a whole number of minutes from 1 to 1440.');
    }
    if (!Number.isInteger(config.max_trades) || config.max_trades < 1 || config.max_trades > 200) {
        errors.push('Maximum trades must be a whole number from 1 to 200.');
    }
    if (!['slow', 'fast', 'super'].includes(config.execution_speed)) {
        errors.push('Choose SLOW, FAST or SUPER execution mode.');
    }
    const max_concurrent = config.max_concurrent_contracts ?? getMaxOpenContracts();
    if (!Number.isInteger(max_concurrent) || max_concurrent < 1 || max_concurrent > 10) {
        errors.push('Maximum concurrent contracts must be a whole number from 1 to 10.');
    }

    const worst_stake = round2((config.stake || 0) * (config.martingale_multiplier || 1) ** Math.max(0, config.max_recovery_steps || 0));
    if (
        Number.isFinite(worst_stake) &&
        Number.isFinite(config.max_stake) &&
        config.martingale_multiplier > 1 &&
        worst_stake > config.max_stake
    ) {
        errors.push(
            `The last recovery stake (${worst_stake.toFixed(2)} ${currency}) is above the maximum stake (${config.max_stake.toFixed(2)} ${currency}). Raise the maximum stake or reduce steps or multiplier.`
        );
    }
    if (Number.isFinite(config.stake) && Number.isFinite(config.max_stake) && Number.isFinite(balance) && balance > 0) {
        if (config.stake > balance) errors.push(`The initial stake is more than the available balance (${balance.toFixed(2)} ${currency}).`);
        if (worst_stake > balance && errors.every(message => !message.includes('last recovery stake'))) {
            errors.push(`The full recovery stake (${worst_stake.toFixed(2)} ${currency}) is more than the available balance (${balance.toFixed(2)} ${currency}).`);
        }
    }

    if (errors.length) return { ok: false, errors: Array.from(new Set(errors)) };
    return {
        ok: true,
        value: {
            ...config,
            initial: { ...config.initial },
            recovery: config.recovery ? { ...config.recovery } : null,
            max_concurrent_contracts: max_concurrent,
            stake: round2(config.stake),
            take_profit: round2(config.take_profit),
            stop_loss: round2(config.stop_loss),
            max_stake: round2(config.max_stake),
            max_total_exposure: round2(config.max_total_exposure),
            max_potential_stake: worst_stake,
        },
    };
};

const emptyState = (): TScannerTraderState => ({
    running: false,
    paused: false,
    phase: 'idle',
    status_text: '',
    error: '',
    stop_reason: '',
    connection_status: 'disconnected',
    config: null,
    account: '',
    currency: 'USD',
    is_demo: true,
    symbol: '',
    market_name: '',
    current_rule: null,
    current_stake: 0,
    step: 0,
    consecutive_losses: 0,
    active_contract_id: null,
    open_contracts: 0,
    max_concurrent_contracts: 1,
    trades: 0,
    wins: 0,
    losses: 0,
    total_stake: 0,
    total_payout: 0,
    profit: 0,
    started_at: null,
    ended_at: null,
    diagnostics: null,
    diagnostics_history: [],
    records: [],
});

let state: TScannerTraderState = emptyState();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};
const getSnapshot = () => state;
const update = (patch: Partial<TScannerTraderState>) => {
    state = { ...state, ...patch };
    emit();
};

export const useScannerTraderStore = (): TScannerTraderState => useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
export const getScannerTraderSnapshot = (): TScannerTraderState => state;

type TSession = {
    stop: () => void;
    pause: () => void;
    resume: () => void;
    isRunning: () => boolean;
};

let active_session: TSession | null = null;

export const pauseScannerTrading = () => {
    if (!state.running || state.paused) return;
    active_session?.pause();
};

export const resumeScannerTrading = () => {
    if (!state.running || !state.paused) return;
    active_session?.resume();
};

/** STOP TRADE immediately blocks new purchases. Open contracts still settle safely. */
export const stopScannerTrading = () => {
    active_session?.stop();
};

export const resetScannerTrading = () => {
    if (state.running) return;
    state = emptyState();
    emit();
};

const readAccountCurrency = (): string => {
    const info = (api_base as unknown as { account_info?: { currency?: string } }).account_info;
    return String(info?.currency || '').toUpperCase();
};

const scannerInstrument = (plan: TValidatedScannerConfig, rule: TScannerRule, stake: number): TInstrument => ({
    symbol: plan.symbol,
    contract_type: ruleContract(rule),
    stake: String(stake),
    duration: String(plan.duration_ticks),
    duration_unit: 't',
    prediction: String(rule.barrier),
});

const toDiagnostics = (mode: TScannerSpeed): TScannerDiagnostics => {
    const timing = getCurrentExecutionTiming();
    if (!timing) {
        return {
            tick_id: null,
            tick_received_at: null,
            tick_server_epoch: null,
            signal_detected_at: null,
            signal_generated_at: null,
            proposal_requested_at: null,
            proposal_received_at: null,
            purchase_requested_at: null,
            purchase_confirmed_at: null,
            contract_opened_at: null,
            contract_settled_at: null,
            tick_to_signal_ms: null,
            proposal_response_ms: null,
            buy_ack_ms: null,
            total_latency_ms: null,
            signal_to_purchase_ms: null,
            mode,
            proposal_reused: false,
            request_id: null,
            contract_id: null,
            outcome: 'pending',
            reject_reason: null,
            observed_digit: null,
            entry_spot: null,
            entry_digit: null,
            exit_spot: null,
            exit_digit: null,
        };
    }
    return {
        tick_id: timing.tick_id,
        tick_received_at: timing.tick_received_at,
        tick_server_epoch: timing.tick_server_epoch,
        signal_detected_at: timing.signal_detected_at,
        signal_generated_at: timing.signal_generated_at,
        proposal_requested_at: timing.proposal_requested_at,
        proposal_received_at: timing.proposal_received_at,
        purchase_requested_at: timing.purchase_requested_at,
        purchase_confirmed_at: timing.purchase_confirmed_at,
        contract_opened_at: timing.contract_opened_at,
        contract_settled_at: timing.contract_settled_at,
        tick_to_signal_ms: timing.tick_to_signal_ms,
        proposal_response_ms: timing.proposal_response_ms,
        buy_ack_ms: timing.buy_ack_ms,
        total_latency_ms: timing.total_latency_ms,
        signal_to_purchase_ms: timing.signal_to_purchase_ms,
        mode,
        proposal_reused: timing.proposal_reused,
        request_id: timing.request_id,
        contract_id: timing.contract_id,
        outcome: timing.outcome,
        reject_reason: timing.reject_reason,
        observed_digit: null,
        entry_spot: null,
        entry_digit: null,
        exit_spot: null,
        exit_digit: null,
    };
};

/**
 * Start the automated scanner strategy. Returns true when the session started.
 * One start call at a time: the running lock prevents duplicate purchases.
 */
export const startScannerTrading = async (
    config: TScannerTraderConfig,
    ctx: TScannerTraderContext
): Promise<boolean> => {
    if (state.running) {
        update({ error: 'A scanner trade session is already running. Stop it before you start another.' });
        return false;
    }
    const currency = String(ctx.currency || '').toUpperCase();
    const checked = validateScannerConfig(config, ctx.balance, currency);
    if (!checked.ok) {
        state = { ...emptyState(), error: checked.errors.join(' '), phase: 'error', config, currency, account: ctx.loginid };
        emit();
        return false;
    }
    if (!ctx.is_connected || !api_base.api) {
        state = {
            ...emptyState(),
            phase: 'error',
            error: 'Deriv is not connected. No trade was sent. Check the connection and try again.',
            config,
            currency,
            account: ctx.loginid,
        };
        emit();
        return false;
    }
    if (!ctx.is_logged_in || !ctx.loginid) {
        state = {
            ...emptyState(),
            phase: 'error',
            error: 'No Deriv account is signed in. Log in before you start trading. No trade was sent.',
            config,
            currency,
            account: ctx.loginid,
        };
        emit();
        return false;
    }
    const account_currency = readAccountCurrency();
    if (account_currency && account_currency !== currency) {
        state = {
            ...emptyState(),
            phase: 'error',
            error: `Currency mismatch: the active Deriv account uses ${account_currency}, but this strategy is set to ${currency}. No trade was sent.`,
            config,
            currency,
            account: ctx.loginid,
        };
        emit();
        return false;
    }
    if (!ctx.is_demo && !ctx.real_authorized) {
        state = {
            ...emptyState(),
            phase: 'error',
            error: 'This is a REAL account. Tick the REAL trading authorization box before you start. No trade was sent.',
            config,
            currency,
            account: ctx.loginid,
        };
        emit();
        return false;
    }

    // Confirm Deriv really offers the contract type on this market before the
    // session starts. A recommendation alone is not proof that the contract
    // can be quoted and bought.
    const supported_contracts = await fetchSupportedContractTypesOrNull(config.symbol);
    if (supported_contracts !== null) {
        const needed = [checked.value.initial, checked.value.recovery]
            .filter((rule): rule is TScannerRule => !!rule)
            .map(rule => ruleContract(rule));
        const missing = Array.from(new Set(needed)).filter(type => !supported_contracts.includes(type as never));
        if (missing.length) {
            state = {
                ...emptyState(),
                phase: 'error',
                error: `Deriv does not offer ${missing.join(' or ')} on ${config.market_name} (${config.symbol}) with the selected duration. Choose another market or strategy. No trade was sent.`,
                config,
                currency,
                account: ctx.loginid,
            };
            emit();
            return false;
        }
    }

    const plan = checked.value;
    const mode: TScannerSpeed = plan.execution_speed;
    const telemetry_mode: TExecutionMode = mode;
    const started_at = Date.now();
    const max_concurrent = plan.max_concurrent_contracts;

    beginExecutionSession();

    // Session-local execution state (kept out of React).
    let stop_requested = false;
    let pause_requested = false;
    let finished = false;
    let buying = false;
    let consecutive_rejections = 0;
    let fast_skip_next = false;
    let last_epoch: number | null = null;
    let connection_status = 'connecting';
    let session_timer: ReturnType<typeof setTimeout> | null = null;
    let cleanup_ticks: (() => void) | null = null;
    let balance_estimate = Number.isFinite(ctx.balance) ? ctx.balance : 0;
    let stop_reason = '';
    let error_message = '';
    let trades = 0;
    let wins = 0;
    let losses = 0;
    let consecutive_losses = 0;
    let step = 0;
    let total_stake = 0;
    let total_payout = 0;
    let profit = 0;
    const attempted_ticks = new Set<string>();
    const diagnostics_history: TScannerDiagnostics[] = [];
    const records: TScannerTradeRecord[] = [];
    const open_contracts = new Map<number, { record: TScannerTradeRecord; rule: TScannerRule }>();
    const queued_ticks: TLiveTick[] = [];

    let current_rule: TScannerRule = plan.initial;
    let current_stake = plan.stake;
    let pending_diagnostics: TScannerDiagnostics | null = null;

    const plannedRule = (): TScannerRule =>
        step >= plan.recovery_after_losses && plan.recovery ? plan.recovery : plan.initial;
    const plannedStake = (): number => round2(plan.stake * plan.martingale_multiplier ** step);

    const pushDiagnostics = (diag: TScannerDiagnostics) => {
        diagnostics_history.unshift({ ...diag });
        if (diagnostics_history.length > MAX_DIAGNOSTICS) diagnostics_history.length = MAX_DIAGNOSTICS;
        update({ diagnostics: { ...diag }, diagnostics_history: [...diagnostics_history] });
    };

    const openCount = () => open_contracts.size;
    const activeContractId = (): number | null => {
        const ids = Array.from(open_contracts.keys());
        return ids.length ? ids[ids.length - 1] : null;
    };

    const armProposalFor = (rule: TScannerRule, stake: number) => {
        if (finished) return;
        try {
            scannerProposalStream.arm(scannerInstrument(plan, rule, stake), currency);
        } catch {
            // The stream is an optimisation. A quote is still requested inline.
        }
    };

    const computeStopReason = (): string => {
        if (trades >= plan.max_trades) return `Maximum number of trades reached (${plan.max_trades}).`;
        if (Date.now() - started_at >= plan.session_minutes * 60 * 1000) {
            return `Trading session limit reached (${plan.session_minutes} minutes).`;
        }
        if (plan.take_profit > 0 && profit >= plan.take_profit) {
            return `Take profit reached (${profit.toFixed(2)} ${currency}).`;
        }
        if (plan.stop_loss > 0 && profit <= -plan.stop_loss) {
            return `Stop loss reached (${profit.toFixed(2)} ${currency}).`;
        }
        if (consecutive_losses >= plan.max_consecutive_losses) {
            return `Maximum consecutive losses reached (${plan.max_consecutive_losses}).`;
        }
        if (step > plan.max_recovery_steps) {
            return `Maximum recovery steps reached (${plan.max_recovery_steps}).`;
        }
        if (total_stake + plannedStake() > plan.max_total_exposure + 1e-9) {
            return `Maximum total exposure reached (${plan.max_total_exposure.toFixed(2)} ${currency}).`;
        }
        if (plannedStake() > plan.max_stake) {
            return `Next stake ${plannedStake().toFixed(2)} ${currency} is above the maximum stake ${plan.max_stake.toFixed(2)} ${currency}.`;
        }
        return '';
    };

    let finishSession: () => void = () => undefined;

    const requestStop = (reason: string) => {
        if (finished) return;
        if (reason && !stop_reason) stop_reason = reason;
        stop_requested = true;
        queued_ticks.length = 0;
        if (!finished) {
            update({
                phase: openCount() || buying ? 'settling' : 'stopped',
                active_contract_id: activeContractId(),
                open_contracts: openCount(),
                status_text:
                    openCount() || buying
                        ? `Stopping. No new purchase will be sent. Waiting for ${openCount()} open contract(s) to settle.`
                        : 'Stopping. No new purchase will be sent.',
                stop_reason: stop_reason || '',
            });
        }
        if (!openCount() && !buying) finishSession();
    };

    const handleSettlement = async (contract_id: number, rule: TScannerRule) => {
        const entry = open_contracts.get(contract_id);
        const record = entry?.record;
        const result = await waitForContractUpdate(contract_id);
        if (!record) return;
        const settled_at = Date.now();
        record.settled_at = settled_at;
        open_contracts.delete(contract_id);

        if (!result.ok) {
            record.outcome = 'unknown';
            error_message = result.error;
            stop_reason = result.error;
            update({
                active_contract_id: activeContractId(),
                open_contracts: openCount(),
                records: [...records],
                status_text: result.error,
            });
            stop_requested = true;
            queued_ticks.length = 0;
            if (!openCount() && !buying) finishSession();
            return;
        }

        const settled = result.settled;
        const outcome = settled.status === 'won' ? 'won' : settled.status === 'lost' ? 'lost' : 'unknown';
        const contract_profit = settled.profit ?? 0;
        const payout = settled.payout ?? 0;
        record.outcome = outcome;
        record.profit = settled.profit;
        record.payout = payout;
        // Accepted entry and exit come from the Deriv contract itself. The last
        // digit is computed from the real contract spot, never from the tick
        // that triggered the signal.
        const decimals = symbolDecimals(plan.symbol);
        record.entry_spot = settled.entry_tick;
        record.entry_digit = lastDigitOf(settled.entry_tick, decimals);
        record.exit_spot = settled.exit_tick;
        record.exit_digit = lastDigitOf(settled.exit_tick, decimals);
        profit = round2(profit + contract_profit);
        total_payout = round2(total_payout + payout);
        const returned = settled.payout !== null ? settled.payout : outcome === 'won' ? record.stake + contract_profit : 0;
        balance_estimate = round2(balance_estimate + returned);

        if (outcome === 'won') {
            wins += 1;
            consecutive_losses = 0;
            step = 0;
        } else if (outcome === 'lost') {
            losses += 1;
            consecutive_losses += 1;
            step += 1;
        }

        markContractSettled(contract_id, settled_at);
        // Update the matching diagnostic row with the real settlement time.
        const spot_fields = {
            entry_spot: record.entry_spot,
            entry_digit: record.entry_digit,
            exit_spot: record.exit_spot,
            exit_digit: record.exit_digit,
        };
        const diag_index = diagnostics_history.findIndex(item => item.contract_id === contract_id);
        if (diag_index >= 0) {
            diagnostics_history[diag_index] = {
                ...diagnostics_history[diag_index],
                ...spot_fields,
                contract_settled_at: settled_at,
                outcome: 'settled',
            };
        }
        if (pending_diagnostics && pending_diagnostics.contract_id === contract_id) {
            pending_diagnostics = { ...pending_diagnostics, ...spot_fields, contract_settled_at: settled_at, outcome: 'settled' };
        }

        if (outcome === 'won' || outcome === 'lost') {
            // Celebrate only after Deriv confirms the real, settled result.
            notifyContractSettled({
                contract_id,
                outcome,
                profit: settled.profit ?? 0,
                currency,
                market_name: plan.market_name,
                symbol: plan.symbol,
                rule_label: ruleLabel(rule),
                source: 'digit-scanner',
            });
        }

        const next_rule = plannedRule();
        const next_stake = plannedStake();
        current_rule = next_rule;
        current_stake = next_stake;
        armProposalFor(next_rule, next_stake);

        update({
            active_contract_id: activeContractId(),
            open_contracts: openCount(),
            phase: stop_requested ? state.phase : pause_requested ? 'paused' : 'waiting_tick',
            wins,
            losses,
            profit,
            total_payout,
            consecutive_losses,
            step,
            current_rule: next_rule,
            current_stake: next_stake,
            records: [...records],
            diagnostics: pending_diagnostics ? { ...pending_diagnostics } : state.diagnostics,
            diagnostics_history: [...diagnostics_history],
            status_text:
                outcome === 'won'
                    ? `Contract ${contract_id} won. Profit/loss is now ${profit.toFixed(2)} ${currency}.`
                    : outcome === 'lost'
                      ? `Contract ${contract_id} lost. Profit/loss is now ${profit.toFixed(2)} ${currency}.`
                      : `Contract ${contract_id} closed with status "${settled.status}".`,
        });

        if (outcome !== 'won' && outcome !== 'lost') {
            requestStop(
                `Contract ${contract_id} closed with status "${settled.status}". That is not a win or a loss, so trading stopped safely.`
            );
            return;
        }

        const reason = computeStopReason();
        if (reason) {
            requestStop(reason);
            return;
        }
        if (stop_requested) {
            if (!stop_reason) stop_reason = 'Stopped by the user. No new purchase was sent.';
            if (!openCount() && !buying) finishSession();
            return;
        }
        // SUPER: keep processing ticks that arrived while the buy was in flight.
        if (mode === 'super' && !pause_requested) drainQueue();
    };

    const startMonitoring = (contract_id: number, rule: TScannerRule) => {
        void handleSettlement(contract_id, rule);
    };

    const checkRiskBeforeAttempt = (): { ok: boolean; fatal?: string; missed?: string } => {
        if (stop_requested) return { ok: false, fatal: stop_reason || 'Stopped by the user.' };
        if (pause_requested) return { ok: false, missed: 'Paused.' };
        const reason = computeStopReason();
        if (reason) return { ok: false, fatal: reason };
        const live_currency = readAccountCurrency();
        if (live_currency && live_currency !== currency) {
            return {
                ok: false,
                fatal: `Currency mismatch: the active Deriv account uses ${live_currency}, not ${currency}. No trade was sent.`,
            };
        }
        if (connection_status !== 'live') {
            // A short drop does not end the session. No purchase is sent while
            // the live feed is down, and trading resumes when ticks return.
            return { ok: false, missed: 'Waiting for the Deriv live feed to come back. No trade is sent while disconnected.' };
        }
        if (mode === 'super' && openCount() >= max_concurrent) {
            return { ok: false, missed: 'Maximum concurrent contracts reached.' };
        }
        if (mode !== 'super' && (openCount() > 0 || buying)) {
            return { ok: false, missed: 'Waiting for the open contract to settle.' };
        }
        if (plannedStake() > balance_estimate + 1e-9) {
            if (openCount() === 0) {
                return {
                    ok: false,
                    fatal: `The stake ${plannedStake().toFixed(2)} ${currency} is more than the available balance ${balance_estimate.toFixed(2)} ${currency}. No trade was sent.`,
                };
            }
            return { ok: false, missed: 'The available balance is reserved by open contracts.' };
        }
        return { ok: true };
    };

    /**
     * After a lost purchase reply, ask Deriv for the open portfolio before
     * deciding what happened. Only one new contract for this market and
     * contract type, bought in the last 30 seconds and not known to this
     * session, is treated as our reconciled purchase. The purchase is never
     * retried blindly.
     */
    type TReconcileResult =
        | { status: 'found'; contract_id: number; buy_price: number; payout: number }
        | { status: 'none' }
        | { status: 'timeout' }
        | { status: 'error' };
    // A new contract can take a moment to appear in Deriv's portfolio. Check a
    // few times over about 1.5 seconds before reporting an unknown outcome.
    const PORTFOLIO_CHECK_DELAYS_MS = [0, 200, 350, 450, 500];
    const reconcileLostPurchase = async (rule: TScannerRule, stake: number): Promise<TReconcileResult> => {
        const api = api_base.api as unknown as { send?: (request: Record<string, unknown>) => Promise<unknown> | unknown } | null;
        if (!api || typeof api.send !== 'function') return { status: 'error' };
        const known = new Set<number>();
        records.forEach(item => known.add(item.contract_id));
        open_contracts.forEach((_value, id) => known.add(id));
        const wanted_type = ruleContract(rule);

        for (let attempt = 0; attempt < PORTFOLIO_CHECK_DELAYS_MS.length; attempt += 1) {
            const delay = PORTFOLIO_CHECK_DELAYS_MS[attempt];
            if (delay > 0) await new Promise<void>(resolve => window.setTimeout(resolve, delay));
            let response: unknown;
            try {
                response = await withTimeout(Promise.resolve(api.send({ portfolio: 1 })), 3500, 'portfolio check timed out');
            } catch (error) {
                return { status: (error as Error)?.message === 'portfolio check timed out' ? 'timeout' : 'error' };
            }
            const typed = response as {
                portfolio?: { contracts?: Array<Record<string, unknown>> };
                error?: { message?: string };
            };
            if (!typed || typed.error || !Array.isArray(typed.portfolio?.contracts)) return { status: 'error' };
            const now_ms = Date.now();
            const matches = typed.portfolio.contracts.filter(entry => {
                const id = Number(entry.contract_id);
                if (!Number.isFinite(id) || id <= 0 || known.has(id)) return false;
                // The new Deriv Options API portfolio uses underlying_symbol.
                if (String(entry.symbol ?? entry.underlying_symbol ?? '') !== plan.symbol) return false;
                if (entry.contract_type && String(entry.contract_type) !== wanted_type) return false;
                const purchase_time = Number(entry.purchase_time);
                if (Number.isFinite(purchase_time) && purchase_time > 0) {
                    const purchase_ms = purchase_time > 1e12 ? purchase_time : purchase_time * 1000;
                    if (Math.abs(now_ms - purchase_ms) > 30000) return false;
                }
                return true;
            });
            // Two or more new contracts is ambiguous: never guess which one is ours.
            if (matches.length > 1) return { status: 'none' };
            if (matches.length === 1) {
                const found = matches[0];
                return {
                    status: 'found',
                    contract_id: Number(found.contract_id),
                    buy_price: Number(found.buy_price) > 0 ? Number(found.buy_price) : stake,
                    payout: Number(found.payout) > 0 ? Number(found.payout) : 0,
                };
            }
        }
        return { status: 'none' };
    };

    const executePurchase = async (tick: TLiveTick, rule: TScannerRule, stake: number, tick_key: string) => {
        if (attempted_ticks.has(tick_key)) {
            recordDuplicateRequest();
            return;
        }
        attempted_ticks.add(tick_key);
        if (attempted_ticks.size > 2000) attempted_ticks.clear();

        buying = true;
        update({
            phase: 'quoting',
            status_text: `Signal on tick ${tick.epoch}. Requesting a quote for ${ruleLabel(rule)}…`,
            current_rule: rule,
            current_stake: stake,
        });

        beginExecutionTiming(telemetry_mode);
        markExecutionTickProcessed(tick.epoch, tick.received_at, undefined, {
            tick_id: tick_key,
            server_epoch: tick.epoch,
            received_perf: tick.received_perf,
        });
        markSignalGenerated();
        markEligibleSignal();
        const instrument = scannerInstrument(plan, rule, stake);
        const expected_key = proposalKey(instrument, currency);
        const observed_digit = lastDigitOf(tick.price, symbolDecimals(plan.symbol));

        let quote_id = '';
        let quote_ask = 0;
        let quote_payout: number | null = null;
        let request_id_label: string | null = null;

        const finishRejected = (reason: string, fatal: boolean) => {
            markExecutionRejected(reason);
            const diag = toDiagnostics(mode);
            diag.observed_digit = observed_digit;
            diag.request_id = request_id_label;
            pushDiagnostics(diag);
            buying = false;
            if (!fatal) {
                consecutive_rejections += 1;
                if (consecutive_rejections >= MAX_CONSECUTIVE_REJECTIONS) {
                    fatal = true;
                    reason = `Stopped after ${MAX_CONSECUTIVE_REJECTIONS} rejected trades in a row. Last error: ${reason}`;
                }
            }
            if (fatal) {
                error_message = reason;
                requestStop(reason);
            } else {
                update({ phase: 'waiting_tick', status_text: `${reason} Waiting for the next live tick.` });
            }
        };

        try {
            // 1. Quote: reuse a fresh streaming proposal if one exists. Otherwise
            //    request one immediately over the same persistent socket.
            armProposalFor(rule, stake);
            const prepared = scannerProposalStream.getFresh();
            const prepared_matches =
                prepared &&
                prepared.proposal.key === expected_key &&
                (!prepared.proposal.contract_type || prepared.proposal.contract_type === ruleContract(rule));
            if (prepared && prepared_matches) {
                quote_id = prepared.proposal.id;
                quote_ask = prepared.proposal.ask_price;
                quote_payout = prepared.proposal.payout;
                recordProposalReused();
                request_id_label = `prepared-${prepared.proposal.id}`;
                markExecutionStage('proposal_requested', {
                    proposal_id: quote_id,
                    proposal_reused: true,
                    request_id: request_id_label,
                });
                markExecutionStage('proposal_received', { proposal_id: quote_id });
            } else {
                markExecutionStage('proposal_requested');
                const quote = await withTimeout(
                    requestProposal(instrument, currency),
                    QUOTE_TIMEOUT_MS,
                    'The quote request did not get a reply in time. No trade was sent.'
                );
                request_id_label = quote.request_id !== undefined ? `quote-${quote.request_id}` : null;
                if (request_id_label) setExecutionRequestId(request_id_label);
                if (stop_requested) {
                    finishRejected(stop_reason || 'Stopped by the user before a purchase was sent.', true);
                    return;
                }
                if (!quote.ok) {
                    markExecutionStage('proposal_received');
                    request_id_label = quote.request_id !== undefined ? `quote-${quote.request_id}` : null;
                    finishRejected(
                        `Deriv rejected the quote: ${quote.error} No trade was sent.`,
                        isFatalRejectCode(quote.error_code)
                    );
                    return;
                }
                quote_id = quote.proposal.id;
                quote_ask = quote.proposal.ask_price;
                quote_payout = quote.proposal.payout;
                markExecutionStage('proposal_received', { proposal_id: quote_id });
            }

            if (quote_ask > plan.max_stake + 1e-9) {
                finishRejected(
                    `Deriv quoted ${quote_ask} ${currency}, above the maximum stake. No trade was sent.`,
                    true
                );
                return;
            }
            if (stop_requested) {
                finishRejected(stop_reason || 'Stopped by the user before a purchase was sent.', true);
                return;
            }
            if (pause_requested) {
                finishRejected('Paused before the purchase was sent. No trade was sent.', false);
                return;
            }

            // 2. Buy. A rejected or expired proposal is never reused. On a price
            //    move we request one fresh quote and retry once.
            update({ phase: 'purchasing', status_text: `Submitting the ${ctx.is_demo ? 'DEMO' : 'REAL'} purchase for ${ruleLabel(rule)}…` });
            let attempts = 0;
            let bought: Awaited<ReturnType<typeof buyProposal>> | null = null;
            while (attempts < 2) {
                attempts += 1;
                if (attempts > 1) {
                    markExecutionStage('proposal_requested');
                    const fresh = await withTimeout(
                        requestProposal(instrument, currency),
                        QUOTE_TIMEOUT_MS,
                        'The quote request did not get a reply in time. No trade was sent.'
                    );
                    if (fresh.request_id !== undefined) setExecutionRequestId(`quote-${fresh.request_id}`);
                    if (stop_requested || pause_requested) {
                        finishRejected(
                            stop_requested
                                ? stop_reason || 'Stopped by the user before a purchase was sent.'
                                : 'Paused before the purchase was sent. No trade was sent.',
                            stop_requested
                        );
                        return;
                    }
                    if (!fresh.ok) {
                        request_id_label = fresh.request_id !== undefined ? `quote-${fresh.request_id}` : null;
                        finishRejected(
                            `Deriv rejected the quote: ${fresh.error} No trade was sent.`,
                            isFatalRejectCode(fresh.error_code)
                        );
                        return;
                    }
                    quote_id = fresh.proposal.id;
                    quote_ask = fresh.proposal.ask_price;
                    quote_payout = fresh.proposal.payout;
                    markExecutionStage('proposal_received', { proposal_id: quote_id });
                }
                markExecutionStage('purchase_requested', {
                    request_id: request_id_label ?? undefined,
                    proposal_id: quote_id,
                });
                let result: Awaited<ReturnType<typeof buyProposal>>;
                try {
                    result = await withTimeout(
                        buyProposal(
                            { id: quote_id, ask_price: quote_ask },
                            {
                                account: ctx.loginid,
                                currency,
                                source: 'signal-trader',
                                symbol: plan.symbol,
                                contract_type: ruleContract(rule),
                            }
                        ),
                        BUY_TIMEOUT_MS,
                        'The purchase request did not get a reply in time.'
                    );
                    // buyProposal catches socket and transport errors and returns
                    // them as a failed result. Without a Deriv error code we do
                    // not know whether Deriv accepted the purchase. Treat it as
                    // uncertain and reconcile with the portfolio, exactly like a
                    // timeout. Only a real Deriv rejection with a code is final.
                    if (!result.ok && (result.error_source === 'transport' || !result.error_code)) {
                        throw new Error(result.error || 'The purchase request failed before a reply arrived.');
                    }
                } catch (buy_error) {
                    // The outcome is uncertain. Reconcile with Deriv first and
                    // never send the same purchase again.
                    const message = (buy_error as Error)?.message || 'The purchase request failed.';
                    scannerProposalStream.consume(quote_id);
                    const reconciled = await reconcileLostPurchase(rule, stake);
                    if (reconciled.status !== 'found') {
                        const detail =
                            reconciled.status === 'timeout'
                                ? 'The Deriv portfolio check did not reply in time, so the purchase is not confirmed.'
                                : reconciled.status === 'error'
                                  ? 'The Deriv portfolio check failed, so the purchase is not confirmed.'
                                  : 'No new contract appeared in the Deriv portfolio, so the purchase is not confirmed.';
                        finishRejected(
                            `${message} ${detail} Check the open contracts in Deriv before you start again.`,
                            true
                        );
                        return;
                    }
                    request_id_label = 'reconciled-portfolio';
                    result = {
                        ok: true,
                        purchase: {
                            contract_id: reconciled.contract_id,
                            buy_price: reconciled.buy_price,
                            payout: reconciled.payout,
                            transaction_id: 0,
                            longcode: 'Reconciled from the Deriv open portfolio after a lost purchase reply.',
                        },
                        received_at: Date.now(),
                    } as unknown as Awaited<ReturnType<typeof buyProposal>>;
                }
                if (result.request_id !== undefined) {
                    request_id_label = `buy-${result.request_id}`;
                }
                if (result.ok) {
                    bought = result;
                    break;
                }
                const code = result.error_code ?? '';
                const can_retry = attempts < 2 && RETRYABLE_QUOTE_ERRORS.has(code);
                scannerProposalStream.consume(quote_id);
                if (can_retry) {
                    recordRejectedPurchase();
                    continue;
                }
                finishRejected(`Deriv rejected the purchase: ${result.error}`, isFatalRejectCode(code));
                return;
            }
            if (!bought || !bought.ok) {
                finishRejected('Deriv did not confirm the purchase. No trade is counted.', false);
                return;
            }

            // 3. Confirmed purchase. Track this contract on its own.
            scannerProposalStream.consume(quote_id);
            const purchase = bought.purchase;
            const contract_id = purchase.contract_id;
            const stake_paid = purchase.buy_price;
            const confirmed_at = Date.now();
            markExecutionStage('purchase_confirmed', { contract_id, request_id: request_id_label ?? undefined });
            markContractOpened(contract_id);

            consecutive_rejections = 0;
            trades += 1;
            total_stake = round2(total_stake + stake_paid);
            balance_estimate = round2(balance_estimate - stake_paid);
            const record: TScannerTradeRecord = {
                contract_id,
                rule_label: ruleLabel(rule),
                stake: stake_paid,
                payout: purchase.payout ?? quote_payout,
                outcome: 'open',
                profit: null,
                step,
                started_at: confirmed_at,
                settled_at: null,
                observed_digit,
                entry_spot: null,
                entry_digit: null,
                exit_spot: null,
                exit_digit: null,
            };
            records.unshift(record);
            open_contracts.set(contract_id, { record, rule });

            const diag = toDiagnostics(mode);
            diag.observed_digit = observed_digit;
            diag.request_id = request_id_label;
            pending_diagnostics = diag;
            pushDiagnostics(diag);

            // Prepare the quote for the next trade right away. If the recovery
            // rule or stake changes, the next settlement re-arms it again.
            armProposalFor(plannedRule(), plannedStake());

            update({
                phase: openCount() ? 'settling' : 'waiting_tick',
                active_contract_id: activeContractId(),
                open_contracts: openCount(),
                trades,
                total_stake,
                step,
                consecutive_losses,
                records: [...records],
                diagnostics: { ...diag },
                diagnostics_history: [...diagnostics_history],
                status_text: `Contract ${contract_id} bought for ${stake_paid.toFixed(2)} ${currency}. Deriv is monitoring settlement.`,
            });

            startMonitoring(contract_id, rule);

            const reason = computeStopReason();
            if (reason) requestStop(reason);
        } catch (unexpected) {
            const message = (unexpected as Error)?.message || 'The automated trade session failed.';
            error_message = message;
            markExecutionRejected(message);
            recordRejectedPurchase();
            pushDiagnostics(toDiagnostics(mode));
            finishRejected(message, true);
        } finally {
            buying = false;
        }
        if (stop_requested) {
            if (!openCount()) finishSession();
        } else if (mode === 'super') {
            drainQueue();
        }
    };

    const beginAttempt = (tick: TLiveTick, tick_key: string) => {
        const check = checkRiskBeforeAttempt();
        if (!check.ok) {
            if (check.fatal) {
                error_message = check.fatal;
                requestStop(check.fatal);
            } else {
                if (mode === 'super' && openCount() >= max_concurrent) recordConcurrencySkip();
                else recordMissedSignal();
                if (check.missed) {
                    update({ phase: pause_requested ? 'paused' : state.phase, status_text: check.missed });
                }
            }
            return;
        }
        // A FAST eligible tick causes the next unique tick to be skipped.
        if (mode === 'fast') fast_skip_next = true;
        const rule = plannedRule();
        const stake = plannedStake();
        update({
            phase: 'validating',
            status_text: `Tick ${tick.epoch}: checking account, currency, balance, stake and risk limits…`,
            current_rule: rule,
            current_stake: stake,
        });
        void executePurchase(tick, rule, stake, tick_key);
    };

    const drainQueue = () => {
        if (finished || stop_requested || pause_requested) {
            queued_ticks.length = 0;
            return;
        }
        if (buying || queued_ticks.length === 0) return;
        const next = queued_ticks.shift();
        if (!next) return;
        evaluateTick(next, true);
    };

    const evaluateTick = (tick: TLiveTick, from_queue = false) => {
        if (finished || stop_requested) return;
        if (pause_requested) return;
        // Deriv's tick.id is the subscription id and is the same on every tick
        // of the stream. The server epoch is unique per tick, so it is the only
        // safe key for duplicate prevention across consecutive trades.
        const tick_epoch = Number(tick.epoch);
        const tick_key = `${plan.symbol}:${Number.isFinite(tick_epoch) ? tick_epoch : tick.received_at}`;
        if (attempted_ticks.has(tick_key)) {
            recordDuplicateRequest();
            return;
        }
        if (!from_queue) {
            // FAST: skip exactly one unique tick after an eligible signal tick.
            if (mode === 'fast' && fast_skip_next) {
                fast_skip_next = false;
                recordSkippedEligibleTick();
                return;
            }
            if (buying) {
                if (mode === 'super') {
                    if (queued_ticks.length < MAX_SUPER_TICK_QUEUE) queued_ticks.push(tick);
                    else recordMissedSignal();
                }
                return;
            }
        }
        beginAttempt(tick, tick_key);
    };

    finishSession = () => {
        if (finished) return;
        finished = true;
        if (session_timer) {
            clearTimeout(session_timer);
            session_timer = null;
        }
        try {
            cleanup_ticks?.();
        } catch {
            // Ignore cleanup errors.
        }
        cleanup_ticks = null;
        try {
            scannerProposalStream.disarm();
        } catch {
            // Ignore cleanup errors.
        }
        active_session = null;
        endExecutionSession();
        if (stop_requested && !stop_reason) stop_reason = 'Stopped by the user. No new purchase was sent.';
        if (error_message && !stop_reason) stop_reason = error_message;
        state = {
            ...state,
            running: false,
            paused: false,
            phase: error_message ? 'error' : 'stopped',
            active_contract_id: null,
            open_contracts: 0,
            status_text: stop_reason || 'Trading session ended.',
            error: error_message,
            stop_reason,
            trades,
            wins,
            losses,
            total_stake,
            total_payout,
            profit,
            step,
            consecutive_losses,
            current_rule,
            current_stake,
            diagnostics: pending_diagnostics ? { ...pending_diagnostics } : state.diagnostics,
            diagnostics_history: [...diagnostics_history],
            records: [...records],
            ended_at: Date.now(),
            connection_status,
        };
        emit();
    };

    cleanup_ticks = subscribeToLiveTicks([plan.symbol], {
        onTick: tick => {
            if (finished) return;
            const epoch = Number(tick.epoch);
            if (Number.isFinite(epoch)) {
                if (last_epoch !== null && epoch <= last_epoch) {
                    if (epoch === last_epoch) recordDuplicateRequest();
                    return;
                }
                last_epoch = epoch;
            }
            recordTickReceived();
            if (connection_status !== 'live') {
                connection_status = 'live';
                update({ connection_status: 'live' });
            }
            evaluateTick(tick);
        },
        onError: (_symbol, message) => {
            connection_status = 'error';
            update({
                connection_status: 'error',
                status_text: `${message || 'The live tick stream reported an error.'} No purchase is sent while the feed is down. The scanner waits for the feed to return.`,
            });
        },
        onSubscribed: () => {
            connection_status = 'live';
            update({ connection_status: 'live' });
        },
        onStatus: (_symbol, status) => {
            connection_status = status;
            update({ connection_status: status });
            // A socket drop pauses buying but does not end the session. The
            // shared tick manager reconnects and trading continues on new ticks.
            if (!finished && state.running && status !== 'live') {
                update({
                    status_text:
                        status === 'disconnected'
                            ? 'Deriv connection lost. No purchase is sent. Waiting for the live feed to return; the session stays open.'
                            : state.status_text,
                });
            }
        },
    });

    active_session = {
        stop: () => {
            if (finished) return;
            requestStop('Stopped by the user. No new purchase was sent.');
        },
        pause: () => {
            if (finished || pause_requested) return;
            pause_requested = true;
            update({
                paused: true,
                phase: 'paused',
                status_text: 'Paused. No new purchase will be sent. Open contracts still settle normally.',
            });
        },
        resume: () => {
            if (finished || !pause_requested) return;
            pause_requested = false;
            update({ paused: false, phase: 'waiting_tick', status_text: 'Resumed. Waiting for the next live tick.' });
        },
        isRunning: () => !finished,
    };

    state = {
        ...emptyState(),
        running: true,
        phase: 'waiting_tick',
        status_text: `Starting on ${plan.market_name} (${ctx.is_demo ? 'DEMO' : 'REAL'} ${ctx.loginid}). Mode ${mode.toUpperCase()}. Waiting for the first live tick…`,
        config: plan,
        account: ctx.loginid,
        currency,
        is_demo: ctx.is_demo,
        symbol: plan.symbol,
        market_name: plan.market_name,
        current_rule,
        current_stake,
        max_concurrent_contracts: max_concurrent,
        started_at,
        total_payout: 0,
        connection_status,
    };
    emit();

    // One-time live balance refresh. It does not block the first tick.
    void fetchLiveBalance().then(live_balance => {
        if (!finished && live_balance !== null && Number.isFinite(live_balance)) {
            balance_estimate = round2(live_balance + open_contracts.size * 0);
        }
    });

    session_timer = setTimeout(() => {
        if (!finished) requestStop(`Trading session limit reached (${plan.session_minutes} minutes).`);
    }, plan.session_minutes * 60 * 1000);

    // Pre-arm the streaming proposal for the first possible trade.
    armProposalFor(current_rule, current_stake);
    return true;
};
