/**
 * K-FORCE autonomous trade executor.
 *
 * Signal source : the real Bot Builder. K-FORCE starts its Run Bot process and
 *                 listens to the signals its purchase blocks emit.
 * Execution     : K-FORCE only. While a session is active the Bot Builder
 *                 purchase path is disabled (see kforce-bridge.ts).
 *
 * Every qualifying signal is checked against the selected contract type and
 * its digit rule, then against the session risk limits. A confirmed signal is
 * bought at once through the shared Deriv connection, with a prepared proposal
 * when one is fresh. K-FORCE never waits for an earlier contract to settle
 * before it buys (the risk limits decide how many contracts may be open).
 *
 * Safety:
 *  - unique signal ids, duplicate signals blocked
 *  - one proposal id is bought once
 *  - a signal that is too old is not sent
 *  - an unknown purchase outcome is never retried; the account is checked
 *  - STOP blocks all new purchases and restores the Bot Builder controls
 */
import { api_base } from '@/external/bot-skeleton';
import { MAX_PREPARED_AGE_MS, ProposalStream } from '@/pages/analysis-centre/proposal-stream';
import {
    buyProposal,
    requestProposal,
    type TProposalResult,
    type TPurchase,
    type TPurchaseResult,
} from '@/pages/trading-tools/trading-api';
import type { TInstrument } from '@/pages/trading-tools/trading-tools-utils';
import { subscribeToLiveTicks, type TLiveTick } from '@/utils/live-ticks';
import { beginKforceExclusive, endKforceExclusive, subscribeKforceSignals } from './kforce-bridge';
import type { TKforceBuilderHandle } from './kforce-builder';
import {
    contractDisplayLabel,
    contractNeedsBarrier,
    evaluateKforceSignal,
    extractLastDigit,
    isSupportedDigitContract,
    normaliseContractType,
    normalisePipDecimals,
} from './kforce-filter';
import { reconcileUnknownPurchase, type TKforceReconcileMatch, type TKforceReconcileQuery } from './kforce-reconcile';
import {
    DEFAULT_KFORCE_SETTINGS,
    emptyKforceStats,
    type TKforceAccount,
    type TKforceBuilderStatus,
    type TKforceBuilderStrategy,
    type TKforceEngineEvent,
    type TKforceEngineSnapshot,
    type TKforceEngineStatus,
    type TKforceLatencySummary,
    type TKforcePurchaseRecord,
    type TKforceSettings,
    type TKforceSignal,
    type TKforceSignalRecord,
    type TKforceStats,
    type TKforceTick,
} from './kforce-types';
import { watchKforceContract, type TKforceContractEvent } from './kforce-watch';

export type TKforceProposalPrep = {
    arm: (instrument: TInstrument, currency: string) => void;
    getFresh: (max_age_ms?: number) => { proposal: { id: string; ask_price: number; payout: number }; age_ms: number } | null;
    consume: (id: string) => void;
    disarm: () => void;
};

export type TKforceEngineDeps = {
    subscribeTicks: typeof subscribeToLiveTicks;
    requestProposal: typeof requestProposal;
    buyProposal: typeof buyProposal;
    watchContract: (contract_id: number, on_event: (event: TKforceContractEvent) => void, timeout_ms?: number) => () => void;
    createProposalPrep: () => TKforceProposalPrep;
    reconcile: (query: TKforceReconcileQuery) => Promise<TKforceReconcileMatch[]>;
    beginExclusive: () => string;
    endExclusive: () => void;
    getApi: () => unknown;
    getPipDecimals: (symbol: string) => unknown;
    now: () => number;
    perfNow: () => number;
};

const defaultDeps: TKforceEngineDeps = {
    subscribeTicks: subscribeToLiveTicks,
    requestProposal,
    buyProposal,
    watchContract: watchKforceContract,
    createProposalPrep: () => new ProposalStream() as unknown as TKforceProposalPrep,
    reconcile: reconcileUnknownPurchase,
    beginExclusive: beginKforceExclusive,
    endExclusive: endKforceExclusive,
    getApi: () => api_base.api,
    getPipDecimals: (symbol: string) => {
        try {
            return (api_base as unknown as { pip_sizes?: Record<string, number> }).pip_sizes?.[symbol];
        } catch {
            return undefined;
        }
    },
    now: () => Date.now(),
    perfNow: () =>
        typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now(),
};

export const KFORCE_TICK_LOOKUP_TIMEOUT_MS = 1500;
/** A tick subscription error is only logged when it lasts longer than this. */
export const KFORCE_MARKET_DATA_GRACE_MS = 3000;
export const KFORCE_SIGNAL_MAX_AGE_MS = 2000;
export const KFORCE_MIN_DISPATCH_INTERVAL_MS = 250;
export const KFORCE_PROPOSAL_TIMEOUT_MS = 6000;
export const KFORCE_BUY_TIMEOUT_MS = 7000;
export const KFORCE_WATCH_TIMEOUT_MS = 180000;
export const KFORCE_PREPARED_PROPOSAL_MAX_AGE_MS = MAX_PREPARED_AGE_MS;
const RETRYABLE_QUOTE_ERRORS = new Set(['PriceMoved', 'InvalidContractProposal', 'ContractBuyValidationError']);
const BOT_BUILDER_STOPPED_REASON =
    'The Bot Builder analysis stopped. K-FORCE stopped with it. No new purchases will be sent.';

const round2 = (value: number): number => Math.round(value * 100) / 100;

export const summariseKforceLatency = (values: number[]): TKforceLatencySummary => {
    const sorted = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b);
    if (!sorted.length) return { samples: 0, average_ms: null, median_ms: null, p95_ms: null };
    const percentile = (fraction: number) => {
        const position = (sorted.length - 1) * fraction;
        const base = Math.floor(position);
        const rest = position - base;
        const next = sorted[Math.min(sorted.length - 1, base + 1)];
        return sorted[base] + (next - sorted[base]) * rest;
    };
    return {
        samples: sorted.length,
        average_ms: round2(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
        median_ms: round2(percentile(0.5)),
        p95_ms: round2(percentile(0.95)),
    };
};

const emptySnapshot = (): TKforceEngineSnapshot => ({
    status: 'idle',
    stop_reason: null,
    session_id: null,
    started_at: null,
    stopped_at: null,
    shadow: true,
    settings: { ...DEFAULT_KFORCE_SETTINGS },
    builder: { mounted: false, analysis_running: false, engine_ready: false },
    strategy: null,
    account: null,
    balance: 0,
    pip_decimals: 2,
    tick_status: 'idle',
    last_tick: null,
    ticks: [],
    signals: [],
    purchases: [],
    events: [],
    stats: emptyKforceStats(),
    decision: 'K-FORCE is idle. Start it to run the Bot Builder analysis as the signal source.',
    last_error: null,
});

const sanitiseNumber = (value: unknown, fallback: number): number => {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
};

export const sanitiseKforceSettings = (input: Partial<TKforceSettings> | null | undefined): TKforceSettings => {
    const raw = input ?? {};
    return {
        shadow: raw.shadow !== false,
        selected_contract_type: normaliseContractType(raw.selected_contract_type),
        max_stake: sanitiseNumber(raw.max_stake, DEFAULT_KFORCE_SETTINGS.max_stake),
        max_open_contracts: Math.max(1, Math.floor(sanitiseNumber(raw.max_open_contracts, DEFAULT_KFORCE_SETTINGS.max_open_contracts))),
        max_exposure: Math.max(0, sanitiseNumber(raw.max_exposure, DEFAULT_KFORCE_SETTINGS.max_exposure)),
        stop_loss: Math.max(0, sanitiseNumber(raw.stop_loss, DEFAULT_KFORCE_SETTINGS.stop_loss)),
        take_profit: Math.max(0, sanitiseNumber(raw.take_profit, DEFAULT_KFORCE_SETTINGS.take_profit)),
        max_consecutive_losses: Math.max(
            0,
            Math.floor(sanitiseNumber(raw.max_consecutive_losses, DEFAULT_KFORCE_SETTINGS.max_consecutive_losses))
        ),
        max_trades: Math.max(0, Math.floor(sanitiseNumber(raw.max_trades, DEFAULT_KFORCE_SETTINGS.max_trades))),
        real_authorized: raw.real_authorized === true,
    };
};

