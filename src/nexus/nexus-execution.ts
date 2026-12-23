/**
 * NEXUS real-time execution engine.
 *
 * This is separate from the AI research loop on purpose: Nexus approves a
 * strategy and the execution engine watches live ticks, evaluates the
 * approved entry condition immediately, and submits a trade without asking the
 * AI to analyse each tick.
 *
 * Safety: unique tick ids, one proposal id can only be bought once, fresh
 * signals only, backend authorization before every purchase, risk limits on
 * every attempt, and an emergency STOP that blocks all new purchases while
 * open contracts are still monitored to settlement.
 */
import {
    authorizeNexusTrade,
    recordNexusRiskEvent,
    recordNexusTrade,
    type TNexusAuthorizeInput,
    type TNexusAuthorizeResult,
} from '@/nexus/nexus-api';
import { api_base } from '@/external/bot-skeleton';
import { waitForContractUpdate } from '@/pages/analysis-centre/contract-monitor';
import { buyProposal, requestProposal, type TProposal } from '@/pages/trading-tools/trading-api';
import type { TInstrument } from '@/pages/trading-tools/trading-tools-utils';
import { subscribeToLiveTicks, type TLiveTick, type TLiveTickStatus } from '@/utils/live-ticks';

export type TNexusExecutionMode = 'standard' | 'fast' | 'super';
export type TNexusExecutionStatus = 'idle' | 'running' | 'paused' | 'stopping' | 'stopped' | 'error';

export type TNexusStrategyInput = {
    id: string;
    name: string;
    market: string;
    contract_type: string;
    entry_conditions: { kind: string; barrier?: number };
    exit_conditions?: { duration_ticks?: number };
    barrier: number | string | null;
    stake_config?: { initial_stake?: number; max_stake?: number };
    recovery_rules?: { enabled?: boolean; multiplier?: number; max_steps?: number };
    risk_limits?: Record<string, number>;
    status: string;
    version: string;
};

export type TNexusExecutionConfig = {
    strategy: TNexusStrategyInput;
    account: { loginid: string; currency: string; balance: number; is_demo: boolean; real_authorized: boolean };
    symbol: string;
    contract_type: string;
    pip_size: number;
    initial_stake: number;
    max_stake: number;
    take_profit: number;
    stop_loss: number;
    max_consecutive_losses: number;
    max_trades: number;
    max_open_contracts: number;
    max_daily_loss: number;
    execution_mode: TNexusExecutionMode;
    allow_recovery: boolean;
    autonomous?: boolean;
    max_exposure?: number;
    max_balance_percent?: number;
    today_pnl?: number;
    ai_decision_latency_ms?: number | null;
};

export type TNexusOpenContract = {
    contract_id: number;
    stake: number;
    symbol: string;
    contract_type: string;
    opened_at: number;
    opened_perf: number;
};

export type TNexusStageTiming = {
    tick_id: string;
    tick_epoch: number;
    signal_id: string;
    tick_received_at: number;
    tick_received_perf: number;
    signal_generated_at: number;
    proposal_requested_perf: number;
    proposal_received_perf: number;
    buy_requested_perf: number;
    buy_confirmed_perf: number;
    contract_opened_at: number;
    contract_opened_perf: number;
    contract_settled_at: number | null;
    contract_settled_perf: number | null;
    eval_ms: number;
    proposal_request_ms: number;
    proposal_response_ms: number;
    buy_ack_ms: number;
    signal_to_purchase_ms: number;
    total_execution_ms: number;
    stale_signal_rejected?: boolean;
    outcome: 'confirmed' | 'rejected' | 'settled';
    reject_reason?: string;
    contract_id?: number;
    proposal_id?: string;
    stake: number;
    profit?: number | null;
    payout?: number | null;
};

export type TNexusLatencySummary = {
    samples: number;
    average_ms: number | null;
    median_ms: number | null;
    p95_ms: number | null;
};

export type TNexusEngineEvent = { at: number; level: 'info' | 'success' | 'warning' | 'error'; message: string };

export type TNexusEngineSnapshot = {
    status: TNexusExecutionStatus;
    stop_reason: string | null;
    mode: TNexusExecutionMode;
    strategy_id: string | null;
    strategy_name: string | null;
    symbol: string | null;
    contract_type: string | null;
    currency: string | null;
    is_demo: boolean;
    loginid: string | null;
    balance: number;
    starting_balance: number;
    realized_pnl: number;
    today_pnl: number;
    trades: number;
    wins: number;
    losses: number;
    consecutive_losses: number;
    open_contracts: TNexusOpenContract[];
    current_stake: number;
    tick_status: TLiveTickStatus | 'idle';
    last_tick: { epoch: number; quote: number; digit: number; received_at: number } | null;
    last_signal: { tick_id: string; at: number; expires_at: number; stake: number; matched: boolean; reason: string } | null;
    last_error: string | null;
    missed_ticks: number;
    skipped_ticks: number;
    rejected_purchases: number;
    duplicate_ticks_blocked: number;
    duplicate_purchases_blocked: number;
    stale_signals: number;
    queued_ticks: number;
    events: TNexusEngineEvent[];
    telemetry_log: TNexusStageTiming[];
    last_timing: TNexusStageTiming | null;
    latency_summary: {
        tick_to_signal_ms: TNexusLatencySummary;
        proposal_response_ms: TNexusLatencySummary;
        buy_ack_ms: TNexusLatencySummary;
        signal_to_purchase_ms: TNexusLatencySummary;
        total_execution_ms: TNexusLatencySummary;
        tick_receive_to_eval_ms: TNexusLatencySummary;
    };
    last_ai_decision_latency_ms: number | null;
    autonomous: boolean;
    decision: string;
    max_exposure: number;
    max_balance_percent: number;
    trades_limit: number;
};

