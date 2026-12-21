import { useSyncExternalStore } from 'react';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { notifyContractSettled } from '@/components/trade-celebration';
import { api_base } from '@/external/bot-skeleton';
import { loadXmlIntoBotBuilder } from '@/pages/bot-builder/load-xml-bot';
import { buyProposal, requestProposal } from '@/pages/trading-tools/trading-api';
import { buildDigitBotXml } from './analysis-utils';
import type { TSignal } from './signal-engine';
import {
    DEFAULT_SIGNAL_TRADE_SETTINGS,
    fetchLiveBalance,
    revalidateBeforeExecution,
    stakeForStep,
    type TSignalTradeSettings,
    type TValidatedSignalSettings,
    validateSignalTradeSettings,
    waitForContractSettlement,
} from './signal-execution';
import { recordSignalExecution, recordSignalOutcome } from './signal-performance';

const SETTINGS_KEY = 'davies-signal-trade-settings-v1';
const REAL_AUTH_KEY = 'davies-signal-real-authorization-v1';

export type TDirectTradePhase = 'idle' | 'preparing' | 'executing' | 'accepted' | 'settling' | 'settled' | 'stopping' | 'error';

export type TDirectTradeRecord = {
    contract_id: number;
    stake: number;
    payout: number | null;
    outcome: 'open' | 'won' | 'lost' | 'unknown';
    profit: number | null;
    step: number;
    started_at: number;
    settled_at: number | null;
    symbol: string;
    market_name: string;
    contract_type: string;
};

export type TDirectTradeSummary = {
    trades: number;
    wins: number;
    losses: number;
    total_profit: number;
    reason: string;
};

export type TDirectTradeDiagnostics = {
    signal_detected_at: number | null;
    proposal_requested_at: number | null;
    proposal_received_at: number | null;
    purchase_requested_at: number | null;
    purchase_confirmed_at: number | null;
    total_latency_ms: number | null;
    mode: 'fast' | 'balanced' | 'conservative';
};

export type TDirectTradeState = {
    running: boolean;
    phase: TDirectTradePhase;
    status_text: string;
    error: string;
    signal_id: string | null;
    market_name: string;
    symbol: string;
    contract_type: string;
    direction: string;
    account: string;
    currency: string;
    is_demo: boolean;
    active_contract_id: number | null;
    records: TDirectTradeRecord[];
    summary: TDirectTradeSummary | null;
    diagnostics: TDirectTradeDiagnostics | null;
};

export type TSignalTradeStoreState = {
    settings: TSignalTradeSettings;
    real_authorized_loginid: string;
    trade: TDirectTradeState;
    /** The signal whose expanded configuration panel is open. */
    config_signal: TSignal | null;
};

export type TDirectTradeContext = {
    loginid: string;
    currency: string;
    balance: number;
    is_demo: boolean;
    is_connected: boolean;
    is_logged_in: boolean;
    real_authorized: boolean;
};

const emptyTrade = (): TDirectTradeState => ({
    running: false,
    phase: 'idle',
    status_text: '',
    error: '',
    signal_id: null,
    market_name: '',
    symbol: '',
    contract_type: '',
    direction: '',
    account: '',
    currency: 'USD',
    is_demo: true,
    active_contract_id: null,
    records: [],
    summary: null,
    diagnostics: null,
});

