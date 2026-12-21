import { useSyncExternalStore } from 'react';
import { notifyContractSettled } from '@/components/trade-celebration';
import { api_base } from '@/external/bot-skeleton';
import { buyProposal, requestProposal } from '@/pages/trading-tools/trading-api';
import { subscribeToLiveTicks } from '@/utils/live-ticks';
import { fetchSupportedContractTypesOrNull } from './analysis-api';
import { fetchLiveBalance, waitForContractSettlement } from './signal-execution';

/**
 * Digit Scanner automation engine.
 *
 * It executes the selected market and OVER/UNDER rule on the next live tick.
 * After losses it applies the configured recovery rule and martingale stake,
 * and it stops when any configured limit is reached. All values use the
 * active Deriv account currency. Account, currency, stake, exposure and real
 * account authorization are checked before every purchase.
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
    signal_detected_at: number | null;
    proposal_requested_at: number | null;
    proposal_received_at: number | null;
    purchase_requested_at: number | null;
    purchase_confirmed_at: number | null;
    total_latency_ms: number | null;
    mode: TScannerSpeed;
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

export type TValidatedScannerConfig = Omit<TScannerTraderConfig, 'initial' | 'recovery'> & {
    initial: TScannerRule;
    recovery: TScannerRule | null;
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

let stop_requested = false;
let pause_requested = false;
let stop_waiters: (() => void) | null = null;

export const pauseScannerTrading = () => {
    if (!state.running || state.paused) return;
    pause_requested = true;
    update({
        paused: true,
        phase: 'paused',
        status_text: 'Paused. No new purchase will be sent. An open contract still settles normally.',
    });
};

export const resumeScannerTrading = () => {
    if (!state.running || !state.paused) return;
    pause_requested = false;
    update({ paused: false, phase: 'waiting_tick', status_text: 'Resumed. Waiting for the next live tick.' });
};

/** STOP TRADE immediately blocks new purchases. An open contract is allowed to settle safely. */
export const stopScannerTrading = () => {
    stop_requested = true;
    pause_requested = false;
    // Wake a waiting loop immediately so no new tick can trigger a purchase.
    stop_waiters?.();
    if (state.running) {
        update({
            paused: false,
            phase: state.active_contract_id ? 'settling' : 'stopped',
            status_text: state.active_contract_id
                ? 'Stopping. No new purchase will be sent. Waiting for the open contract to settle.'
                : 'Stopping. No new purchase will be sent.',
        });
    }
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

type TTickWaiter = {
    resolve: (tick: { price: number; time: number; received_at: number }) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
};

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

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
    stop_requested = false;
    pause_requested = false;
    const started_at = Date.now();
    let connection_status = 'connecting';
    let last_tick: { price: number; time: number; received_at: number } | null = null;
    let seen_epoch: number | null = null;
    let tick_sequence = 0;
    const waiters: TTickWaiter[] = [];

    const wakeWaiters = (error?: Error) => {
        while (waiters.length) {
            const waiter = waiters.shift() as TTickWaiter;
            clearTimeout(waiter.timer);
            if (error) waiter.reject(error);
            else waiter.resolve(last_tick as { price: number; time: number; received_at: number });
        }
    };
    stop_waiters = () => wakeWaiters(new Error('Stopped by the user.'));

    const cleanup = subscribeToLiveTicks([plan.symbol], {
        onTick: tick => {
            // Duplicate ticks never count. FAST deliberately skips the first,
            // third, fifth ... unique tick and uses the following tick.
            const epoch = Number(tick.epoch);
            if (Number.isFinite(epoch)) {
                if (seen_epoch === epoch) return;
                seen_epoch = epoch;
            }
            tick_sequence += 1;
            if (plan.execution_speed === 'fast' && tick_sequence % 2 === 1) return;
            last_tick = { price: tick.price, time: tick.time, received_at: Date.now() };
            const waiting = waiters.splice(0, waiters.length);
            waiting.forEach(waiter => {
                clearTimeout(waiter.timer);
                waiter.resolve(last_tick as { price: number; time: number; received_at: number });
            });
        },
        onError: (_symbol, message) => {
            connection_status = 'error';
            update({ connection_status: 'error' });
            if (waiters.length) wakeWaiters(new Error(message || 'The live tick stream reported an error.'));
        },
        onSubscribed: () => {
            connection_status = 'live';
            update({ connection_status: 'live' });
        },
        onStatus: (_symbol, status) => {
            connection_status = status;
            update({ connection_status: status });
            if (status === 'disconnected' && state.running) {
                wakeWaiters(new Error('The WebSocket connection was lost. Trading stopped safely.'));
            }
        },
    });

    const waitForTick = (timeout_ms: number, after_received_at: number | null): Promise<{ price: number; time: number; received_at: number }> => {
        if (last_tick && (after_received_at === null || last_tick.received_at > after_received_at)) {
            return Promise.resolve(last_tick);
        }
        return new Promise((resolve, reject) => {
            const waiter: TTickWaiter = {
                resolve: tick => {
                    if (tick.received_at <= (after_received_at ?? 0)) {
                        // That tick arrived before we started waiting; wait for the next one.
                        const next = {
                            resolve: resolve,
                            reject,
                            timer: setTimeout(() => reject(new Error('No live tick arrived within 30 seconds. Trading stopped safely.')), timeout_ms),
                        };
                        waiters.push(next);
                        return;
                    }
                    resolve(tick);
                },
                reject,
                timer: setTimeout(() => {
                    const index = waiters.indexOf(waiter);
                    if (index >= 0) waiters.splice(index, 1);
                    reject(new Error('No live tick arrived within 30 seconds. Trading stopped safely.'));
                }, timeout_ms),
            };
            waiters.push(waiter);
        });
    };

    let trades = 0;
    let wins = 0;
    let losses = 0;
    let consecutive_losses = 0;
    let step = 0;
    let total_stake = 0;
    let total_payout = 0;
    let profit = 0;
    let stop_reason = '';
    let error_message = '';
    const diagnostics_history: TScannerDiagnostics[] = [];
    const records: TScannerTradeRecord[] = [];
    let current_rule: TScannerRule = plan.initial;
    let current_stake = plan.stake;

    state = {
        ...emptyState(),
        running: true,
        phase: 'waiting_tick',
        status_text: `Starting on ${plan.market_name} (${ctx.is_demo ? 'DEMO' : 'REAL'} ${ctx.loginid}). Waiting for the first live tick…`,
        config: plan,
        account: ctx.loginid,
        currency,
        is_demo: ctx.is_demo,
        symbol: plan.symbol,
        market_name: plan.market_name,
        current_rule,
        current_stake,
        started_at,
        total_payout: 0,
        connection_status,
    };
    emit();

    try {
        // The session loop ends only through an explicit stop reason below.
        // eslint-disable-next-line no-constant-condition
        while (true) {
            if (stop_requested) {
                stop_reason = 'Stopped by the user. No new purchase was sent.';
                break;
            }
            while (pause_requested && !stop_requested) {
                await delay(200);
            }
            if (stop_requested) {
                stop_reason = 'Stopped by the user. No new purchase was sent.';
                break;
            }
            const elapsed_ms = Date.now() - started_at;
            if (trades >= plan.max_trades) {
                stop_reason = `Maximum number of trades reached (${plan.max_trades}).`;
                break;
            }
            if (elapsed_ms >= plan.session_minutes * 60 * 1000) {
                stop_reason = `Trading session limit reached (${plan.session_minutes} minutes).`;
                break;
            }
            if (plan.take_profit > 0 && profit >= plan.take_profit) {
                stop_reason = `Take profit reached (${profit.toFixed(2)} ${currency}).`;
                break;
            }
            if (plan.stop_loss > 0 && profit <= -plan.stop_loss) {
                stop_reason = `Stop loss reached (${profit.toFixed(2)} ${currency}).`;
                break;
            }
            if (consecutive_losses >= plan.max_consecutive_losses) {
                stop_reason = `Maximum consecutive losses reached (${plan.max_consecutive_losses}).`;
                break;
            }
            if (step > plan.max_recovery_steps) {
                stop_reason = `Maximum recovery steps reached (${plan.max_recovery_steps}).`;
                break;
            }
            if (total_stake + current_stake > plan.max_total_exposure + 1e-9) {
                stop_reason = `Maximum total exposure reached (${plan.max_total_exposure.toFixed(2)} ${currency}).`;
                break;
            }
            if (current_stake > plan.max_stake) {
                stop_reason = `Next stake ${current_stake.toFixed(2)} ${currency} is above the maximum stake ${plan.max_stake.toFixed(2)} ${currency}.`;
                break;
            }

            current_rule = step >= plan.recovery_after_losses && plan.recovery ? plan.recovery : plan.initial;
            current_stake = round2(plan.stake * plan.martingale_multiplier ** step);
            update({
                phase: 'waiting_tick',
                status_text: `Waiting for the next live tick on ${plan.market_name}. Next trade: ${ruleLabel(current_rule)} · stake ${current_stake.toFixed(2)} ${currency}.`,
                current_rule,
                current_stake,
                step,
                consecutive_losses,
            });

            // Entry condition: the next real tick from the live subscription.
            try {
                // Wait for a tick that arrives after the previous trade, not a stale one.
                await waitForTick(30000, last_tick ? (last_tick as { received_at: number }).received_at : null);
            } catch (tick_error) {
                if (stop_requested) {
                    stop_reason = 'Stopped by the user. No new purchase was sent.';
                    break;
                }
                error_message = (tick_error as Error)?.message || 'The live tick stream stopped. Trading stopped safely.';
                stop_reason = error_message;
                break;
            }
            const signal_detected_at = Date.now();
            if (stop_requested) {
                stop_reason = 'Stopped by the user before a purchase was sent.';
                break;
            }
            while (pause_requested && !stop_requested) {
                await delay(200);
            }
            if (stop_requested) {
                stop_reason = 'Stopped by the user before a purchase was sent.';
                break;
            }

            update({ phase: 'validating', status_text: 'Checking account, currency, balance, stake and risk limits…' });
            const live_account_currency = readAccountCurrency();
            if (live_account_currency && live_account_currency !== currency) {
                error_message = `Currency mismatch: the active Deriv account uses ${live_account_currency}, not ${currency}. No trade was sent.`;
                stop_reason = error_message;
                break;
            }
            if (connection_status === 'disconnected') {
                error_message = 'The WebSocket connection was lost. No trade was sent.';
                stop_reason = error_message;
                break;
            }
            if (stop_requested) {
                stop_reason = 'Stopped by the user before a purchase was sent.';
                break;
            }
            const live_balance = await fetchLiveBalance();
            if (live_balance !== null && current_stake > live_balance) {
                error_message = `The stake ${current_stake.toFixed(2)} ${currency} is more than the available balance ${live_balance.toFixed(2)} ${currency}. No trade was sent.`;
                stop_reason = error_message;
                break;
            }
            if (stop_requested) {
                stop_reason = 'Stopped by the user before a purchase was sent.';
                break;
            }

            const diagnostics: TScannerDiagnostics = {
                signal_detected_at,
                proposal_requested_at: null,
                proposal_received_at: null,
                purchase_requested_at: null,
                purchase_confirmed_at: null,
                total_latency_ms: null,
                mode: plan.execution_speed,
            };

            update({ phase: 'quoting', status_text: `Requesting a live quote for ${ruleLabel(current_rule)}…`, diagnostics });
            diagnostics.proposal_requested_at = Date.now();
            const quote = await requestProposal(
                {
                    symbol: plan.symbol,
                    contract_type: ruleContract(current_rule),
                    duration: String(plan.duration_ticks),
                    duration_unit: 't',
                    prediction: String(current_rule.barrier),
                    stake: String(current_stake),
                },
                currency
            );
            diagnostics.proposal_received_at = Date.now();
            if (!quote.ok) {
                error_message = `Deriv rejected the quote: ${quote.error} No trade was sent.`;
                stop_reason = error_message;
                diagnostics_history.push({ ...diagnostics });
                update({ diagnostics: { ...diagnostics }, diagnostics_history: [...diagnostics_history] });
                break;
            }
            if (quote.proposal.ask_price > plan.max_stake + 1e-9) {
                error_message = `Deriv quoted ${quote.proposal.ask_price} ${currency}, above the maximum stake. No trade was sent.`;
                stop_reason = error_message;
                diagnostics_history.push({ ...diagnostics });
                update({ diagnostics: { ...diagnostics }, diagnostics_history: [...diagnostics_history] });
                break;
            }
            if (stop_requested) {
                stop_reason = 'Stopped by the user before a purchase was sent.';
                diagnostics_history.push({ ...diagnostics });
                update({ diagnostics: { ...diagnostics }, diagnostics_history: [...diagnostics_history] });
                break;
            }

            update({ phase: 'purchasing', status_text: `Submitting the ${ctx.is_demo ? 'DEMO' : 'REAL'} purchase for ${ruleLabel(current_rule)}…`, diagnostics });
            diagnostics.purchase_requested_at = Date.now();
            const bought = await buyProposal(
                { id: quote.proposal.id, ask_price: quote.proposal.ask_price },
                {
                    account: ctx.loginid,
                    currency,
                    source: 'signal-trader',
                    symbol: plan.symbol,
                    contract_type: ruleContract(current_rule),
                }
            );
            diagnostics.purchase_confirmed_at = Date.now();
            diagnostics.total_latency_ms = diagnostics.purchase_confirmed_at - signal_detected_at;
            if (!bought.ok) {
                error_message = `Deriv rejected the purchase: ${bought.error}`;
                stop_reason = error_message;
                diagnostics_history.push({ ...diagnostics });
                update({ diagnostics: { ...diagnostics }, diagnostics_history: [...diagnostics_history] });
                break;
            }

            trades += 1;
            const contract_id = bought.purchase.contract_id;
            const stake_paid = bought.purchase.buy_price;
            total_stake = round2(total_stake + stake_paid);
            const record: TScannerTradeRecord = {
                contract_id,
                rule_label: ruleLabel(current_rule),
                stake: stake_paid,
                payout: bought.purchase.payout ?? null,
                outcome: 'open',
                profit: null,
                step,
                started_at: Date.now(),
                settled_at: null,
            };
            records.unshift(record);
            diagnostics_history.push({ ...diagnostics });
            update({
                phase: 'settling',
                active_contract_id: contract_id,
                trades,
                total_stake,
                diagnostics: { ...diagnostics },
                diagnostics_history: [...diagnostics_history],
                records: [...records],
                status_text: `Contract ${contract_id} bought for ${stake_paid.toFixed(2)} ${currency}. Waiting for Deriv to settle…`,
            });

            const settled = await waitForContractSettlement(contract_id, ctx.loginid);
            if (!settled.ok) {
                error_message = settled.error;
                stop_reason = settled.error;
                record.outcome = 'unknown';
                record.settled_at = Date.now();
                update({ active_contract_id: null, records: [...records], status_text: settled.error });
                break;
            }
            const result = settled.settlement;
            const contract_profit = result.profit ?? 0;
            const payout = result.payout ?? record.payout ?? 0;
            record.outcome = result.outcome;
            record.profit = result.profit;
            record.payout = payout;
            record.settled_at = Date.now();
            profit = round2(profit + contract_profit);
            total_payout = round2(total_payout + payout);

            if (result.outcome === 'won') {
                wins += 1;
                consecutive_losses = 0;
                step = 0;
            } else if (result.outcome === 'lost') {
                losses += 1;
                consecutive_losses += 1;
                step += 1;
            }
            if (result.outcome === 'won' || result.outcome === 'lost') {
                // Celebrate only after Deriv confirms the real, settled result.
                notifyContractSettled({
                    contract_id,
                    outcome: result.outcome,
                    profit: result.profit ?? 0,
                    currency,
                    market_name: plan.market_name,
                    symbol: plan.symbol,
                    rule_label: record.rule_label,
                    source: 'digit-scanner',
                });
            }
            if (result.outcome !== 'won' && result.outcome !== 'lost') {
                stop_reason = `Contract ${contract_id} closed with status "${result.status}". That is not a win or a loss, so trading stopped safely.`;
                update({
                    active_contract_id: null,
                    wins,
                    losses,
                    profit,
                    total_payout,
                    records: [...records],
                });
                break;
            }

            update({
                active_contract_id: null,
                wins,
                losses,
                profit,
                total_payout,
                consecutive_losses,
                step,
                records: [...records],
                status_text:
                    result.outcome === 'won'
                        ? `Contract ${contract_id} won. Profit/loss is now ${profit.toFixed(2)} ${currency}.`
                        : `Contract ${contract_id} lost. Profit/loss is now ${profit.toFixed(2)} ${currency}.`,
            });

            if (plan.take_profit > 0 && profit >= plan.take_profit) {
                stop_reason = `Take profit reached (${profit.toFixed(2)} ${currency}).`;
                break;
            }
            if (plan.stop_loss > 0 && profit <= -plan.stop_loss) {
                stop_reason = `Stop loss reached (${profit.toFixed(2)} ${currency}).`;
                break;
            }
            if (consecutive_losses >= plan.max_consecutive_losses) {
                stop_reason = `Maximum consecutive losses reached (${plan.max_consecutive_losses}).`;
                break;
            }
            if (step > plan.max_recovery_steps) {
                stop_reason = `Maximum recovery steps reached (${plan.max_recovery_steps}).`;
                break;
            }
            if (stop_requested) {
                stop_reason = 'Stopped by the user after the open contract settled. No new purchase was sent.';
                break;
            }
        }
        if (stop_requested && !stop_reason) {
            stop_reason = 'Stopped by the user. The open contract was allowed to settle. No new purchase was sent.';
        }
    } catch (unexpected) {
        error_message = (unexpected as Error)?.message || 'The automated trade session failed.';
        stop_reason = error_message;
    } finally {
        wakeWaiters(new Error('Trading session ended.'));
        cleanup();
        stop_waiters = null;
        stop_requested = false;
        pause_requested = false;
        update({
            running: false,
            paused: false,
            phase: error_message ? 'error' : 'stopped',
            active_contract_id: null,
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
            records: [...records],
            diagnostics_history: [...diagnostics_history],
            ended_at: Date.now(),
            connection_status,
        });
    }
    return true;
};