type TBuyOutcome =
    | { ok: true; purchase: TPurchase }
    | {
          ok: false;
          error: string;
          error_code: string;
          error_source: string;
          uncertain: boolean;
      };

export class KforceEngine {
    private deps: TKforceEngineDeps;
    private listeners = new Set<() => void>();
    private state: TKforceEngineSnapshot = emptySnapshot();

    private settings: TKforceSettings = { ...DEFAULT_KFORCE_SETTINGS };
    private account: TKforceAccount | null = null;
    private builder: TKforceBuilderHandle | null = null;
    private session_id = '';
    private symbol = '';
    private contract_type = '';
    private stake = 0;
    private duration = 0;
    private barrier: number | null = null;
    private pip_decimals = 2;
    private instrument: TInstrument | null = null;

    private active = false;
    private stop_requested = false;
    private builder_released = false;
    private processing = false;
    private buying = false;
    private signal_queue: TKforceSignal[] = [];

    private unsubscribe_signals: (() => void) | null = null;
    private unsubscribe_ticks: (() => void) | null = null;
    private cancel_watchers = new Set<() => void>();
    private proposal_prep: TKforceProposalPrep | null = null;

    private ticks_by_epoch = new Map<number, TKforceTick>();
    private tick_waiters = new Map<number, Array<(tick: TKforceTick | null) => void>>();
    private last_tick_epoch = -Infinity;
    private last_dispatch_at = -Infinity;
    private market_data_error: string | null = null;
    private market_data_error_timer: ReturnType<typeof setTimeout> | null = null;
    private known_contract_ids = new Set<number>();
    private purchase_seq = 0;
    private latency = {
        signal_to_dispatch: [] as number[],
        dispatch_to_ack: [] as number[],
        tick_to_ack: [] as number[],
    };