const readSettings = (): TSignalTradeSettings => {
    try {
        const raw = window.localStorage.getItem(SETTINGS_KEY);
        if (!raw) return { ...DEFAULT_SIGNAL_TRADE_SETTINGS };
        const parsed = JSON.parse(raw) as Partial<TSignalTradeSettings>;
        return {
            ...DEFAULT_SIGNAL_TRADE_SETTINGS,
            ...parsed,
            stake: typeof parsed.stake === 'string' ? parsed.stake : DEFAULT_SIGNAL_TRADE_SETTINGS.stake,
            take_profit: typeof parsed.take_profit === 'string' ? parsed.take_profit : DEFAULT_SIGNAL_TRADE_SETTINGS.take_profit,
            stop_loss: typeof parsed.stop_loss === 'string' ? parsed.stop_loss : DEFAULT_SIGNAL_TRADE_SETTINGS.stop_loss,
            execution_speed:
                parsed.execution_speed === 'fast' || parsed.execution_speed === 'conservative'
                    ? parsed.execution_speed
                    : 'balanced',
            martingale_enabled: parsed.martingale_enabled === true,
            martingale_multiplier:
                typeof parsed.martingale_multiplier === 'string'
                    ? parsed.martingale_multiplier
                    : DEFAULT_SIGNAL_TRADE_SETTINGS.martingale_multiplier,
            martingale_max_progression:
                typeof parsed.martingale_max_progression === 'string'
                    ? parsed.martingale_max_progression
                    : DEFAULT_SIGNAL_TRADE_SETTINGS.martingale_max_progression,
            max_trades:
                typeof parsed.max_trades === 'string' ? parsed.max_trades : DEFAULT_SIGNAL_TRADE_SETTINGS.max_trades,
            max_consecutive_losses:
                typeof parsed.max_consecutive_losses === 'string'
                    ? parsed.max_consecutive_losses
                    : DEFAULT_SIGNAL_TRADE_SETTINGS.max_consecutive_losses,
            max_consecutive_wins:
                typeof parsed.max_consecutive_wins === 'string'
                    ? parsed.max_consecutive_wins
                    : DEFAULT_SIGNAL_TRADE_SETTINGS.max_consecutive_wins,
            continuous: parsed.continuous !== false,
            expiry_handling: parsed.expiry_handling === 'settle_open' ? 'settle_open' : 'stop_now',
        };
    } catch {
        return { ...DEFAULT_SIGNAL_TRADE_SETTINGS };
    }
};

const readRealAuthorized = (): string => {
    try {
        return window.sessionStorage.getItem(REAL_AUTH_KEY) ?? '';
    } catch {
        return '';
    }
};

let state: TSignalTradeStoreState = {
    settings: readSettings(),
    real_authorized_loginid: readRealAuthorized(),
    trade: emptyTrade(),
    config_signal: null,
};

const listeners = new Set<() => void>();