export type TNexusEngineDeps = {
    subscribeTicks: typeof subscribeToLiveTicks;
    requestProposal: typeof requestProposal;
    buyProposal: typeof buyProposal;
    waitForContractUpdate: typeof waitForContractUpdate;
    authorizeTrade: (input: TNexusAuthorizeInput, account_id?: string) => Promise<TNexusAuthorizeResult>;
    recordTrade: typeof recordNexusTrade;
    recordRiskEvent: typeof recordNexusRiskEvent;
    getApi: () => unknown;
};

const defaultDeps: TNexusEngineDeps = {
    subscribeTicks: subscribeToLiveTicks,
    requestProposal,
    buyProposal,
    waitForContractUpdate,
    authorizeTrade: authorizeNexusTrade,
    recordTrade: recordNexusTrade,
    recordRiskEvent: recordNexusRiskEvent,
    getApi: () => api_base.api,
};

export const SIGNAL_TTL_MS = 1500;
export const EXECUTION_TIMEOUT_MS = 12000;
export const MAX_QUEUED_TICKS = 20;
const RETRYABLE_QUOTE_ERRORS = new Set(['PriceMoved', 'InvalidContractProposal', 'ContractBuyValidationError']);
const BARRIER_CONTRACTS = new Set(['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF']);

const perfNow = (): number =>
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

export const summariseLatency = (values: number[]): TNexusLatencySummary => {
    const sorted = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b);
    if (!sorted.length) return { samples: 0, average_ms: null, median_ms: null, p95_ms: null };
    const round = (value: number) => Math.round(value * 100) / 100;
    const percentile = (fraction: number) => {
        const position = (sorted.length - 1) * fraction;
        const base = Math.floor(position);
        const rest = position - base;
        const next = sorted[Math.min(sorted.length - 1, base + 1)];
        return sorted[base] + (next - sorted[base]) * rest;
    };
    return {
        samples: sorted.length,
        average_ms: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
        median_ms: round(percentile(0.5)),
        p95_ms: round(percentile(0.95)),
    };
};

export const extractDigit = (quote: number, pip_size: number): number => {
    const safe_pip = Number(pip_size) > 0 ? Number(pip_size) : 0.01;
    const whole = Math.round(Number(quote) / safe_pip);
    return ((whole % 10) + 10) % 10;
};

export const entryConditionMatches = (
    condition: TNexusStrategyInput['entry_conditions'],
    observation: { digit: number; price: number; prev_price?: number }
): boolean => {
    if (!condition || typeof condition !== 'object') return false;
    const barrier = Number(condition.barrier);
    switch (condition.kind) {
        case 'every_tick':
            return true;
        case 'digit_over':
            return observation.digit > barrier;
        case 'digit_under':
            return observation.digit < barrier;
        case 'digit_even':
            return observation.digit % 2 === 0;
        case 'digit_odd':
            return observation.digit % 2 === 1;
        case 'digit_matches':
            return observation.digit === barrier;
        case 'digit_differs':
            return observation.digit !== barrier;
        case 'rise':
            return typeof observation.prev_price === 'number' && observation.price > observation.prev_price;
        case 'fall':
            return typeof observation.prev_price === 'number' && observation.price < observation.prev_price;
        default:
            return false;
    }
};

const emptySnapshot = (): TNexusEngineSnapshot => ({
    status: 'idle',
    stop_reason: null,
    mode: 'standard',
    strategy_id: null,
    strategy_name: null,
    symbol: null,
    contract_type: null,
    currency: null,
    is_demo: true,
    loginid: null,
    balance: 0,
    starting_balance: 0,
    realized_pnl: 0,
    today_pnl: 0,
    trades: 0,
    wins: 0,
    losses: 0,
    consecutive_losses: 0,
    open_contracts: [],
    current_stake: 0,
    tick_status: 'idle',
    last_tick: null,
    last_signal: null,
    last_error: null,
    missed_ticks: 0,
    skipped_ticks: 0,
    rejected_purchases: 0,
    duplicate_ticks_blocked: 0,
    duplicate_purchases_blocked: 0,
    stale_signals: 0,
    queued_ticks: 0,
    events: [],
    telemetry_log: [],
    last_timing: null,
    latency_summary: {
        tick_to_signal_ms: summariseLatency([]),
        proposal_response_ms: summariseLatency([]),
        buy_ack_ms: summariseLatency([]),
        signal_to_purchase_ms: summariseLatency([]),
        total_execution_ms: summariseLatency([]),
        tick_receive_to_eval_ms: summariseLatency([]),
    },
    last_ai_decision_latency_ms: null,
    autonomous: false,
    decision: 'Engine idle. No session is authorised.',
    max_exposure: 0,
    max_balance_percent: 0,
    trades_limit: 0,
});

export class NexusExecutionEngine {
    private deps: TNexusEngineDeps;
    private listeners = new Set<() => void>();
    private state: TNexusEngineSnapshot = emptySnapshot();
    private config: TNexusExecutionConfig | null = null;
    private unsubscribe: (() => void) | null = null;
    private last_epoch = -Infinity;
    private fast_skip_next = false;
    private buying = false;
    private stop_requested = false;
    private queue: TLiveTick[] = [];
    private prev_price: number | undefined;
    private processed_tick_ids = new Set<string>();
    private signal_seq = 0;
    private settlement_watchers = new Set<number>();