    constructor(deps: Partial<TKforceEngineDeps> = {}) {
        this.deps = { ...defaultDeps, ...deps };
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    getSnapshot = (): TKforceEngineSnapshot => this.state;

    private setState(patch: Partial<TKforceEngineSnapshot>) {
        this.state = { ...this.state, ...patch };
        this.listeners.forEach(listener => {
            try {
                listener();
            } catch {
                // A view must never break execution.
            }
        });
    }

    private updateStats(patch: Partial<TKforceStats>) {
        this.setState({ stats: { ...this.state.stats, ...patch } });
    }

    private event(level: TKforceEngineEvent['level'], message: string) {
        const entry: TKforceEngineEvent = { at: this.deps.now(), level, message };
        this.setState({ events: [entry, ...this.state.events].slice(0, 80) });
    }

    private derivedFrom(purchases: TKforcePurchaseRecord[]): Pick<TKforceStats, 'open_contracts' | 'exposure'> {
        const open = purchases.filter(item => item.status === 'open' || item.status === 'sending');
        return {
            open_contracts: open.length,
            exposure: round2(open.reduce((sum, item) => sum + item.stake, 0)),
        };
    }

    private setPurchases(purchases: TKforcePurchaseRecord[]) {
        this.setState({
            purchases: purchases.slice(0, 80),
            stats: { ...this.state.stats, ...this.derivedFrom(purchases) },
        });
    }

    private patchSignal(signal_id: string, patch: Partial<TKforceSignalRecord>) {
        const signals = this.state.signals.map(record =>
            record.signal_id === signal_id ? { ...record, ...patch } : record
        );
        this.setState({ signals });
    }

    private patchPurchase(purchase_id: string, patch: Partial<TKforcePurchaseRecord>) {
        const purchases = this.state.purchases.map(record =>
            record.purchase_id === purchase_id ? { ...record, ...patch } : record
        );
        this.setPurchases(purchases);
    }

    private updateLatencySummaries() {
        this.setState({
            stats: {
                ...this.state.stats,
                latency: {
                    signal_to_dispatch_ms: summariseKforceLatency(this.latency.signal_to_dispatch),
                    dispatch_to_ack_ms: summariseKforceLatency(this.latency.dispatch_to_ack),
                    tick_to_ack_ms: summariseKforceLatency(this.latency.tick_to_ack),
                },
            },
        });
    }

    // ------------------------------------------------------------------
    // Session control
    // ------------------------------------------------------------------

    /** Read the Bot Builder status without an active session (for the page). */
    syncBuilder(status: TKforceBuilderStatus): void {
        const current = this.state.builder;
        if (
            current.mounted !== status.mounted ||
            current.analysis_running !== status.analysis_running ||
            current.engine_ready !== status.engine_ready
        ) {
            this.setState({ builder: status });
        }
        if (!this.active || this.stop_requested) return;
        if (status.analysis_running) return;
        if (this.state.status !== 'running' && this.state.status !== 'paused') return;
        this.stop_requested = true;
        this.signal_queue = [];
        this.disarmProposal();
        this.setState({ status: 'stopping', stop_reason: BOT_BUILDER_STOPPED_REASON, decision: BOT_BUILDER_STOPPED_REASON });
        this.event('warning', BOT_BUILDER_STOPPED_REASON);
        void this.releaseBuilder().then(() => this.maybeFinishStopping());
    }

    pause(): void {
        if (this.state.status !== 'running') return;
        this.setState({
            status: 'paused',
            decision: 'K-FORCE is paused. The Bot Builder analysis keeps running. No purchase will be sent.',
        });
        this.event('info', 'Paused. Signals are observed and recorded, but not executed.');
    }

    resume(): void {
        if (this.state.status !== 'paused') return;
        this.setState({ status: 'running', decision: 'K-FORCE resumed. Waiting for the next qualifying Bot Builder signal.' });
        this.event('info', 'Resumed.');
    }

    /** Emergency stop. No new purchases. The Bot Builder analysis is stopped and its controls are restored. */
    async stop(reason = 'Emergency STOP pressed. No new purchases will be sent.'): Promise<void> {
        if (!this.active) return;
        await this.requestStop(reason);
    }

    private async requestStop(reason: string): Promise<void> {
        if (this.stop_requested) return;
        this.stop_requested = true;
        this.signal_queue = [];
        this.disarmProposal();
        this.setState({ status: 'stopping', stop_reason: reason, decision: reason });
        this.event('warning', reason);
        await this.releaseBuilder();
        this.maybeFinishStopping();
    }

    private async releaseBuilder(): Promise<void> {
        if (this.builder_released) return;
        this.builder_released = true;
        const builder = this.builder;
        if (builder) {
            try {
                await builder.stopAnalysis();
            } catch {
                // Stop must still release the Bot Builder controls.
            }
        }
        this.deps.endExclusive();
        let still_running = false;
        try {
            still_running = Boolean(builder?.getStatus?.().analysis_running);
        } catch {
            still_running = false;
        }
        if (still_running) {
            this.event(
                'warning',
                'The Bot Builder still reports that it is running after K-FORCE stopped it. Its normal execution controls are restored. Stop it in the Bot Builder if it keeps running.'
            );
        } else {
            this.event('info', 'Bot Builder analysis stopped. The Bot Builder execution controls are restored.');
        }
    }

    private maybeFinishStopping(): void {
        if (!this.stop_requested) return;
        if (this.buying) return;
        const open = this.state.purchases.filter(item => item.status === 'open');
        if (open.length > 0) {
            this.setState({
                decision: `${this.state.stop_reason || 'Stopping.'} Waiting for ${open.length} open contract(s) to settle.`,
            });
            return;
        }
        this.finalizeStopped();
    }

    private finalizeStopped(): void {
        if (!this.active) return;
        this.active = false;
        this.cancelMarketDataErrorTimer();
        this.processing = false;
        this.signal_queue = [];
        this.disarmProposal();
        if (this.unsubscribe_signals) {
            this.unsubscribe_signals();
            this.unsubscribe_signals = null;
        }
        if (this.unsubscribe_ticks) {
            this.unsubscribe_ticks();
            this.unsubscribe_ticks = null;
        }
        this.tick_waiters.forEach(list => list.forEach(resolve => resolve(null)));
        this.tick_waiters.clear();
        let builder_status = this.state.builder;
        try {
            if (this.builder) builder_status = this.builder.getStatus();
        } catch {
            // Keep the last known status.
        }
        const reason = this.state.stop_reason;
        this.setState({
            status: 'stopped',
            stopped_at: this.deps.now(),
            tick_status: 'idle',
            builder: builder_status,
            decision: reason ? `Session stopped: ${reason}` : 'Session stopped.',
        });
        this.event('info', 'K-FORCE session stopped. No new purchases will be sent.');
    }

    /** Clear a finished session (only when no session is active). */
    reset(): boolean {
        if (this.active || ['starting', 'running', 'paused', 'stopping'].includes(this.state.status)) return false;
        this.cancel_watchers.forEach(cancel => {
            try {
                cancel();
            } catch {
                // Ignore.
            }
        });
        this.cancel_watchers.clear();
        this.state = emptySnapshot();
        this.listeners.forEach(listener => listener());
        return true;
    }

    private disarmProposal(): void {
        if (!this.proposal_prep) return;
        try {
            this.proposal_prep.disarm();
        } catch {
            // Ignore a closed socket.
        }
        this.proposal_prep = null;
    }

    // ------------------------------------------------------------------
    // Start
    // ------------------------------------------------------------------

    async start(input: {
        settings: TKforceSettings;
        account: TKforceAccount;
        builder: TKforceBuilderHandle;
    }): Promise<{ ok: true } | { ok: false; error: string }> {
        if (this.state.status === 'starting' || this.state.status === 'running' || this.state.status === 'paused' || this.state.status === 'stopping') {
            return { ok: false, error: 'A K-FORCE session is already active. Stop it before starting another.' };
        }
        const settings = sanitiseKforceSettings(input.settings);
        const account: TKforceAccount = {
            loginid: String(input.account?.loginid || ''),
            currency: String(input.account?.currency || '').toUpperCase(),
            balance: Number(input.account?.balance) || 0,
            is_demo: input.account?.is_demo !== false,
            connected: input.account?.connected === true,
        };
        if (!settings.selected_contract_type || !isSupportedDigitContract(settings.selected_contract_type)) {
            return {
                ok: false,
                error: 'Select the contract type K-FORCE may execute: Even, Odd, Over, Under, Matches or Differs.',
            };
        }
        if (!Number.isFinite(settings.max_stake) || settings.max_stake <= 0) {
            return { ok: false, error: 'The K-FORCE maximum stake must be greater than 0.' };
        }
        if (!account.connected) {
            return { ok: false, error: 'Deriv is not connected. Sign in and wait for the connection, then try again.' };
        }
        if (!account.loginid || !account.currency) {
            return { ok: false, error: 'The Deriv account is not ready. Sign in, then try again.' };
        }
        if (!account.is_demo && !settings.real_authorized) {
            return {
                ok: false,
                error: 'Real-account execution needs explicit authorisation. Tick the real-money box to allow it, or switch to the demo account.',
            };
        }
        if (!(account.balance > 0)) {
            return { ok: false, error: 'The Deriv account balance is not available yet. Wait for the account to load, then try again.' };
        }
        if (!this.deps.getApi()) {
            return { ok: false, error: 'Deriv is not connected. Open the trading socket and sign in first.' };
        }

        const builder = input.builder;
        let builder_status: TKforceBuilderStatus;
        let strategy: TKforceBuilderStrategy;
        try {
            builder_status = builder.getStatus();
            strategy = builder.getStrategy();
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : 'The Bot Builder could not be read.' };
        }
        if (!builder_status.mounted || !builder_status.engine_ready) {
            return {
                ok: false,
                error: 'The Bot Builder is not ready yet. Wait for the workspace and the strategy to load, then try again.',
            };
        }
        if (builder_status.analysis_running) {
            return {
                ok: false,
                error: 'The Bot Builder is already running with its own execution. Stop it first, then start K-FORCE.',
            };
        }
        if (!strategy.ready) {
            return { ok: false, error: strategy.error || 'The Bot Builder strategy is not ready. Select a strategy with a Purchase block first.' };
        }

        const selected = settings.selected_contract_type;
        const strategy_types = strategy.purchase_contract_types.map(normaliseContractType);
        if (!strategy_types.includes(selected)) {
            return {
                ok: false,
                error: `The selected contract ${selected} is not a Purchase block in the Bot Builder strategy (${strategy_types.join(', ') || 'none'}). Select one of the strategy's contracts.`,
            };
        }
        if (!strategy.symbol) {
            return { ok: false, error: 'The Bot Builder strategy has no market. Select a market in the Trade parameters block.' };
        }
        const stake = Number(strategy.stake);
        if (!(stake > 0) || !Number.isFinite(stake)) {
            return {
                ok: false,
                error: 'The Bot Builder trade options need a fixed stake amount (for example 1). K-FORCE cannot read a variable stake.',
            };
        }
        if (stake > settings.max_stake + 1e-9) {
            return {
                ok: false,
                error: `The Bot Builder stake (${stake}) is above the K-FORCE maximum stake (${settings.max_stake}). Raise the K-FORCE limit or lower the stake.`,
            };
        }
        const duration = Number(strategy.duration);
        if (strategy.duration_unit !== 't' || !Number.isInteger(duration) || duration < 1 || duration > 10) {
            return {
                ok: false,
                error: 'K-FORCE supports digit contracts with a tick duration from 1 to 10 ticks. Set the Bot Builder trade options to a tick duration.',
            };
        }
        const barrier = contractNeedsBarrier(selected) ? Number(strategy.prediction) : null;
        if (barrier !== null && (!Number.isInteger(barrier) || barrier < 0 || barrier > 9)) {
            return {
                ok: false,
                error: `The contract ${selected} needs a barrier prediction from 0 to 9 in the Bot Builder trade options.`,
            };
        }
        const strategy_currency = String(strategy.currency || '').toUpperCase();
        if (strategy_currency && strategy_currency !== account.currency) {
            return {
                ok: false,
                error: `The Bot Builder stake currency (${strategy_currency}) is not the active Deriv account currency (${account.currency}). Switch the account or the strategy currency.`,
            };
        }
        if (settings.max_exposure > 0 && settings.max_exposure < stake) {
            return {
                ok: false,
                error: `The K-FORCE exposure limit (${settings.max_exposure}) is lower than one stake (${stake}). Raise the limit or lower the stake.`,
            };
        }

        // Clean session start.
        this.resetInternal();
        this.settings = settings;
        this.account = account;
        this.builder = builder;
        this.symbol = strategy.symbol;
        this.contract_type = selected;
        this.stake = stake;
        this.duration = duration;
        this.barrier = barrier;
        this.pip_decimals = normalisePipDecimals(this.deps.getPipDecimals(strategy.symbol));
        this.instrument = {
            symbol: strategy.symbol,
            contract_type: selected,
            stake: stake.toFixed(2),
            duration: String(duration),
            duration_unit: 't',
            prediction: barrier !== null ? String(barrier) : '',
        };

        const session_id = this.deps.beginExclusive();
        this.session_id = session_id;
        this.active = true;
        this.unsubscribe_signals = this.subscribeToSignals();
        this.subscribeToTicks();

        this.setState({
            status: 'starting',
            stop_reason: null,
            session_id,
            started_at: this.deps.now(),
            stopped_at: null,
            shadow: settings.shadow,
            settings,
            builder: builder_status,
            strategy,
            account,
            balance: account.balance,
            pip_decimals: this.pip_decimals,
            tick_status: 'connecting',
            last_tick: null,
            ticks: [],
            signals: [],
            purchases: [],
            events: [],
            stats: emptyKforceStats(),
            decision: 'Starting the Bot Builder analysis. K-FORCE holds exclusive execution control.',
            last_error: null,
        });
        if (!settings.shadow) {
            this.proposal_prep = this.deps.createProposalPrep();
            try {
                this.proposal_prep.arm(this.instrument, account.currency);
            } catch {
                // The engine still works without a prepared proposal: it requests a fresh one per signal.
            }
        }
        this.event(
            'info',
            `K-FORCE session ${session_id} starting in ${settings.shadow ? 'SHADOW (no purchases)' : 'LIVE'} mode on ${strategy.symbol} ${contract_label(selected, barrier)} for ${account.is_demo ? 'demo' : 'REAL'} account ${account.loginid}.`
        );

        let started: { ok: boolean; error?: string };
        try {
            started = await builder.startAnalysis();
        } catch (error) {
            started = { ok: false, error: error instanceof Error ? error.message : 'The Bot Builder Run Bot process failed.' };
        }
        if (!started.ok) {
            await this.abortStart(started.error || 'The Bot Builder did not start.');
            return { ok: false, error: started.error || 'The Bot Builder did not start.' };
        }
        let after: TKforceBuilderStatus;
        try {
            after = builder.getStatus();
        } catch {
            after = { mounted: true, analysis_running: false, engine_ready: true };
        }
        if (!after.analysis_running) {
            await this.abortStart('The Bot Builder Run Bot process did not stay running.');
            return { ok: false, error: 'The Bot Builder Run Bot process did not stay running.' };
        }
        this.setState({
            status: 'running',
            builder: after,
            decision: settings.shadow
                ? `Shadow mode: the Bot Builder analysis is running. Only ${contract_label(selected, barrier)} signals are checked. No purchase is sent.`
                : `Running. Bot Builder analysis is the signal source. Only ${contract_label(selected, barrier)} confirmations can execute.`,
        });
        this.event('success', 'Bot Builder analysis is running. K-FORCE is listening to its purchase signals.');
        return { ok: true };
    }