const emit = () => {
    listeners.forEach(listener => listener());
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

const getSnapshot = () => state;

const setState = (next: Partial<TSignalTradeStoreState>) => {
    state = { ...state, ...next };
    emit();
};

const updateTrade = (patch: Partial<TDirectTradeState>) => {
    setState({ trade: { ...state.trade, ...patch } });
};

/** Shared trading settings, persisted for the next signal execution. */
export const updateSignalTradeSettings = (patch: Partial<TSignalTradeSettings>) => {
    const settings = { ...state.settings, ...patch };
    try {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
        // Settings still apply for this session.
    }
    setState({ settings });
};

export const resetSignalTradeSettings = () => {
    try {
        window.localStorage.removeItem(SETTINGS_KEY);
    } catch {
        // Ignore storage errors.
    }
    setState({ settings: { ...DEFAULT_SIGNAL_TRADE_SETTINGS } });
};

/** Explicit real-money authorization. It lives in this browser session only. */
export const isRealAuthorized = (loginid: string) => !!loginid && state.real_authorized_loginid === loginid;

export const setRealAuthorized = (loginid: string, authorized: boolean) => {
    const next = authorized && loginid ? loginid : '';
    try {
        if (next) window.sessionStorage.setItem(REAL_AUTH_KEY, next);
        else window.sessionStorage.removeItem(REAL_AUTH_KEY);
    } catch {
        // Authorization still applies for this session.
    }
    setState({ real_authorized_loginid: next });
};

export const useSignalTradeStore = (): TSignalTradeStoreState => useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

/** Open the expanded trade configuration for a prediction card. */
export const openSignalConfig = (signal: TSignal) => {
    setState({ config_signal: signal });
};

export const closeSignalConfig = () => {
    setState({ config_signal: null });
};

let active_stop_ref: { current: boolean } | null = null;

export const stopSignalExecution = () => {
    if (!active_stop_ref) return;
    active_stop_ref.current = true;
    updateTrade({ phase: 'stopping', status_text: 'Stopping after the current contract settles…' });
};

/**
 * Execute a signal with the shared settings. All checks run before any
 * purchase: account, connection, stake limits, live balance, fresh signal
 * validity and the Deriv quote. The open contract always settles by Deriv rules.
 */
export const startSignalExecution = async (signal: TSignal, ctx: TDirectTradeContext): Promise<void> => {
    if (state.trade.running) {
        updateTrade({ error: 'A trade is already executing. Wait for it to finish or press Stop.' });
        return;
    }

    const settings = state.settings;
    const base_fields = {
        signal_id: signal.id,
        market_name: signal.market_name,
        symbol: signal.symbol,
        contract_type: signal.contract_type,
        direction: `${signal.direction}${signal.prediction !== null ? ` ${signal.prediction}` : ''}`,
        account: ctx.loginid,
        currency: ctx.currency,
        is_demo: ctx.is_demo,
        running: false,
        active_contract_id: null,
        records: [] as TDirectTradeRecord[],
        summary: null as TDirectTradeSummary | null,
        diagnostics: null as TDirectTradeDiagnostics | null,
        status_text: '',
    };

    const reject = (message: string) => {
        updateTrade({ ...base_fields, phase: 'error', error: message });
    };

    const checked = validateSignalTradeSettings(settings, ctx.balance);
    if (!checked.ok) {
        reject(checked.errors.join(' '));
        return;
    }
    if (!ctx.is_connected || !api_base.api) {
        reject('Deriv is not connected. No trade was sent. Check the connection and try again.');
        return;
    }
    if (!ctx.is_logged_in || !ctx.loginid) {
        reject('No Deriv account is signed in. Log in to a Deriv account before you trade. No trade was sent.');
        return;
    }
    if (!ctx.is_demo && !ctx.real_authorized) {
        reject(
            'This is a REAL account. Open Trading settings and tick "Authorize REAL trading" before you execute a signal. No trade was sent.'
        );
        return;
    }
    if (signal.status !== 'active' || signal.expires_at <= Date.now()) {
        reject('The signal is expired or no longer live. No trade was sent. Wait for a fresh signal.');
        return;
    }

    const config: TValidatedSignalSettings = checked.value;
    const stop_ref = { current: false };
    active_stop_ref = stop_ref;

    updateTrade({
        ...base_fields,
        running: true,
        phase: 'preparing',
        error: '',
        status_text: 'Loading the signal bot into the existing Bot Builder…',
    });

    let failure_message = '';
    let trades = 0;
    let wins = 0;
    let losses = 0;
    let consecutive_losses = 0;
    let consecutive_wins = 0;
    let total_profit = 0;
    let step = 0;
    let stop_reason = 'Trade run finished.';
    const xml = buildDigitBotXml({
        symbol: signal.symbol,
        market: signal.market,
        submarket: signal.submarket,
        contract_type: signal.contract_type,
        prediction: signal.prediction ?? 0,
        stake: config.stake,
        duration: signal.duration_ticks,
        duration_unit: 't',
        currency: ctx.currency,
    });

    try {
        const loaded = await loadXmlIntoBotBuilder({
            xml,
            file_name: `Signal ${signal.symbol} ${signal.contract_type}.xml`,
            display_name: `Signal ${signal.symbol} ${signal.contract_type}`,
        });
        if (!loaded.ok) {
            failure_message = `The Bot Builder could not load this configuration: ${loaded.error} No trade was sent.`;
            return;
        }

        let current_stake = stakeForStep(config, 0);
        const instrument_base = {
            symbol: signal.symbol,
            contract_type: signal.contract_type,
            duration: String(signal.duration_ticks),
            duration_unit: 't' as const,
            prediction: signal.prediction !== null ? String(signal.prediction) : '0',
        };

        while (!stop_ref.current) {
            if (!config.continuous && trades >= 1) {
                stop_reason = 'One trade completed. Continuous execution is off.';
                break;
            }
            if (trades >= config.max_trades) {
                stop_reason = `Configured number of trades reached (${config.max_trades}).`;
                break;
            }
            if (config.take_profit !== null && total_profit >= config.take_profit) {
                stop_reason = `Take profit reached (${total_profit.toFixed(2)} ${ctx.currency}).`;
                break;
            }
            if (config.stop_loss !== null && total_profit <= -config.stop_loss) {
                stop_reason = `Stop loss reached (${total_profit.toFixed(2)} ${ctx.currency}).`;
                break;
            }

            const mode = config.execution_speed;
            const signal_detected_at = Date.now();
            // FAST skips repeated revalidation after the first validated entry to cut delay.
            // BALANCED revalidates every trade. CONSERVATIVE requires two fresh validations.
            if (trades === 0 || mode !== 'fast') {
                updateTrade({ phase: 'executing', status_text: 'Revalidating the signal with fresh Deriv ticks…' });
                const revalidated = await revalidateBeforeExecution(signal);
                if (!revalidated.ok) {
                    failure_message = revalidated.reason;
                    stop_reason = revalidated.reason;
                    break;
                }
            }
            if (mode === 'conservative') {
                await new Promise(resolve => setTimeout(resolve, 250));
                const second_check = await revalidateBeforeExecution(signal);
                if (!second_check.ok) {
                    failure_message = second_check.reason;
                    stop_reason = second_check.reason;
                    break;
                }
            }
            if (stop_ref.current) break;

            const live_balance = await fetchLiveBalance();
            const available = live_balance !== null ? live_balance : ctx.balance;
            if (!Number.isFinite(available) || available <= 0) {
                failure_message = 'The account balance is not available. No trade was sent.';
                stop_reason = failure_message;
                break;
            }
            if (current_stake > available) {
                failure_message = `The stake ${current_stake.toFixed(2)} ${ctx.currency} is more than the available balance ${available.toFixed(2)} ${ctx.currency}.`;
                stop_reason = failure_message;
                break;
            }
            if (current_stake > config.max_potential_stake) {
                failure_message = 'The next stake is more than the configured maximum potential stake.';
                stop_reason = failure_message;
                break;
            }

            const diagnostics: TDirectTradeDiagnostics = {
                signal_detected_at,
                proposal_requested_at: null,
                proposal_received_at: null,
                purchase_requested_at: null,
                purchase_confirmed_at: null,
                total_latency_ms: null,
                mode,
            };
            updateTrade({ status_text: 'Requesting the live Deriv quote…', diagnostics: { ...diagnostics } });
            diagnostics.proposal_requested_at = Date.now();
            const quote = await requestProposal(
                { ...instrument_base, stake: String(current_stake) },
                ctx.currency
            );
            diagnostics.proposal_received_at = Date.now();
            updateTrade({ diagnostics: { ...diagnostics } });
            if (!quote.ok) {
                failure_message = `Deriv rejected the quote: ${quote.error}`;
                stop_reason = failure_message;
                break;
            }
            if (stop_ref.current) break;

            updateTrade({
                status_text: `Submitting the ${ctx.is_demo ? 'DEMO' : 'REAL'} purchase to Deriv…`,
                diagnostics: { ...diagnostics },
            });
            diagnostics.purchase_requested_at = Date.now();
            const bought = await buyProposal(quote.proposal, {
                account: ctx.loginid,
                currency: ctx.currency,
                source: 'signal-trader',
                symbol: signal.symbol,
                contract_type: signal.contract_type,
            });
            diagnostics.purchase_confirmed_at = Date.now();
            diagnostics.total_latency_ms = diagnostics.purchase_confirmed_at - signal_detected_at;
            updateTrade({ diagnostics: { ...diagnostics } });
            if (!bought.ok) {
                failure_message = `Deriv rejected the purchase: ${bought.error}`;
                stop_reason = failure_message;
                break;
            }

            trades += 1;
            const contract_id = bought.purchase.contract_id;
            const record: TDirectTradeRecord = {
                contract_id,
                stake: bought.purchase.buy_price,
                payout: bought.purchase.payout ?? null,
                outcome: 'open',
                profit: null,
                step,
                started_at: Date.now(),
                settled_at: null,
                symbol: signal.symbol,
                market_name: signal.market_name,
                contract_type: signal.contract_type,
            };
            updateTrade({
                phase: 'settling',
                active_contract_id: contract_id,
                status_text: `Trade accepted. Contract ${contract_id} bought. Waiting for Deriv to settle…`,
                records: [record, ...state.trade.records],
            });
            recordSignalExecution({
                id: signal.id,
                symbol: signal.symbol,
                market_name: signal.market_name,
                contract_type: signal.contract_type,
                strength: signal.strength,
                direction: signal.direction,
                generated_at: signal.generated_at,
                account: ctx.loginid,
                currency: ctx.currency,
                contract_id,
                stake: bought.purchase.buy_price,
            });
            botNotification(
                `Contract ${contract_id} bought on ${ctx.is_demo ? 'DEMO' : 'REAL'} account for ${bought.purchase.buy_price.toFixed(2)} ${ctx.currency}.`,
                undefined,
                { type: 'success', autoClose: 5000 }
            );

            const settled = await waitForContractSettlement(contract_id, ctx.loginid);
            if (!settled.ok) {
                updateTrade({
                    records: state.trade.records.map(item =>
                        item.contract_id === contract_id ? { ...item, outcome: 'unknown', settled_at: Date.now() } : item
                    ),
                });
                recordSignalOutcome(contract_id, 'unknown', null);
                failure_message = settled.error;
                stop_reason = settled.error;
                break;
            }
            const result = settled.settlement;
            const profit = result.profit ?? 0;
            total_profit = Math.round((total_profit + profit + Number.EPSILON) * 100) / 100;
            updateTrade({
                active_contract_id: null,
                records: state.trade.records.map(item =>
                    item.contract_id === contract_id
                        ? { ...item, outcome: result.outcome, profit: result.profit, settled_at: Date.now() }
                        : item
                ),
            });
            recordSignalOutcome(contract_id, result.outcome, result.profit);
            if (result.outcome === 'won' || result.outcome === 'lost') {
                notifyContractSettled({
                    contract_id,
                    outcome: result.outcome,
                    profit: result.profit ?? 0,
                    currency: ctx.currency,
                    market_name: signal.market_name,
                    symbol: signal.symbol,
                    rule_label: signal.contract_type,
                    source: 'signal-scanner',
                });
            }

            if (result.outcome === 'won') {
                wins += 1;
                consecutive_wins += 1;
                consecutive_losses = 0;
            } else if (result.outcome === 'lost') {
                losses += 1;
                consecutive_losses += 1;
                consecutive_wins = 0;
            } else {
                stop_reason = 'The contract closed with a status that is not a win or loss. Trading stopped.';
                break;
            }

            if (consecutive_wins >= config.max_consecutive_wins) {
                stop_reason = `Maximum consecutive wins reached (${config.max_consecutive_wins}).`;
                break;
            }
            if (consecutive_losses >= config.max_consecutive_losses) {
                stop_reason = `Maximum consecutive losses reached (${config.max_consecutive_losses}).`;
                break;
            }
            if (config.take_profit !== null && total_profit >= config.take_profit) {
                stop_reason = `Take profit reached (${total_profit.toFixed(2)} ${ctx.currency}).`;
                break;
            }
            if (config.stop_loss !== null && total_profit <= -config.stop_loss) {
                stop_reason = `Stop loss reached (${total_profit.toFixed(2)} ${ctx.currency}).`;
                break;
            }
            if (stop_ref.current) {
                stop_reason = 'Stopped by the user after the open contract settled.';
                break;
            }

            if (result.outcome === 'lost' && config.martingale_enabled) {
                step += 1;
                if (step > config.martingale_max_progression) {
                    stop_reason = `Maximum martingale progression reached (${config.martingale_max_progression} steps).`;
                    break;
                }
                current_stake = stakeForStep(config, step);
            } else if (result.outcome === 'won') {
                step = 0;
                current_stake = stakeForStep(config, 0);
            }

            if (!config.continuous) {
                stop_reason = 'One trade completed. Continuous execution is off.';
                break;
            }
        }

        if (stop_ref.current) stop_reason = 'Stopped by the user. The open contract was allowed to settle.';
    } catch (error) {
        failure_message = (error as Error)?.message || 'The trade execution failed.';
        stop_reason = failure_message;
    } finally {
        active_stop_ref = null;
        updateTrade({
            running: false,
            active_contract_id: null,
            status_text: '',
            error: failure_message,
            phase: failure_message ? 'error' : 'settled',
            summary: { trades, wins, losses, total_profit, reason: stop_reason },
        });
    }
};