    constructor(deps: Partial<TNexusEngineDeps> = {}) {
        this.deps = { ...defaultDeps, ...deps };
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    getSnapshot = (): TNexusEngineSnapshot => this.state;

    private setState(patch: Partial<TNexusEngineSnapshot>) {
        this.state = { ...this.state, ...patch };
        this.listeners.forEach(listener => listener());
    }

    private event(level: TNexusEngineEvent['level'], message: string) {
        const entry = { at: Date.now(), level, message };
        this.setState({ events: [entry, ...this.state.events].slice(0, 80) });
    }

    private recomputeLatency(log: TNexusStageTiming[]) {
        const confirmed = log.filter(item => item.outcome !== 'rejected' || item.contract_id !== undefined);
        return {
            tick_to_signal_ms: summariseLatency(log.map(item => item.eval_ms)),
            proposal_response_ms: summariseLatency(log.filter(item => item.proposal_response_ms > 0).map(item => item.proposal_response_ms)),
            buy_ack_ms: summariseLatency(log.filter(item => item.buy_ack_ms > 0).map(item => item.buy_ack_ms)),
            signal_to_purchase_ms: summariseLatency(confirmed.map(item => item.signal_to_purchase_ms)),
            total_execution_ms: summariseLatency(confirmed.map(item => item.total_execution_ms)),
            tick_receive_to_eval_ms: summariseLatency(log.map(item => item.eval_ms)),
        };
    }

    private appendTiming(row: TNexusStageTiming) {
        const telemetry_log = [row, ...this.state.telemetry_log].slice(0, 100);
        this.setState({
            telemetry_log,
            last_timing: row,
            latency_summary: this.recomputeLatency(telemetry_log),
        });
    }

    private updateTiming(contract_id: number, patch: Partial<TNexusStageTiming>) {
        const telemetry_log = this.state.telemetry_log.map(row => (row.contract_id === contract_id ? { ...row, ...patch } : row));
        this.setState({ telemetry_log, latency_summary: this.recomputeLatency(telemetry_log) });
    }

    private currentStake(losses: number = this.state.consecutive_losses): number {
        const config = this.config;
        if (!config) return 0;
        let stake = config.initial_stake;
        const recovery = config.strategy.recovery_rules;
        if (config.allow_recovery && recovery?.enabled && losses > 0) {
            const max_steps = Math.max(0, Math.round(Number(recovery.max_steps) || 0));
            const multiplier = Number(recovery.multiplier) || 2;
            if (max_steps > 0 && losses <= max_steps && multiplier > 1) {
                stake = Math.min(config.max_stake, config.initial_stake * multiplier ** losses);
            }
        }
        return Math.round(stake * 100) / 100;
    }

    private openExposure(): number {
        return this.state.open_contracts.reduce((sum, item) => sum + item.stake, 0);
    }

    private stopReasonAfterState(): string | null {
        const config = this.config;
        if (!config) return null;
        const state = this.state;
        if (state.balance <= 0) return 'The account balance is used up.';
        if (config.take_profit > 0 && state.realized_pnl >= config.take_profit) return `Take profit reached (+${state.realized_pnl.toFixed(2)} ${config.account.currency}).`;
        if (config.stop_loss > 0 && state.realized_pnl <= -config.stop_loss) return `Stop loss reached (${state.realized_pnl.toFixed(2)} ${config.account.currency}).`;
        if (config.max_consecutive_losses > 0 && state.consecutive_losses >= config.max_consecutive_losses) return `${config.max_consecutive_losses} consecutive losses reached.`;
        if (state.trades >= config.max_trades) return `Maximum trades for this session reached (${config.max_trades}).`;
        const today_pnl = config.today_pnl ?? 0;
        if (config.max_daily_loss > 0 && today_pnl <= -config.max_daily_loss) return `Maximum daily loss reached (${today_pnl.toFixed(2)} ${config.account.currency}).`;
        return null;
    }

    private finishSession(status: 'stopped' | 'error', reason: string) {
        if (this.unsubscribe) {
            try {
                this.unsubscribe();
            } catch {
                // Ignore cleanup errors.
            }
            this.unsubscribe = null;
        }
        this.buying = false;
        this.queue = [];
        this.setState({ status, stop_reason: reason, open_contracts: this.state.open_contracts, queued_ticks: 0, tick_status: 'idle', decision: `Session ended: ${reason}` });
        this.event(status === 'error' ? 'error' : 'info', `Session ended: ${reason}`);
    }

    private maybeFinishStopping() {
        if (!this.stop_requested) return;
        if (this.buying || this.state.open_contracts.length > 0) return;
        this.finishSession('stopped', this.state.stop_reason || 'Session stopped.');
    }

    /** Emergency STOP: no new purchases, open contracts are still monitored. */
    stop(reason = 'Emergency STOP pressed. No new purchases will be sent.'): void {
        if (this.state.status === 'idle' || this.state.status === 'stopped' || this.state.status === 'error') return;
        this.stop_requested = true;
        this.fast_skip_next = false;
        this.queue = [];
        this.setState({ status: 'stopping', stop_reason: reason, queued_ticks: 0, decision: reason });
        this.event('warning', reason);
        this.maybeFinishStopping();
    }

    pause(): void {
        if (this.state.status !== 'running') return;
        this.setState({ status: 'paused', decision: 'Session paused. New signals are blocked; open contracts stay monitored.' });
        this.event('info', 'Session paused. New signals are blocked; open contracts stay monitored.');
    }

    resume(): void {
        if (this.state.status !== 'paused') return;
        this.setState({ status: 'running', decision: 'Session resumed. Waiting for the next qualifying tick.' });
        this.event('info', 'Session resumed.');
    }

    reset(): void {
        if (this.state.status === 'running' || this.state.status === 'paused' || this.state.status === 'stopping') return;
        if (this.unsubscribe) {
            try {
                this.unsubscribe();
            } catch {
                // Ignore.
            }
            this.unsubscribe = null;
        }
        this.config = null;
        this.state = emptySnapshot();
        this.listeners.forEach(listener => listener());
    }

    start(config: TNexusExecutionConfig): { ok: true } | { ok: false; error: string } {
        if (this.state.status === 'running' || this.state.status === 'paused' || this.state.status === 'stopping') {
            return { ok: false, error: 'A session is already active. Stop it before starting another.' };
        }
        if (!config.strategy || config.strategy.status !== 'approved') {
            return { ok: false, error: 'Only a strategy approved by an unseen-data backtest can trade. Run and approve a strategy first.' };
        }
        if (!config.account.is_demo && !config.account.real_authorized) {
            return { ok: false, error: 'Real-account trading needs explicit real-account authorization. Use the demo account by default.' };
        }
        if (!Number.isFinite(config.initial_stake) || config.initial_stake <= 0 || config.initial_stake > config.max_stake) {
            return { ok: false, error: 'The initial stake must be greater than 0 and no more than the maximum stake.' };
        }
        if (!config.account.currency) return { ok: false, error: 'The Deriv account currency is missing.' };
        if (config.strategy.market !== config.symbol || config.strategy.contract_type !== config.contract_type) {
            return { ok: false, error: 'The selected market and contract must match the approved strategy.' };
        }
        if (!this.deps.getApi()) {
            return { ok: false, error: 'Deriv is not connected. Open the trading socket and sign in first.' };
        }
        this.config = config;
        this.state = {
            ...emptySnapshot(),
            status: 'running',
            mode: config.execution_mode,
            strategy_id: config.strategy.id,
            strategy_name: config.strategy.name,
            symbol: config.symbol,
            contract_type: config.contract_type,
            currency: config.account.currency.toUpperCase(),
            is_demo: config.account.is_demo,
            loginid: config.account.loginid,
            balance: config.account.balance,
            starting_balance: config.account.balance,
            today_pnl: config.today_pnl || 0,
            current_stake: this.currentStake(),
            tick_status: 'connecting',
            last_ai_decision_latency_ms: config.ai_decision_latency_ms ?? null,
            autonomous: config.autonomous === true,
            decision: 'Session authorised. Waiting for live ticks.',
            max_exposure: Math.max(0, Number(config.max_exposure) || 0),
            max_balance_percent: Math.max(0, Number(config.max_balance_percent) || 0),
            trades_limit: Math.max(0, Math.round(Number(config.max_trades) || 0)),
        };
        this.last_epoch = -Infinity;
        this.fast_skip_next = false;
        this.buying = false;
        this.stop_requested = false;
        this.queue = [];
        this.prev_price = undefined;
        this.processed_tick_ids = new Set();
        this.settlement_watchers = new Set();
        this.event('info', `NEXUS started in ${config.execution_mode.toUpperCase()} mode on ${config.symbol} (${config.account.is_demo ? 'demo' : 'real'} account ${config.account.loginid}).`);
        this.unsubscribe = this.deps.subscribeTicks([config.symbol], {
            onTick: tick => this.handleTick(tick),
            onStatus: (_symbol, status) => {
                if (this.state.status === 'idle' || this.state.status === 'stopped') return;
                this.setState({ tick_status: status });
            },
            onError: (_symbol, message) => {
                this.setState({ last_error: message });
                this.event('error', `Market data error: ${message}`);
            },
        });
        return { ok: true };
    }

    private tickId(tick: TLiveTick): string {
        // tick.id is the Deriv subscription id and is identical on every tick
        // of one stream. The server epoch identifies the tick itself.
        const epoch = Number(tick.epoch);
        if (Number.isFinite(epoch)) return `${tick.symbol}:${epoch}`;
        return `${tick.symbol}:${tick.received_at}`;
    }

    private handleTick(tick: TLiveTick) {
        const config = this.config;
        if (!config) return;
        if (this.state.status !== 'running' && this.state.status !== 'paused') return;
        const id = this.tickId(tick);
        if (tick.epoch <= this.last_epoch || this.processed_tick_ids.has(id)) {
            this.setState({ duplicate_ticks_blocked: this.state.duplicate_ticks_blocked + 1 });
            return;
        }
        this.last_epoch = tick.epoch;
        const digit = extractDigit(tick.price, config.pip_size);
        const prev = this.prev_price;
        this.prev_price = tick.price;
        this.setState({ last_tick: { epoch: tick.epoch, quote: tick.price, digit, received_at: tick.received_at } });
        if (this.state.status === 'paused') return;
        if (this.stop_requested) return;

        if (config.execution_mode === 'fast' && this.fast_skip_next) {
            this.fast_skip_next = false;
            this.setState({ skipped_ticks: this.state.skipped_ticks + 1 });
            this.event('info', `FAST skipped tick ${tick.epoch} as configured.`);
            return;
        }
        if (config.execution_mode === 'super' && this.buying) {
            if (this.queue.length < MAX_QUEUED_TICKS) {
                this.queue.push(tick);
                this.setState({ queued_ticks: this.queue.length });
            } else {
                this.setState({ missed_ticks: this.state.missed_ticks + 1 });
                this.event('warning', 'Tick queue is full; an eligible tick was missed.');
            }
            return;
        }
        if (this.buying && config.execution_mode !== 'super') {
            // Standard mode waits for settlement; while buying there is no open
            // contract yet, so count the tick as missed.
            if (entryConditionMatches(config.strategy.entry_conditions, { digit, price: tick.price, prev_price: prev })) {
                this.setState({ missed_ticks: this.state.missed_ticks + 1 });
            }
            return;
        }
        this.evaluateTick(tick, digit, prev, false);
    }

    private evaluateTick(tick: TLiveTick, digit: number, prev_price: number | undefined, from_queue: boolean) {
        const config = this.config;
        if (!config) return;
        if (this.state.status !== 'running') return;
        const tick_id = this.tickId(tick);
        if (this.processed_tick_ids.has(tick_id)) {
            this.setState({ duplicate_purchases_blocked: this.state.duplicate_purchases_blocked + 1 });
            return;
        }
        const eval_perf = perfNow();
        const eval_ms = Math.max(0, Math.round((eval_perf - tick.received_perf) * 100) / 100);
        const matched = entryConditionMatches(config.strategy.entry_conditions, { digit, price: tick.price, prev_price });

        if (!matched) {
            const barrier_text = config.strategy.entry_conditions.barrier !== undefined ? ` ${config.strategy.entry_conditions.barrier}` : '';
            const waiting = `Waiting for ${config.strategy.entry_conditions.kind}${barrier_text}. Last digit ${digit} does not qualify. No trade is justified on this tick.`;
            this.setState({
                decision: waiting,
                ...(this.state.last_signal
                    ? { last_signal: { ...this.state.last_signal, matched: false, reason: `Waiting for ${config.strategy.entry_conditions.kind}${barrier_text} entry condition.` } }
                    : {}),
            });
            if (from_queue) this.drainQueue();
            return;
        }

        const blockReason = (reason: string, count: 'missed' | 'skipped') => {
            this.setState({
                decision: reason,
                last_signal: { tick_id, at: Date.now(), expires_at: Date.now(), stake: 0, matched: true, reason },
                missed_ticks: count === 'missed' ? this.state.missed_ticks + 1 : this.state.missed_ticks,
                skipped_ticks: count === 'skipped' ? this.state.skipped_ticks + 1 : this.state.skipped_ticks,
            });
            this.event('warning', reason);
            if (from_queue) this.drainQueue();
        };

        if (config.execution_mode !== 'super' && this.state.open_contracts.length > 0) {
            return blockReason(`${config.execution_mode.toUpperCase()} waits for the open contract to settle. Eligible tick ${tick.epoch} missed.`, 'missed');
        }
        if (this.state.open_contracts.length >= config.max_open_contracts) {
            return blockReason(`Maximum open contracts (${config.max_open_contracts}) reached. Eligible tick ${tick.epoch} skipped.`, 'skipped');
        }
        if (this.buying) {
            if (config.execution_mode === 'super') {
                this.queue.push(tick);
                this.setState({ queued_ticks: this.queue.length });
                return;
            }
            return blockReason('A purchase is already in progress.', 'missed');
        }
        const stop_reason = this.stopReasonAfterState();
        if (stop_reason) {
            this.requestStop(stop_reason);
            return;
        }
        const stake = this.currentStake();
        if (config.max_exposure && config.max_exposure > 0 && this.openExposure() + stake > config.max_exposure) {
            return blockReason(`Session exposure limit (${config.max_exposure} ${config.account.currency}) would be exceeded. Eligible tick ${tick.epoch} skipped.`, 'skipped');
        }
        if (config.max_balance_percent && config.max_balance_percent > 0 && stake > (this.state.balance * config.max_balance_percent) / 100) {
            return blockReason(`Next stake ${stake} ${config.account.currency} exceeds ${config.max_balance_percent}% of the available balance.`, 'missed');
        }
        if (stake > config.max_stake || stake > config.account.balance || stake > this.state.balance) {
            return blockReason(`Next stake ${stake} ${config.account.currency} exceeds the balance or maximum stake.`, 'missed');
        }
        if (config.max_daily_loss > 0 && this.state.today_pnl <= -config.max_daily_loss) {
            return blockReason(`Maximum daily loss (${config.max_daily_loss} ${config.account.currency}) reached.`, 'missed');
        }

        // Signal generation is local and immediate. The proposal and purchase
        // follow at once; the AI is not called for individual ticks.
        const current_perf = perfNow();
        const received_perf = Number.isFinite(tick.received_perf) ? tick.received_perf : current_perf - 0;
        const signal_id = `sig_${config.strategy.id}_${tick.epoch}_${(this.signal_seq += 1)}`;
        const signal_at = Date.now();
        const expires_at = signal_at + SIGNAL_TTL_MS;
        this.processed_tick_ids.add(tick_id);
        if (config.execution_mode === 'fast') this.fast_skip_next = true;
        this.setState({
            decision: `Signal matched on tick ${tick.epoch}: ${config.strategy.entry_conditions.kind} condition. Preparing the purchase.`,
            last_signal: { tick_id, at: signal_at, expires_at, stake, matched: true, reason: `${config.strategy.entry_conditions.kind} condition matched on tick ${tick.epoch}.` },
        });
        void this.executePurchase({ tick, tick_id, signal_id, digest: digit, eval_ms, eval_perf, received_perf, stake, expires_at, signal_at, from_queue });
    }

    private async executePurchase(args: {
        tick: TLiveTick;
        tick_id: string;
        signal_id: string;
        digest: number;
        eval_ms: number;
        eval_perf: number;
        received_perf: number;
        stake: number;
        expires_at: number;
        signal_at: number;
        from_queue: boolean;
    }) {
        const config = this.config;
        if (!config || this.stop_requested || this.state.status !== 'running') {
            if (args.from_queue) this.drainQueue();
            return;
        }
        const { tick, tick_id, signal_id, stake, expires_at, signal_at, received_perf, eval_ms, eval_perf } = args;
        this.buying = true;
        const duration = Math.max(1, Math.round(Number(config.strategy.exit_conditions?.duration_ticks) || 1));
        const barrier = BARRIER_CONTRACTS.has(config.contract_type) ? Number(config.strategy.barrier) : null;
        const instrument: TInstrument = {
            symbol: config.symbol,
            contract_type: config.contract_type,
            stake: stake.toFixed(2),
            duration: String(duration),
            duration_unit: 't',
            prediction: barrier !== null && Number.isFinite(barrier) ? String(barrier) : '',
        };
        const makeTiming = (
            proposal: { requested_perf: number; received_perf: number; id?: string } | null,
            buy: { requested_perf: number; confirmed_perf: number } | null,
            outcome: TNexusStageTiming['outcome'],
            reject_reason?: string,
            contract_id?: number
        ): TNexusStageTiming => {
            const buy_requested_perf = buy?.requested_perf ?? perfNow();
            const buy_confirmed_perf = buy?.confirmed_perf ?? perfNow();
            const signal_to_purchase_ms = buy ? Math.max(0, Math.round((buy_confirmed_perf - eval_perf) * 100) / 100) : 0;
            return {
                tick_id,
                tick_epoch: tick.epoch,
                signal_id,
                tick_received_at: tick.received_at,
                tick_received_perf: received_perf,
                signal_generated_at: signal_at,
                proposal_requested_perf: proposal?.requested_perf ?? 0,
                proposal_received_perf: proposal ? proposal.received_perf : 0,
                buy_requested_perf,
                buy_confirmed_perf,
                contract_opened_at: contract_id !== undefined ? Date.now() : 0,
                contract_opened_perf: contract_id !== undefined ? buy_confirmed_perf : 0,
                contract_settled_at: null,
                contract_settled_perf: null,
                eval_ms,
                proposal_request_ms: proposal ? Math.max(0, Math.round((proposal.received_perf - proposal.requested_perf) * 100) / 100) : 0,
                proposal_response_ms: proposal ? Math.max(0, Math.round((proposal.received_perf - proposal.requested_perf) * 100) / 100) : 0,
                buy_ack_ms: buy ? Math.max(0, Math.round((buy.confirmed_perf - buy.requested_perf) * 100) / 100) : 0,
                signal_to_purchase_ms,
                total_execution_ms: buy ? Math.max(0, Math.round((buy_confirmed_perf - received_perf) * 100) / 100) : 0,
                outcome,
                reject_reason,
                contract_id,
                proposal_id: proposal?.id,
                stake,
            };
        };

        const reject = async (reason: string, code?: string, timing?: TNexusStageTiming) => {
            this.setState({
                rejected_purchases: this.state.rejected_purchases + 1,
                last_error: reason,
                last_signal: { tick_id, at: signal_at, expires_at, stake, matched: true, reason },
            });
            this.event('warning', `Purchase not sent: ${reason}`);
            if (timing) this.appendTiming(timing);
            await this.deps.recordRiskEvent('purchase_rejected', { reason, code: code || null, symbol: config.symbol, stake, execution_mode: config.execution_mode }, config.account.loginid);
            if (code === 'RateLimit') this.requestStop(`Deriv rate limit: ${reason}`);
        };

        let proposal_timing: { requested_perf: number; received_perf: number; id?: string } | null = null;
        let buy_timing: { requested_perf: number; confirmed_perf: number } | null = null;
        try {
            let proposal: TProposal | null = null;
            let attempts = 0;
            while (attempts < 2 && !proposal) {
                attempts += 1;
                if (Date.now() > expires_at) {
                    this.setState({ stale_signals: this.state.stale_signals + 1 });
                    await reject('The signal expired before a fresh proposal was ready.', 'STALE_SIGNAL', makeTiming(proposal_timing, null, 'rejected', 'STALE_SIGNAL'));
                    return;
                }
                const requested_perf = perfNow();
                const quote = await Promise.race([
                    this.deps.requestProposal(instrument, config.account.currency),
                    new Promise<never>((_, rejectPromise) => setTimeout(() => rejectPromise(new Error('Proposal request timed out.')), EXECUTION_TIMEOUT_MS)),
                ]).catch(error => ({ ok: false as const, error: error instanceof Error ? error.message : 'Proposal request failed.', error_code: 'PROPOSAL_TIMEOUT' }));
                const received_perf = perfNow();
                proposal_timing = { requested_perf, received_perf, id: quote.ok ? quote.proposal.id : undefined };
                if (quote.ok) {
                    proposal = quote.proposal;
                    break;
                }
                const retryable = !!quote.error_code && RETRYABLE_QUOTE_ERRORS.has(quote.error_code);
                if (!retryable || attempts >= 2) {
                    await reject(quote.error || 'Deriv rejected the proposal request.', quote.error_code, makeTiming(proposal_timing, null, 'rejected', quote.error_code || quote.error));
                    return;
                }
            }
            if (!proposal) {
                await reject('Deriv did not return a valid proposal.', 'NO_PROPOSAL', makeTiming(proposal_timing, null, 'rejected', 'NO_PROPOSAL'));
                return;
            }
            // Never buy a stale or expired proposal.
            if (Date.now() > expires_at) {
                this.setState({ stale_signals: this.state.stale_signals + 1 });
                await reject('The signal expired before the purchase could be authorised.', 'STALE_SIGNAL', makeTiming(proposal_timing, null, 'rejected', 'STALE_SIGNAL'));
                return;
            }
            if (!(proposal.ask_price > 0) || proposal.ask_price > config.account.balance) {
                await reject('The Deriv quote price is above the available balance.', 'BALANCE_OR_QUOTE', makeTiming(proposal_timing, null, 'rejected', 'BALANCE_OR_QUOTE'));
                return;
            }
            if (this.stop_requested || this.state.status !== 'running') {
                this.event('info', 'STOP blocked the purchase after the quote arrived.');
                return;
            }
            // Independent backend validation before every purchase.
            const authorize_input: TNexusAuthorizeInput = {
                account_id: config.account.loginid,
                currency: config.account.currency.toUpperCase(),
                symbol: config.symbol,
                contract_type: config.contract_type,
                barrier: barrier !== null && Number.isFinite(barrier) ? barrier : null,
                stake,
                max_stake: config.max_stake,
                open_positions: this.state.open_contracts.length,
                open_exposure: this.openExposure(),
                max_open_contracts: config.max_open_contracts,
                session_pnl: this.state.realized_pnl,
                daily_pnl: this.state.today_pnl,
                daily_loss_limit: config.max_daily_loss,
                stop_loss: config.stop_loss,
                take_profit: config.take_profit,
                expires_at,
                real_authorized: config.account.real_authorized,
                strategy_id: config.strategy.id,
                signal_id,
                execution_mode: config.execution_mode,
                max_exposure: config.max_exposure && config.max_exposure > 0 ? config.max_exposure : undefined,
                max_balance_percent: config.max_balance_percent && config.max_balance_percent > 0 ? config.max_balance_percent : undefined,
                max_consecutive_losses: config.max_consecutive_losses,
                consecutive_losses: this.state.consecutive_losses,
                max_trades: config.max_trades,
                trades_done: this.state.trades,
                autonomous: config.autonomous === true,
            };
            let authorization: TNexusAuthorizeResult;
            try {
                authorization = await this.deps.authorizeTrade(authorize_input, config.account.loginid);
            } catch (auth_error) {
                authorization = { authorized: false, error: auth_error instanceof Error ? auth_error.message : 'Backend authorization failed.' };
            }
            if (!authorization.authorized) {
                await reject(authorization.error || 'The backend rejected the purchase.', (authorization as { code?: string }).code, makeTiming(proposal_timing, null, 'rejected', (authorization as { code?: string }).code || 'NOT_AUTHORIZED'));
                return;
            }
            if (this.stop_requested || this.state.status !== 'running') {
                this.event('info', 'STOP blocked the purchase before it was sent.');
                return;
            }
            if (Date.now() > expires_at) {
                this.setState({ stale_signals: this.state.stale_signals + 1 });
                await reject('The signal expired during authorization.', 'STALE_SIGNAL', makeTiming(proposal_timing, null, 'rejected', 'STALE_SIGNAL'));
                return;
            }
            const buy_requested_perf = perfNow();
            const bought = await Promise.race([
                this.deps.buyProposal(proposal, {
                    account: config.account.loginid,
                    currency: config.account.currency,
                    source: 'signal-trader',
                    symbol: config.symbol,
                    contract_type: config.contract_type,
                }),
                new Promise<never>((_, rejectPromise) => setTimeout(() => rejectPromise(new Error('Purchase request timed out.')), EXECUTION_TIMEOUT_MS)),
            ]).catch(error => ({ ok: false as const, error: error instanceof Error ? error.message : 'Purchase request failed.', error_code: 'PURCHASE_TIMEOUT' }));
            const buy_confirmed_perf = perfNow();
            if (!bought.ok) {
                if (bought.error_code === 'DuplicatePurchaseBlocked') {
                    this.setState({ duplicate_purchases_blocked: this.state.duplicate_purchases_blocked + 1 });
                }
                buy_timing = { requested_perf: buy_requested_perf, confirmed_perf: buy_confirmed_perf };
                await reject(bought.error || 'Deriv rejected the purchase.', bought.error_code, makeTiming(proposal_timing, buy_timing, 'rejected', bought.error_code || bought.error));
                return;
            }
            buy_timing = { requested_perf: buy_requested_perf, confirmed_perf: buy_confirmed_perf };
            const purchase = bought.purchase;
            const contract_id = purchase.contract_id;
            const opened_at = Date.now();
            const opened_perf = perfNow();
            const timing = makeTiming(proposal_timing, buy_timing, 'confirmed', undefined, contract_id);
            timing.contract_opened_at = opened_at;
            timing.contract_opened_perf = opened_perf;
            const open_contract: TNexusOpenContract = {
                contract_id,
                stake: purchase.buy_price || stake,
                symbol: config.symbol,
                contract_type: config.contract_type,
                opened_at,
                opened_perf,
            };
            const open_contracts = [...this.state.open_contracts, open_contract];
            const balance = Math.round((this.state.balance - (purchase.buy_price || stake)) * 100) / 100;
            this.setState({
                open_contracts,
                balance,
                trades: this.state.trades + 1,
                current_stake: this.currentStake(),
            });
            this.appendTiming(timing);
            this.setState({ decision: `Contract ${contract_id} opened. Monitoring for settlement.` });
            this.event('success', `Contract ${contract_id} opened: ${stake} ${config.account.currency} on ${config.symbol} ${config.contract_type}.`);
            await this.deps.recordTrade(
                {
                    contract_id,
                    signal_id,
                    strategy_id: config.strategy.id,
                    symbol: config.symbol,
                    contract_type: config.contract_type,
                    stake,
                    currency: config.account.currency.toUpperCase(),
                    status: 'open',
                    execution_mode: config.execution_mode,
                    latency: {
                        eval_ms: timing.eval_ms,
                        proposal_response_ms: timing.proposal_response_ms,
                        buy_ack_ms: timing.buy_ack_ms,
                        signal_to_purchase_ms: timing.signal_to_purchase_ms,
                        total_execution_ms: timing.total_execution_ms,
                    },
                    telemetry: { tick_id, tick_epoch: tick.epoch, entry_condition: config.strategy.entry_conditions, proposal_id: proposal.id, authorization_checks: authorization.checks?.map(check => check.code) || [] },
                    opened_at,
                },
                config.account.loginid
            ).catch(error => {
                this.setState({ last_error: `Trade opened but could not be saved to the Nexus database: ${error instanceof Error ? error.message : 'unknown error'}` });
            });
            void this.watchSettlement(contract_id);
            const stop_reason = this.stopReasonAfterState();
            if (stop_reason) this.requestStop(stop_reason);
        } finally {
            this.buying = false;
            if (this.stop_requested) {
                this.maybeFinishStopping();
            } else if (this.config?.execution_mode === 'super') {
                this.drainQueue();
            }
        }
    }

    private drainQueue() {
        if (this.stop_requested || this.buying || this.state.status !== 'running') return;
        const config = this.config;
        if (!config) return;
        while (this.queue.length && !this.buying && !this.stop_requested && this.state.status === 'running') {
            const next = this.queue.shift() as TLiveTick;
            this.setState({ queued_ticks: this.queue.length });
            if (processedContains(this.processed_tick_ids, this.tickId(next))) continue;
            const digit = extractDigit(next.price, config.pip_size);
            // The previous price for a queued tick is the price before it; use
            // the most recent known price when the queue does not hold it.
            this.evaluateTick(next, digit, undefined, true);
            if (this.buying) break;
        }
    }

    private requestStop(reason: string) {
        if (this.stop_requested) return;
        this.stop_requested = true;
        this.fast_skip_next = false;
        this.queue = [];
        this.setState({ status: 'stopping', stop_reason: reason, queued_ticks: 0 });
        this.event('info', `Stopping: ${reason}`);
        this.maybeFinishStopping();
    }

    private async watchSettlement(contract_id: number) {
        const config = this.config;
        if (!config || this.settlement_watchers.has(contract_id)) return;
        this.settlement_watchers.add(contract_id);
        const result = await this.deps.waitForContractUpdate(contract_id, 180000);
        this.settlement_watchers.delete(contract_id);
        if (!this.config) return;
        const active_config = this.config;
        const open_contracts = this.state.open_contracts.filter(item => item.contract_id !== contract_id);
        if (!result.ok) {
            const message = result.error || 'Contract settlement could not be confirmed.';
            this.setState({ open_contracts, last_error: message });
            this.event('error', `Contract ${contract_id}: ${message}`);
            await this.deps.recordRiskEvent('settlement_unconfirmed', { contract_id, error: message }, active_config.account.loginid);
            if (this.stop_requested) this.maybeFinishStopping();
            else if (active_config.execution_mode === 'super') this.drainQueue();
            return;
        }
        const settled = result.settled;
        const open_contract = this.state.open_contracts.find(item => item.contract_id === contract_id);
        const stake = open_contract?.stake ?? 0;
        const profit = settled.profit ?? 0;
        const payout = settled.payout ?? (profit > 0 ? stake + profit : 0);
        const won = profit > 0;
        const settled_at = Date.now();
        const settled_perf = perfNow();
        const balance = Math.round((this.state.balance + payout) * 100) / 100;
        const realized_pnl = Math.round((this.state.realized_pnl + profit) * 100) / 100;
        const today_pnl = Math.round((this.state.today_pnl + profit) * 100) / 100;
        const consecutive_losses = won ? 0 : this.state.consecutive_losses + 1;
        this.updateTiming(contract_id, { outcome: 'settled', contract_settled_at: settled_at, contract_settled_perf: settled_perf, profit, payout });
        this.setState({
            open_contracts,
            balance,
            realized_pnl,
            today_pnl,
            wins: this.state.wins + (won ? 1 : 0),
            losses: this.state.losses + (won ? 0 : 1),
            consecutive_losses,
            current_stake: this.currentStake(consecutive_losses),
        });
        this.setState({ decision: `Contract ${contract_id} settled: ${won ? 'won' : 'lost'} ${profit.toFixed(2)} ${active_config.account.currency}. Waiting for the next qualifying tick.` });
        this.event(won ? 'success' : 'warning', `Contract ${contract_id} settled: ${won ? 'won' : 'lost'} ${profit.toFixed(2)} ${active_config.account.currency}.`);
        await this.deps.recordTrade(
            {
                contract_id,
                status: 'settled',
                profit,
                payout,
                settled_at,
                telemetry: { exit_status: settled.status },
            },
            active_config.account.loginid
        ).catch(error => {
            const message = error instanceof Error ? error.message : 'unknown error';
            this.setState({ last_error: `Settlement was real, but saving it to the Nexus database failed: ${message}` });
            void this.deps.recordRiskEvent('settlement_save_failed', { contract_id, error: message }, active_config.account.loginid);
        });
        const stop_reason = this.stopReasonAfterState();
        if (stop_reason) {
            this.requestStop(stop_reason);
            return;
        }
        if (this.stop_requested) {
            this.maybeFinishStopping();
            return;
        }
        if (active_config.execution_mode === 'super') this.drainQueue();
    }
}

const processedContains = (set: Set<string>, id: string) => set.has(id);

export const nexusEngine = new NexusExecutionEngine();