    private async abortStart(error: string): Promise<void> {
        this.active = false;
        this.stop_requested = true;
        this.signal_queue = [];
        this.processing = false;
        this.disarmProposal();
        if (this.unsubscribe_signals) {
            this.unsubscribe_signals();
            this.unsubscribe_signals = null;
        }
        if (this.unsubscribe_ticks) {
            this.unsubscribe_ticks();
            this.unsubscribe_ticks = null;
        }
        // Stop the Bot Builder if the Run Bot call partly succeeded, then hand
        // the controls back.
        try {
            await this.builder?.stopAnalysis();
        } catch {
            // Ignore.
        }
        this.deps.endExclusive();
        this.builder_released = true;
        this.setState({
            status: 'error',
            stop_reason: error,
            decision: `K-FORCE could not start: ${error}`,
            last_error: error,
        });
        this.event('error', `K-FORCE could not start: ${error}`);
    }

    private resetInternal(): void {
        this.cancel_watchers.forEach(cancel => {
            try {
                cancel();
            } catch {
                // Ignore.
            }
        });
        this.cancel_watchers.clear();
        this.disarmProposal();
        this.proposal_prep = null;
        this.account = null;
        this.builder = null;
        this.session_id = '';
        this.symbol = '';
        this.contract_type = '';
        this.stake = 0;
        this.duration = 0;
        this.barrier = null;
        this.pip_decimals = 2;
        this.instrument = null;
        this.active = false;
        this.stop_requested = false;
        this.builder_released = false;
        this.processing = false;
        this.buying = false;
        this.signal_queue = [];
        this.ticks_by_epoch = new Map();
        this.tick_waiters = new Map();
        this.last_tick_epoch = -Infinity;
        this.last_dispatch_at = -Infinity;
        this.cancelMarketDataErrorTimer();
        this.known_contract_ids = new Set();
        this.purchase_seq = 0;
        this.latency = { signal_to_dispatch: [], dispatch_to_ack: [], tick_to_ack: [] };
    }

    private subscribeToSignals(): () => void {
        return subscribeKforceSignals((signal: TKforceSignal) => this.handleSignal(signal));
    }

    private subscribeToTicks(): void {
        if (this.unsubscribe_ticks) {
            this.unsubscribe_ticks();
            this.unsubscribe_ticks = null;
        }
        this.unsubscribe_ticks = this.deps.subscribeTicks([this.symbol], {
            onTick: tick => this.handleTick(tick),
            onStatus: (_symbol, status) => {
                if (this.active) this.setState({ tick_status: status });
            },
            onError: (_symbol, message) => {
                if (!this.active) return;
                this.market_data_error = message;
                this.setState({ last_error: message });
                // The shared tick stream can fail once while the Bot Builder
                // starts its own socket work. Log the error only if the
                // stream does not recover within the grace time.
                if (this.market_data_error_timer) return;
                this.market_data_error_timer = setTimeout(() => {
                    this.market_data_error_timer = null;
                    if (this.active && this.market_data_error) {
                        this.event('error', `Market data error: ${this.market_data_error}`);
                    }
                }, KFORCE_MARKET_DATA_GRACE_MS);
            },
        });
    }

    // ------------------------------------------------------------------
    // Live ticks (K-FORCE digit confirmation source)
    // ------------------------------------------------------------------

    private handleTick(tick: TLiveTick): void {
        if (!this.active) return;
        const epoch = Number(tick.epoch);
        if (!Number.isFinite(epoch) || epoch <= 0) return;
        if (epoch <= this.last_tick_epoch) return;
        this.last_tick_epoch = epoch;
        const record: TKforceTick = {
            epoch,
            quote: Number(tick.price),
            digit: extractLastDigit(Number(tick.price), this.pip_decimals),
            received_at: tick.received_at,
            received_perf: tick.received_perf,
        };
        this.ticks_by_epoch.set(epoch, record);
        if (this.ticks_by_epoch.size > 240) {
            const oldest = this.ticks_by_epoch.keys().next().value;
            if (oldest !== undefined) this.ticks_by_epoch.delete(oldest);
        }
        this.setState({
            ticks: [record, ...this.state.ticks].slice(0, 30),
            last_tick: record,
            stats: { ...this.state.stats, ticks_observed: this.state.stats.ticks_observed + 1 },
        });
        // A tick proves that the market data stream works again. Remove a
        // stale subscription error from the page banner.
        this.clearMarketDataError();
        const waiters = this.tick_waiters.get(epoch);
        if (waiters) {
            this.tick_waiters.delete(epoch);
            waiters.forEach(resolve => resolve(record));
        }
    }

    /** Clear the tick subscription error once live ticks arrive again. */
    private clearMarketDataError(): void {
        if (this.market_data_error_timer) {
            clearTimeout(this.market_data_error_timer);
            this.market_data_error_timer = null;
        }
        if (!this.market_data_error) return;
        const message = this.market_data_error;
        this.market_data_error = null;
        if (this.state.last_error === message) this.setState({ last_error: null });
    }

    private cancelMarketDataErrorTimer(): void {
        if (this.market_data_error_timer) {
            clearTimeout(this.market_data_error_timer);
            this.market_data_error_timer = null;
        }
        this.market_data_error = null;
    }

    private waitForTick(epoch: number, timeout_ms: number): Promise<TKforceTick | null> {
        return new Promise(resolve => {
            let done = false;
            const finish = (tick: TKforceTick | null) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve(tick);
            };
            const list = this.tick_waiters.get(epoch) ?? [];
            list.push(finish);
            this.tick_waiters.set(epoch, list);
            const timer = setTimeout(() => {
                const current = this.tick_waiters.get(epoch);
                if (current) {
                    const next = current.filter(item => item !== finish);
                    if (next.length) this.tick_waiters.set(epoch, next);
                    else this.tick_waiters.delete(epoch);
                }
                finish(null);
            }, timeout_ms);
        });
    }

    private async resolveSignalTick(signal: TKforceSignal): Promise<TKforceTick | null> {
        if (signal.tick_epoch !== null) {
            const known = this.ticks_by_epoch.get(signal.tick_epoch);
            if (known) return known;
            if (!this.active) return null;
            return this.waitForTick(signal.tick_epoch, KFORCE_TICK_LOOKUP_TIMEOUT_MS);
        }
        const last = this.state.last_tick;
        if (last && this.deps.now() - last.received_at <= KFORCE_SIGNAL_MAX_AGE_MS) return last;
        return null;
    }

    // ------------------------------------------------------------------
    // Signals
    // ------------------------------------------------------------------

    /** Entry point for every Bot Builder purchase signal. */
    handleSignal(signal: TKforceSignal): void {
        if (!this.active) return;
        if (!signal || !signal.signal_id) return;
        if (this.state.signals.some(item => item.signal_id === signal.signal_id)) return;
        const record: TKforceSignalRecord = {
            signal_id: signal.signal_id,
            sequence: signal.sequence,
            at: signal.at,
            tick_epoch: signal.tick_epoch,
            contract_type: signal.contract_type,
            symbol: signal.symbol,
            stake: signal.stake,
            digit: null,
            quote: null,
            decision: 'pending',
            reason: 'Signal received from the Bot Builder. Checking the tick, contract filter and risk limits.',
            reason_code: null,
            contract_id: null,
            purchase_id: null,
            dispatch_at: null,
            ack_at: null,
        };
        this.setState({
            signals: [record, ...this.state.signals].slice(0, 120),
            stats: { ...this.state.stats, signals_observed: this.state.stats.signals_observed + 1 },
            decision: `Bot Builder signal on tick ${signal.tick_epoch ?? '—'}: ${signal.contract_type}. Checking the digit, contract filter and risk limits.`,
        });
        this.signal_queue.push(signal);
        this.drainSignalQueue();
    }

    private drainSignalQueue(): void {
        if (this.processing) return;
        if (!this.signal_queue.length) return;
        const signal = this.signal_queue.shift() as TKforceSignal;
        this.processing = true;
        void this.processSignal(signal)
            .catch(error => {
                const message = error instanceof Error ? error.message : 'unknown error';
                this.patchSignal(signal.signal_id, {
                    decision: 'skipped',
                    reason_code: 'internal_error',
                    reason: `K-FORCE could not process this signal: ${message}`,
                });
                this.event('error', `Signal ${signal.signal_id} failed: ${message}`);
            })
            .finally(() => {
                this.processing = false;
                this.drainSignalQueue();
            });
    }

    private skipSignal(
        signal_id: string,
        code: string,
        reason: string,
        tick: TKforceTick | null,
        options: { count_skipped?: boolean; decision?: 'skipped' | 'rejected' } = {}
    ): void {
        this.patchSignal(signal_id, {
            decision: options.decision ?? 'skipped',
            reason_code: code,
            reason,
            digit: tick ? tick.digit : this.state.signals.find(item => item.signal_id === signal_id)?.digit ?? null,
            quote: tick ? tick.quote : null,
        });
        const stats = this.state.stats;
        const skipped_by_reason = { ...stats.skipped_by_reason };
        skipped_by_reason[code] = (skipped_by_reason[code] || 0) + 1;
        if (options.count_skipped !== false) {
            this.updateStats({ skipped_signals: stats.skipped_signals + 1, skipped_by_reason });
        } else {
            this.updateStats({ skipped_by_reason });
        }
        this.setState({ decision: reason });
    }

    private statusNow(): TKforceEngineStatus {
        return this.state.status;
    }

    private isExecutableStatus(): boolean {
        const status = this.statusNow();
        return status === 'running' || status === 'starting';
    }

    private async processSignal(signal: TKforceSignal): Promise<void> {
        const signal_id = signal.signal_id;
        if (this.stop_requested || this.state.status === 'stopping') {
            this.skipSignal(signal_id, 'stopping', 'STOP is active. This signal was not executed.', null);
            return;
        }
        if (this.state.status === 'paused') {
            this.skipSignal(signal_id, 'paused', 'K-FORCE is paused. The signal was observed but not executed.', null);
            return;
        }
        if (this.state.status !== 'running' && this.state.status !== 'starting') {
            this.skipSignal(signal_id, 'not_running', 'K-FORCE is not running. This signal was not executed.', null);
            return;
        }
        const tick = await this.resolveSignalTick(signal);
        if (tick) this.patchSignal(signal_id, { digit: tick.digit, quote: tick.quote });
        if (!tick) {
            this.skipSignal(
                signal_id,
                'tick_unavailable',
                `K-FORCE did not observe the tick for epoch ${signal.tick_epoch ?? 'unknown'}. Digit confirmation is not possible, so the signal was skipped.`,
                null
            );
            return;
        }
        const status_after_tick = this.statusNow();
        if (this.stop_requested || status_after_tick === 'stopping') {
            this.skipSignal(signal_id, 'stopping', 'STOP is active. This signal was not executed.', tick);
            return;
        }
        if (status_after_tick === 'paused') {
            this.skipSignal(signal_id, 'paused', 'K-FORCE is paused. The signal was observed but not executed.', tick);
            return;
        }
        if (!this.isExecutableStatus()) {
            this.skipSignal(signal_id, 'not_running', 'K-FORCE is not running. This signal was not executed.', tick);
            return;
        }

        // 1. Strict contract-type filter. The signal must be the selected
        //    contract type and its digit must satisfy that contract's rule.
        const filter = evaluateKforceSignal({
            selected_contract_type: this.contract_type,
            signal_contract_type: signal.contract_type,
            digit: tick.digit,
            barrier: this.barrier,
        });
        if (!filter.eligible) {
            this.skipSignal(signal_id, filter.reason_code, filter.reason, tick);
            return;
        }
        const label = contractDisplayLabel(this.contract_type, this.barrier);

        // 2. The Bot Builder trade options must still match the session.
        if (this.symbol && signal.symbol && normaliseContractType(signal.symbol) !== normaliseContractType(this.symbol)) {
            this.skipSignal(signal_id, 'market_changed', `The signal market (${signal.symbol}) is not the session market (${this.symbol}). Skipped.`, tick);
            return;
        }
        if (Math.abs(Number(signal.stake) - this.stake) > 0.005) {
            this.skipSignal(
                signal_id,
                'stake_changed',
                `The Bot Builder stake (${signal.stake}) changed during the session. K-FORCE only executes the stake validated at start (${this.stake}). Restart K-FORCE to use the new stake.`,
                tick
            );
            return;
        }
        if (
            (signal.duration !== null && signal.duration !== this.duration) ||
            (signal.duration_unit && signal.duration_unit !== 't')
        ) {
            this.skipSignal(signal_id, 'duration_changed', 'The Bot Builder duration changed during the session. K-FORCE only executes the duration validated at start.', tick);
            return;
        }
        if (signal.currency && signal.currency !== this.account?.currency) {
            this.skipSignal(signal_id, 'currency_changed', `The signal currency (${signal.currency}) is not the account currency (${this.account?.currency}). Skipped.`, tick);
            return;
        }

        const stats = this.state.stats;
        this.updateStats({ eligible_signals: stats.eligible_signals + 1 });

        // 3. Session stop limits.
        const stop_reason = this.stopReasonReached();
        if (stop_reason) {
            this.skipSignal(signal_id, 'session_limit', `${stop_reason} The signal was not executed.`, tick);
            await this.requestStop(stop_reason);
            return;
        }

        // 4. Session risk limits.
        const risk_block = this.riskBlockReason();
        if (risk_block) {
            this.skipSignal(signal_id, risk_block.code, risk_block.reason, tick);
            return;
        }
        if (this.deps.now() - this.last_dispatch_at < KFORCE_MIN_DISPATCH_INTERVAL_MS) {
            this.skipSignal(signal_id, 'rate_limit', 'K-FORCE waits a short interval between purchases to respect Deriv rate limits. This signal was skipped.', tick);
            return;
        }

        // 5. Shadow mode: full check, no purchase.
        if (this.settings.shadow || this.state.shadow) {
            const reason = `Shadow mode: digit ${tick.digit} confirms ${label} and all risk checks passed. No purchase was sent.`;
            this.patchSignal(signal_id, { decision: 'shadow', reason_code: 'shadow_mode', reason });
            this.updateStats({ shadow_signals: this.state.stats.shadow_signals + 1 });
            this.setState({ decision: reason });
            return;
        }

        await this.dispatch(signal, tick, label);
    }

    private stopReasonReached(): string | null {
        const settings = this.settings;
        const stats = this.state.stats;
        if (settings.stop_loss > 0 && stats.realized_pnl <= -settings.stop_loss) {
            return `Session stop loss reached (${stats.realized_pnl.toFixed(2)} ${this.account?.currency ?? ''}).`;
        }
        if (settings.take_profit > 0 && stats.realized_pnl >= settings.take_profit) {
            return `Session take profit reached (+${stats.realized_pnl.toFixed(2)} ${this.account?.currency ?? ''}).`;
        }
        if (settings.max_consecutive_losses > 0 && this.consecutive_losses() >= settings.max_consecutive_losses) {
            return `${settings.max_consecutive_losses} losses in a row reached.`;
        }
        if (settings.max_trades > 0 && stats.trades >= settings.max_trades) {
            return `Maximum trades for this session reached (${settings.max_trades}).`;
        }
        return null;
    }

    private consecutive_losses(): number {
        let count = 0;
        for (const purchase of this.state.purchases) {
            if (purchase.status === 'won') break;
            if (purchase.status === 'lost') count += 1;
        }
        return count;
    }

    private riskBlockReason(): { code: string; reason: string } | null {
        const settings = this.settings;
        const stats = this.state.stats;
        const currency = this.account?.currency ?? '';
        if (stats.open_contracts >= settings.max_open_contracts) {
            return {
                code: 'max_open_contracts',
                reason: `Maximum open contracts (${settings.max_open_contracts}) reached. The signal was skipped.`,
            };
        }
        if (settings.max_exposure > 0 && stats.exposure + this.stake > settings.max_exposure + 1e-9) {
            return {
                code: 'max_exposure',
                reason: `Exposure limit (${settings.max_exposure} ${currency}) would be exceeded: ${stats.exposure} open + ${this.stake} stake. The signal was skipped.`,
            };
        }
        if (this.stake > settings.max_stake + 1e-9) {
            return {
                code: 'max_stake',
                reason: `Stake ${this.stake} ${currency} is above the K-FORCE maximum stake (${settings.max_stake}). The signal was skipped.`,
            };
        }
        if (this.stake > this.state.balance + 1e-9) {
            return {
                code: 'balance',
                reason: `The available balance (${this.state.balance.toFixed(2)} ${currency}) is lower than the stake (${this.stake}). The signal was skipped.`,
            };
        }
        return null;
    }

    /** Send one qualifying signal to Deriv. Never called in shadow mode. */
    private async dispatch(signal: TKforceSignal, tick: TKforceTick, label: string): Promise<void> {
        const account = this.account as TKforceAccount;
        const instrument = this.instrument as TInstrument;
        const signal_id = signal.signal_id;
        const purchase_id = `kfp-${this.session_id}-${(this.purchase_seq += 1)}`;

        this.buying = true;
        let proposal_mode: 'reused' | 'fresh' | null = null;
        let proposal_id: string | null = null;
        let purchased_proposal: { id: string; ask_price: number } | null = null;
        let dispatch_at: number | null = null;
        let dispatch_perf: number | null = null;

        const pushPurchase = (record: TKforcePurchaseRecord) => {
            this.setPurchases([record, ...this.state.purchases.filter(item => item.purchase_id !== purchase_id)]);
        };

        try {
            for (let attempt = 1; attempt <= 2; attempt += 1) {
                if (this.stop_requested || !this.isExecutableStatus()) {
                    this.skipSignal(signal_id, 'stopping', 'STOP blocked the purchase before it was sent.', tick);
                    return;
                }
                if (this.deps.now() - signal.at > KFORCE_SIGNAL_MAX_AGE_MS) {
                    this.skipSignal(
                        signal_id,
                        'signal_expired',
                        `The signal is older than ${KFORCE_SIGNAL_MAX_AGE_MS} ms. K-FORCE does not send a late purchase.`,
                        tick
                    );
                    return;
                }
                if (this.stake > this.state.balance + 1e-9) {
                    this.skipSignal(signal_id, 'balance', `The available balance (${this.state.balance.toFixed(2)} ${account.currency}) is lower than the stake (${this.stake}). The signal was skipped.`, tick);
                    return;
                }

                // Prepare or reuse a Deriv proposal.
                let proposal: { id: string; ask_price: number; payout: number } | null = null;
                if (attempt === 1 && this.proposal_prep) {
                    const fresh = this.proposal_prep.getFresh(KFORCE_PREPARED_PROPOSAL_MAX_AGE_MS);
                    if (fresh) {
                        proposal = fresh.proposal;
                        proposal_mode = 'reused';
                        this.proposal_prep.consume(proposal.id);
                    }
                }
                if (!proposal) {
                    let quote: TProposalResult;
                    try {
                        quote = (await this.withTimeout(
                            this.deps.requestProposal(instrument, account.currency),
                            KFORCE_PROPOSAL_TIMEOUT_MS,
                            'PROPOSAL_TIMEOUT'
                        )) as TProposalResult;
                    } catch {
                        this.skipSignal(signal_id, 'proposal_timeout', 'Deriv did not answer the proposal request in time. The signal was skipped and no purchase was sent.', tick);
                        return;
                    }
                    if (!quote.ok) {
                        const code = quote.error_code || 'proposal_rejected';
                        if (RETRYABLE_QUOTE_ERRORS.has(code) && attempt === 1) {
                            this.event('warning', `Deriv rejected the proposal (${code}). One fresh quote is requested for the same signal.`);
                            continue;
                        }
                        this.skipSignal(signal_id, 'proposal_failed', `Deriv rejected the proposal request: ${quote.error || code}. No purchase was sent.`, tick);
                        return;
                    }
                    proposal = quote.proposal;
                    proposal_mode = 'fresh';
                }
                if (!(proposal.ask_price > 0) || proposal.ask_price > this.state.balance + 1e-9) {
                    this.skipSignal(signal_id, 'quote_price', `The Deriv quote price (${proposal.ask_price}) is not valid for the available balance. No purchase was sent.`, tick);
                    return;
                }
                if (this.stop_requested || !this.isExecutableStatus()) {
                    this.skipSignal(signal_id, 'stopping', 'STOP blocked the purchase after the quote arrived.', tick);
                    return;
                }
                if (this.deps.now() - signal.at > KFORCE_SIGNAL_MAX_AGE_MS) {
                    this.skipSignal(signal_id, 'signal_expired', `The signal became older than ${KFORCE_SIGNAL_MAX_AGE_MS} ms while the quote was prepared. No purchase was sent.`, tick);
                    return;
                }

                // Send the purchase request. The dispatch time is recorded
                // separately from the Deriv acknowledgement.
                dispatch_at = this.deps.now();
                dispatch_perf = this.deps.perfNow();
                this.last_dispatch_at = dispatch_at;
                proposal_id = proposal.id;
                purchased_proposal = { id: proposal.id, ask_price: proposal.ask_price };
                const signal_to_dispatch_ms = round2(dispatch_perf - tick.received_perf);
                this.patchSignal(signal_id, {
                    decision: 'dispatched',
                    reason_code: 'buy_dispatched',
                    reason: `Purchase request sent to Deriv with a ${proposal_mode} proposal. Waiting for the Deriv acknowledgement.`,
                    purchase_id,
                    dispatch_at,
                });
                this.setState({ decision: `Purchase request sent for signal tick ${tick.epoch} (${label}, digit ${tick.digit}).` });

                const outcome = await this.awaitBuy(this.deps.buyProposal(purchased_proposal));
                const ack_at = this.deps.now();
                const ack_perf = this.deps.perfNow();

                if (outcome.ok) {
                    const buy = outcome.purchase;
                    const contract_id = Number(buy.contract_id);
                    const buy_price = Number(buy.buy_price) > 0 ? Number(buy.buy_price) : this.stake;
                    const payout = Number(buy.payout) > 0 ? Number(buy.payout) : null;
                    const dispatch_to_ack_ms = round2(ack_perf - (dispatch_perf as number));
                    const tick_to_ack_ms = round2(ack_perf - tick.received_perf);
                    this.known_contract_ids.add(contract_id);
                    this.latency.signal_to_dispatch.push(signal_to_dispatch_ms);
                    this.latency.dispatch_to_ack.push(dispatch_to_ack_ms);
                    this.latency.tick_to_ack.push(tick_to_ack_ms);
                    const record: TKforcePurchaseRecord = {
                        purchase_id,
                        signal_id,
                        contract_id,
                        status: 'open',
                        symbol: this.symbol,
                        contract_type: this.contract_type,
                        stake: buy_price,
                        buy_price,
                        payout,
                        proposal_id,
                        proposal_mode,
                        attempts: attempt,
                        signal_at: signal.at,
                        tick_epoch: tick.epoch,
                        tick_digit: tick.digit,
                        tick_quote: tick.quote,
                        dispatch_at,
                        ack_at,
                        settled_at: null,
                        entry_spot: null,
                        entry_digit: null,
                        entry_epoch: null,
                        entry_matches_signal_tick: null,
                        exit_spot: null,
                        exit_digit: null,
                        exit_epoch: null,
                        profit: null,
                        signal_to_dispatch_ms,
                        dispatch_to_ack_ms,
                        tick_to_ack_ms,
                        error: null,
                        note: null,
                    };
                    pushPurchase(record);
                    this.updateStats({
                        purchases_confirmed: this.state.stats.purchases_confirmed + 1,
                        trades: this.state.stats.trades + 1,
                        dispatched_signals: this.state.stats.dispatched_signals + 1,
                    });
                    this.updateLatencySummaries();
                    this.setState({ balance: round2(this.state.balance - buy_price), last_error: null });
                    this.patchSignal(signal_id, {
                        decision: 'dispatched',
                        reason_code: 'confirmed',
                        reason: `Deriv confirmed contract ${contract_id} (${proposal_mode} proposal, ${Math.round(signal_to_dispatch_ms)} ms tick to buy request, ${Math.round(dispatch_to_ack_ms)} ms for the acknowledgement).`,
                        contract_id,
                        ack_at,
                    });
                    this.setState({
                        decision: `Contract ${contract_id} accepted. Waiting for the Deriv-confirmed entry spot. Signal tick ${tick.epoch}, digit ${tick.digit}.`,
                    });
                    this.event(
                        'success',
                        `Contract ${contract_id} accepted: ${this.stake} ${account.currency} on ${this.symbol} ${this.contract_type}. Signal tick ${tick.epoch} (digit ${tick.digit}); tick to buy request ${signal_to_dispatch_ms.toFixed(1)} ms; buy acknowledgement ${dispatch_to_ack_ms.toFixed(1)} ms.`
                    );
                    this.watchContractLifecycle(contract_id, signal_id, purchase_id);
                    return;
                }

                if (outcome.uncertain) {
                    // Unknown outcome. Never retry. Record it and reconcile.
                    const reason = `The purchase outcome is unknown: ${outcome.error} K-FORCE will not retry it and is checking the Deriv account for a new contract.`;
                    this.patchSignal(signal_id, {
                        decision: 'uncertain',
                        reason_code: 'purchase_uncertain',
                        reason,
                        purchase_id,
                        ack_at: null,
                    });
                    const record: TKforcePurchaseRecord = {
                        purchase_id,
                        signal_id,
                        contract_id: null,
                        status: 'uncertain',
                        symbol: this.symbol,
                        contract_type: this.contract_type,
                        stake: this.stake,
                        buy_price: null,
                        payout: null,
                        proposal_id,
                        proposal_mode,
                        attempts: attempt,
                        signal_at: signal.at,
                        tick_epoch: tick.epoch,
                        tick_digit: tick.digit,
                        tick_quote: tick.quote,
                        dispatch_at,
                        ack_at: null,
                        settled_at: null,
                        entry_spot: null,
                        entry_digit: null,
                        entry_epoch: null,
                        entry_matches_signal_tick: null,
                        exit_spot: null,
                        exit_digit: null,
                        exit_epoch: null,
                        profit: null,
                        signal_to_dispatch_ms: round2((dispatch_perf as number) - tick.received_perf),
                        dispatch_to_ack_ms: null,
                        tick_to_ack_ms: null,
                        error: outcome.error,
                        note: 'Outcome unknown. Not retried. Checking the Deriv account.',
                    };
                    pushPurchase(record);
                    this.latency.signal_to_dispatch.push(round2((dispatch_perf as number) - tick.received_perf));
                    this.updateLatencySummaries();
                    this.updateStats({ purchases_uncertain: this.state.stats.purchases_uncertain + 1 });
                    this.setState({ decision: reason, last_error: outcome.error });
                    this.event('error', `Contract outcome unknown for signal ${signal_id} (${outcome.error}). No retry. Checking the Deriv account for a new contract.`);
                    void this.reconcileRecord(purchase_id, signal_id, {
                        symbol: this.symbol,
                        contract_type: this.contract_type,
                        barrier: this.barrier,
                        stake: this.stake,
                        since_epoch: Math.floor((dispatch_at as number) / 1000) - 3,
                        until_epoch: Math.floor(this.deps.now() / 1000) + 2,
                        known_ids: new Set(this.known_contract_ids),
                    });
                    return;
                }

                // A clear rejection from Deriv. The buy was not accepted.
                const code = outcome.error_code || 'REJECTED';
                if (RETRYABLE_QUOTE_ERRORS.has(code) && attempt === 1 && !this.stop_requested) {
                    this.event('warning', `Deriv rejected the buy (${code}). One retry with a fresh quote for the same signal.`);
                    continue;
                }
                const reason = `Deriv rejected the purchase: ${outcome.error || code}`;
                this.patchSignal(signal_id, { decision: 'rejected', reason_code: code, reason, purchase_id, ack_at });
                pushPurchase({
                    purchase_id,
                    signal_id,
                    contract_id: null,
                    status: 'rejected',
                    symbol: this.symbol,
                    contract_type: this.contract_type,
                    stake: this.stake,
                    buy_price: null,
                    payout: null,
                    proposal_id,
                    proposal_mode,
                    attempts: attempt,
                    signal_at: signal.at,
                    tick_epoch: tick.epoch,
                    tick_digit: tick.digit,
                    tick_quote: tick.quote,
                    dispatch_at,
                    ack_at,
                    settled_at: null,
                    entry_spot: null,
                    entry_digit: null,
                    entry_epoch: null,
                    entry_matches_signal_tick: null,
                    exit_spot: null,
                    exit_digit: null,
                    exit_epoch: null,
                    profit: null,
                    signal_to_dispatch_ms: round2((dispatch_perf as number) - tick.received_perf),
                    dispatch_to_ack_ms: round2(ack_perf - (dispatch_perf as number)),
                    tick_to_ack_ms: round2(ack_perf - tick.received_perf),
                    error: outcome.error,
                    note: null,
                });
                this.latency.signal_to_dispatch.push(round2((dispatch_perf as number) - tick.received_perf));
                this.latency.dispatch_to_ack.push(round2(ack_perf - (dispatch_perf as number)));
                this.latency.tick_to_ack.push(round2(ack_perf - tick.received_perf));
                this.updateLatencySummaries();
                this.updateStats({ purchases_rejected: this.state.stats.purchases_rejected + 1 });
                this.setState({ decision: reason, last_error: outcome.error || code });
                this.event('warning', `Purchase not accepted: ${reason}`);
                if (code === 'RateLimit') {
                    await this.requestStop(`Deriv rate limit reached: ${outcome.error || code}`);
                }
                return;
            }
        } finally {
            this.buying = false;
            if (this.stop_requested) this.maybeFinishStopping();
        }
    }

    private awaitBuy(promise: Promise<TPurchaseResult> | unknown): Promise<TBuyOutcome> {
        return new Promise(resolve => {
            let done = false;
            const timer = setTimeout(() => {
                if (done) return;
                done = true;
                resolve({
                    ok: false,
                    error: 'Deriv did not answer the buy request in time.',
                    error_code: 'PURCHASE_TIMEOUT',
                    error_source: 'timeout',
                    uncertain: true,
                });
            }, KFORCE_BUY_TIMEOUT_MS);
            Promise.resolve(promise)
                .then(result => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    const typed = result as TPurchaseResult;
                    if (typed && typed.ok) {
                        resolve({ ok: true, purchase: typed.purchase });
                        return;
                    }
                    const failure = (typed ?? {}) as { error?: string; error_code?: string; error_source?: string };
                    const source = failure.error_source || 'transport';
                    resolve({
                        ok: false,
                        error: failure.error || 'Deriv rejected the purchase.',
                        error_code: failure.error_code || 'REJECTED',
                        error_source: source,
                        // Only a Deriv error with a code proves that the buy was
                        // not accepted. A reply without a contract and without an
                        // error code (for example a missing `buy` field) leaves
                        // the outcome unknown.
                        uncertain: source !== 'api' || !failure.error_code,
                    });
                })
                .catch((error: unknown) => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    resolve({
                        ok: false,
                        error: error instanceof Error ? error.message : 'The purchase request failed.',
                        error_code: 'PURCHASE_ERROR',
                        error_source: 'transport',
                        uncertain: true,
                    });
                });
        });
    }

    private withTimeout<T>(promise: Promise<T> | T, timeout_ms: number, code: string): Promise<T> {
        return new Promise((resolve, reject) => {
            let done = false;
            const timer = setTimeout(() => {
                if (done) return;
                done = true;
                const error = new Error(code) as Error & { code?: string };
                error.code = code;
                reject(error);
            }, timeout_ms);
            Promise.resolve(promise)
                .then(value => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    resolve(value);
                })
                .catch(error => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    reject(error);
                });
        });
    }

    // ------------------------------------------------------------------
    // Unknown purchase reconciliation
    // ------------------------------------------------------------------

    private async reconcileRecord(purchase_id: string, signal_id: string, query: TKforceReconcileQuery): Promise<void> {
        let matches: TKforceReconcileMatch[] = [];
        try {
            matches = (await this.deps.reconcile(query)) || [];
        } catch (error) {
            this.event('warning', `The Deriv account check failed: ${error instanceof Error ? error.message : 'unknown error'}`);
            matches = [];
        }
        if (matches.length === 1) {
            const match = matches[0];
            this.known_contract_ids.add(match.contract_id);
            const buy_price = match.buy_price;
            const purchase = this.state.purchases.find(item => item.purchase_id === purchase_id);
            this.patchPurchase(purchase_id, {
                contract_id: match.contract_id,
                status: 'open',
                buy_price,
                stake: buy_price,
                note: 'Contract found in the Deriv account after an unknown buy response. Adopted without a retry.',
            });
            this.updateStats({
                purchases_confirmed: this.state.stats.purchases_confirmed + 1,
                trades: this.state.stats.trades + 1,
            });
            this.setState({ balance: round2(this.state.balance - buy_price), last_error: null });
            this.patchSignal(signal_id, {
                decision: 'dispatched',
                reason_code: 'reconciled',
                reason: `Deriv confirmed the contract by account reconciliation: contract ${match.contract_id}. K-FORCE did not resend the purchase.`,
                contract_id: match.contract_id,
            });
            this.event(
                'success',
                `Contract ${match.contract_id} was found in the Deriv account for signal ${signal_id}. K-FORCE did not retry the purchase.`
            );
            const tick_epoch = purchase?.tick_epoch ?? null;
            if (purchase) this.watchContractLifecycle(match.contract_id, signal_id, purchase_id, tick_epoch);
        } else {
            const note =
                matches.length > 1
                    ? `${matches.length} new contracts match this signal in the Deriv account. K-FORCE cannot safely choose one. Check Deriv.`
                    : 'No new contract was found for this signal in the Deriv account. K-FORCE did not retry the purchase.';
            this.patchPurchase(purchase_id, { note });
            this.patchSignal(signal_id, {
                decision: 'uncertain',
                reason_code: 'purchase_uncertain',
                reason: `${note} The signal will not be executed again.`,
            });
            this.event('warning', note);
        }
        if (this.stop_requested) this.maybeFinishStopping();
    }

    // ------------------------------------------------------------------
    // Contract entry and settlement
    // ------------------------------------------------------------------

    private watchContractLifecycle(
        contract_id: number,
        signal_id: string,
        purchase_id: string,
        // Kept for the caller signature; the signal tick is stored on the purchase record.
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        _tick_epoch?: number | null
    ): void {
        let cancel: (() => void) | null = null;
        cancel = this.deps.watchContract(
            contract_id,
            event => this.handleContractEvent(contract_id, signal_id, purchase_id, event, cancel),
            KFORCE_WATCH_TIMEOUT_MS
        );
        if (cancel) this.cancel_watchers.add(cancel);
    }

    private handleContractEvent(
        contract_id: number,
        signal_id: string,
        purchase_id: string,
        event: TKforceContractEvent,
        cancel: (() => void) | null
    ): void {
        const purchase = this.state.purchases.find(item => item.purchase_id === purchase_id);
        if (!purchase) return;

        if (event.type === 'entry') {
            const spot = event.entry.spot;
            if (spot === null) return;
            const digit = extractLastDigit(spot, this.pip_decimals);
            const entry_epoch = event.entry.epoch;
            const signal_epoch = purchase.tick_epoch;
            const matches = entry_epoch !== null && signal_epoch !== null ? entry_epoch === signal_epoch : null;
            const note =
                matches === true
                    ? `Deriv confirmed the entry tick on the signal tick (epoch ${signal_epoch}).`
                    : matches === false
                      ? `Deriv confirmed the entry on tick ${entry_epoch}, not on signal tick ${signal_epoch}.`
                      : 'Deriv reported the entry spot but no entry tick epoch. Exact-tick entry is not confirmed.';
            this.patchPurchase(purchase_id, {
                entry_spot: spot,
                entry_digit: digit,
                entry_epoch,
                entry_matches_signal_tick: matches,
                note,
            });
            this.event(
                'info',
                `Contract ${contract_id} entry: spot ${spot}, digit ${digit}, entry tick ${entry_epoch ?? 'not reported'}. Signal tick ${signal_epoch ?? 'unknown'}. ${
                    matches === true ? 'Same tick (server-confirmed).' : matches === false ? 'A later tick.' : 'Exact-tick entry not confirmed.'
                }`
            );
            return;
        }

        if (event.type === 'settled') {
            const settlement = event.settlement;
            const profit = settlement.profit;
            const won = profit > 0;
            const stake = purchase.stake;
            const returned = won ? round2(stake + profit) : 0;
            const payout = settlement.payout !== null && settlement.payout > 0 ? settlement.payout : won ? returned : 0;
            const exit_digit = settlement.exit_spot !== null ? extractLastDigit(settlement.exit_spot, this.pip_decimals) : null;
            this.patchPurchase(purchase_id, {
                status: won ? 'won' : 'lost',
                profit,
                payout,
                exit_spot: settlement.exit_spot,
                exit_digit,
                exit_epoch: settlement.exit_epoch,
                settled_at: this.deps.now(),
                note: purchase.note,
            });
            if (cancel) this.cancel_watchers.delete(cancel);
            const stats = this.state.stats;
            const match_entry = purchase.entry_matches_signal_tick;
            this.updateStats({
                settled: stats.settled + 1,
                wins: stats.wins + (won ? 1 : 0),
                losses: stats.losses + (won ? 0 : 1),
                realized_pnl: round2(stats.realized_pnl + profit),
                entry_matches_tick: stats.entry_matches_tick + (match_entry === true ? 1 : 0),
                entry_later_tick: stats.entry_later_tick + (match_entry === false ? 1 : 0),
                entry_unconfirmed: stats.entry_unconfirmed + (match_entry === null ? 1 : 0),
            });
            const currency = this.account?.currency ?? '';
            this.setState({
                balance: round2(this.state.balance + returned),
                decision: `Contract ${contract_id} settled: ${won ? 'won' : 'lost'} ${profit.toFixed(2)} ${currency}. Session P/L ${round2(stats.realized_pnl + profit).toFixed(2)} ${currency}.`,
            });
            this.event(
                won ? 'success' : 'warning',
                `Contract ${contract_id} settled: ${won ? 'won' : 'lost'} ${profit.toFixed(2)} ${currency} (entry spot ${purchase.entry_spot ?? 'not reported'}, exit spot ${settlement.exit_spot ?? 'not reported'}).`
            );
            const exit_spot = settlement.exit_spot;
            if (exit_spot !== null) {
                this.event('info', `Contract ${contract_id} exit spot ${exit_spot}${exit_digit !== null ? ` (digit ${exit_digit})` : ''}.`);
            }
            this.patchSignal(signal_id, {
                decision: 'dispatched',
                reason_code: 'settled',
                reason: `Contract ${contract_id} settled: ${won ? 'won' : 'lost'} ${profit.toFixed(2)} ${currency}.`,
            });
            if (this.stop_requested) {
                this.maybeFinishStopping();
                return;
            }
            const reason = this.stopReasonReached();
            if (reason) void this.requestStop(reason);
            return;
        }

        if (event.type === 'unconfirmed') {
            this.patchPurchase(purchase_id, {
                status: 'uncertain',
                note: `Settlement was not confirmed by Deriv: ${event.error} Check the contract in Deriv.`,
            });
            if (cancel) this.cancel_watchers.delete(cancel);
            const stats = this.state.stats;
            this.updateStats({
                purchases_uncertain: stats.purchases_uncertain + 1,
                entry_unconfirmed: stats.entry_unconfirmed + (purchase.entry_matches_signal_tick === null ? 1 : 0),
            });
            this.setState({ last_error: event.error });
            this.event('error', `Contract ${contract_id}: ${event.error} The contract stays real; check it in Deriv.`);
            if (this.stop_requested) {
                this.maybeFinishStopping();
            } else {
                const reason = this.stopReasonReached();
                if (reason) void this.requestStop(reason);
            }
        }
    }
}

const contract_label = (contract_type: string, barrier: number | null): string =>
    contractDisplayLabel(normaliseContractType(contract_type), barrier);

export const kforceEngine = new KforceEngine();

export default kforceEngine;
