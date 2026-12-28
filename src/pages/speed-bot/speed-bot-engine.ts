import { api_base } from '@/external/bot-skeleton';
import { getExecutionStats } from '@/utils/execution-mode';
import { subscribeToLiveTicks, TLiveTick, TLiveTickStatus } from '@/utils/live-ticks';
import { normaliseContractUpdate, waitForContractUpdate } from '@/pages/analysis-centre/contract-monitor';
import { nextRequestId } from '@/pages/trading-tools/trading-api';
import {
    fetchContractCatalog,
    fetchSymbolOffers,
    getHedgerApi,
    THedgerApi,
} from '@/pages/auto-hedger/hedger-engine';
import { parsePositive, round2, TContractOption, TProposalLite } from '@/pages/auto-hedger/hedger-model';
import {
    clearRecentTransactionsStore,
    executionSkipTicks,
    limitBreach,
    loadDailySpeedRecord,
    loadRecentTransactions,
    martingaleActive,
    martingaleMultiplier,
    maxRecoveryStakeCap,
    nextTradeLegs,
    nextTradeStake,
    recoveryAfterResult,
    saveDailySpeedRecord,
    saveRecentTransactions,
    TDailySpeedRecord,
    tickDecision,
    TRecoveryState,
    TSpeedExecutionMode,
    TSpeedLegKey,
    TSpeedOrderLeg,
    TSpeedSettings,
    TSpeedStoredTrade,
} from './speed-bot-model';

export { fetchContractCatalog, fetchSymbolOffers };

export type TSpeedApi = THedgerApi;

export type TSpeedCardStatus = 'open' | 'won' | 'lost' | 'sold' | 'error';

export type TSpeedCard = {
    id: string;
    cycle_id: string;
    leg: TSpeedLegKey;
    label: string;
    contract_type: string;
    symbol: string;
    stake: number;
    entry_spot: number | null;
    current_spot: number | null;
    exit_spot: number | null;
    status: TSpeedCardStatus;
    payout: number;
    profit: number | null;
    contract_id: number | null;
    error: string | null;
    executed_at: number | null;
    settled_at: number | null;
};

export type TSpeedFeedTone = 'info' | 'success' | 'warn' | 'error' | 'trade';

export type TSpeedFeedItem = {
    id: string;
    at: number;
    tone: TSpeedFeedTone;
    text: string;
};

export type TSpeedResultNotice = {
    id: string;
    won: boolean;
    profit: number;
    label: string;
    contract_id: number | null;
    recovery_active: boolean;
    recovery_text: string;
};

export type TSpeedStats = {
    total_trades: number;
    winning_trades: number;
    losing_trades: number;
    settled_trades: number;
    win_rate: number;
    current_stake: number;
    recovery_step: number;
    realized_pnl: number;
    session_pnl: number;
    daily_pnl: number;
    current_streak: number;
    consecutive_losses: number;
    active_contracts: number;
};

export type TSpeedMartingaleSnapshot = {
    enabled: boolean;
    active: boolean;
    initial_stake: number;
    current_stake: number;
    next_recovery_stake: number;
    step: number;
    multiplier: number;
    consecutive_losses: number;
    last_result: 'win' | 'loss' | 'none';
    last_profit: number | null;
    max_steps: number;
    max_recovery_stake: number;
};

export type TSpeedTicks = {
    received: number;
    skipped_speed: number;
    last_evaluated_tick: number;
    skipped_overload: number;
    skipped_recovery: number;
    evaluated: number;
    attempts: number;
    bought: number;
    failed: number;
    delayed: number;
    duplicates_ignored: number;
};

export type TSpeedTelemetry = {
    ws_status: TLiveTickStatus | 'idle';
    tick_latency_ms: number | null;
    /** Bot time from tick arrival to the outgoing quote request. No network time. */
    internal_ms: number | null;
    /** Deriv quote round trip. Network time. */
    proposal_ms: number | null;
    buy_ack_ms: number | null;
    total_ms: number | null;
    last_execution_ms: number | null;
    api_errors: number;
    reconnects: number;
    last_tick_at: number | null;
};

export type TSpeedMarket = {
    price: number | null;
    previous_price: number | null;
    last_digit: number | null;
    direction: 'up' | 'down' | 'flat' | 'none';
    tick_time: number | null;
    tick_age_ms: number | null;
};

export type TSpeedPhase = 'idle' | 'running' | 'stopping' | 'stopped' | 'error';

export type TSpeedTradePreview = {
    legs: Array<{ label: string; contract_type: string; stake: number; barrier: string; prediction: string }>;
    total_stake: number;
    step: number;
    recovery: boolean;
};

export type TSpeedSnapshot = {
    phase: TSpeedPhase;
    reason: string | null;
    status_text: string;
    symbol: string;
    next_trade: TSpeedTradePreview;
    recovery_status: string;
    cards: TSpeedCard[];
    stats: TSpeedStats;
    martingale: TSpeedMartingaleSnapshot;
    ticks: TSpeedTicks;
    telemetry: TSpeedTelemetry;
    market: TSpeedMarket;
    feed: TSpeedFeedItem[];
    active_contracts: number;
    daily_trades: number;
    account: { loginid: string; currency: string; is_virtual: boolean; balance: number };
    last_tick: TLiveTick | null;
};

export type TSpeedAccount = {
    loginid: string;
    currency: string;
    is_virtual: boolean;
    getBalance: () => number;
};

export type TSpeedCallbacks = {
    onUpdate: (snapshot: TSpeedSnapshot) => void;
    onSound?: (kind: 'start' | 'win' | 'loss' | 'purchase' | 'stop' | 'error' | 'take_profit') => void;
    onResult?: (notice: TSpeedResultNotice) => void;
    onTakeProfit?: (info: { profit: number; target: number; currency: string }) => void;
    onNotification?: (title: string, body: string) => void;
};

type TCycleTracker = {
    id: string;
    remaining: Set<number>;
    pnl: number;
    contracts: number;
    unverified: boolean;
};

type TProposalWithLeg = { leg: TSpeedOrderLeg; proposal: TProposalLite & { id: string } };
type TBuyResult = { ok: true; contract_id: number; buy_price: number; payout: number } | { ok: false; error: string };

const perfNow = (): number =>
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

const makeId = (prefix: string): string => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

const readError = (value: unknown, fallback: string): string => {
    if (!value || typeof value !== 'object') return fallback;
    const record = value as Record<string, unknown>;
    const nested = record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : record;
    const message = nested.message ?? nested.code ?? record.message;
    return typeof message === 'string' && message ? message : fallback;
};

const errorCode = (value: unknown): string => {
    if (!value || typeof value !== 'object') return '';
    const record = value as Record<string, unknown>;
    const nested = record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : record;
    return typeof nested.code === 'string' ? nested.code : '';
};

const settlementTime = (raw: Record<string, unknown>): number => {
    const value = raw.sell_time ?? raw.date_expiry ?? raw.purchase_time;
    const number = Number(value);
    if (Number.isFinite(number) && number > 0) return number > 10_000_000_000 ? number : number * 1000;
    return Date.now();
};

const emptyStats = (daily_pnl: number): TSpeedStats => ({
    total_trades: 0,
    winning_trades: 0,
    losing_trades: 0,
    settled_trades: 0,
    win_rate: 0,
    current_stake: 0,
    recovery_step: 0,
    realized_pnl: 0,
    session_pnl: 0,
    daily_pnl,
    current_streak: 0,
    consecutive_losses: 0,
    active_contracts: 0,
});

const emptyTicks = (): TSpeedTicks => ({
    received: 0,
    skipped_speed: 0,
    last_evaluated_tick: 0,
    skipped_overload: 0,
    skipped_recovery: 0,
    evaluated: 0,
    attempts: 0,
    bought: 0,
    failed: 0,
    delayed: 0,
    duplicates_ignored: 0,
});

const emptyTelemetry = (): TSpeedTelemetry => ({
    ws_status: 'idle',
    tick_latency_ms: null,
    internal_ms: null,
    proposal_ms: null,
    buy_ack_ms: null,
    total_ms: null,
    last_execution_ms: null,
    api_errors: 0,
    reconnects: 0,
    last_tick_at: null,
});

const emptyMarket = (): TSpeedMarket => ({
    price: null,
    previous_price: null,
    last_digit: null,
    direction: 'none',
    tick_time: null,
    tick_age_ms: null,
});

const storedToCard = (trade: TSpeedStoredTrade): TSpeedCard => ({
    id: `stored-${trade.id}`,
    cycle_id: 'stored',
    leg: trade.leg,
    label: trade.label,
    contract_type: trade.contract_type,
    symbol: trade.symbol,
    stake: trade.stake,
    entry_spot: null,
    current_spot: null,
    exit_spot: null,
    status: trade.status,
    payout: trade.payout,
    profit: trade.profit,
    contract_id: trade.contract_id,
    error: null,
    executed_at: trade.executed_at,
    settled_at: trade.settled_at,
});

const lastDigitOf = (price: number, symbol: string): number => {
    try {
        const symbols = api_base.active_symbols as Array<Record<string, unknown>> | undefined;
        const info = Array.isArray(symbols) ? symbols.find(item => item.symbol === symbol) : undefined;
        const pip = Number(info?.pip);
        if (Number.isFinite(pip) && pip > 0) {
            const decimals = Math.max(0, Math.min(8, Math.round(-Math.log10(pip))));
            const text = price.toFixed(decimals);
            const digit = Number(text.slice(-1));
            if (Number.isInteger(digit)) return digit;
        }
    } catch {
        // Fall through to the raw trailing digit.
    }
    const digits = String(price).replace(/[^0-9]/g, '');
    return digits ? Number(digits.slice(-1)) : 0;
};

/**
 * Speed Bot execution engine.
 *
 * It uses the shared authenticated Deriv socket for quotes, purchases and
 * settlement, and the shared live tick feed for market data. Tick handling is
 * event-driven and never waits for an earlier purchase or settlement, so new
 * eligible ticks are evaluated while open contracts are monitored.
 */
export class SpeedBotEngine {
    private api: TSpeedApi | null;
    private snapshot: TSpeedSnapshot;
    private callbacks: TSpeedCallbacks;
    private account: TSpeedAccount;
    private settings: TSpeedSettings;
    private catalog: TContractOption[];
    private unsubscribe_ticks: (() => void) | null = null;
    private disposed = false;
    private stop_requested = false;
    private stop_reason: string | null = null;
    private recovery: TRecoveryState = { step: 0 };
    private daily: TDailySpeedRecord;
    private last_tick_epoch: number | null = null;
    private tick_number = 0;
    /** 1-based position in the current skip/evaluate cycle for the speed mode. */
    private speed_cycle_tick = 0;
    private open_contracts = new Map<number, TSpeedCard>();
    private open_exposure = 0;
    private pending_legs = 0;
    private pending_exposure = 0;
    private tick_in_flight = new Set<number>();
    private sent_proposal_ids = new Set<string>();
    private cycles = new Map<string, TCycleTracker>();
    private last_overload_feed_at = 0;
    private last_recovery_wait_feed_at = 0;
    private last_result: 'win' | 'loss' | 'none' = 'none';
    private last_profit: number | null = null;
    private take_profit_notified = false;
    private take_profit_target = 0;
    private tick_handlers = { onTick: () => undefined } as {
        onTick: (tick: TLiveTick) => void;
        onStatus?: (symbol: string, status: TLiveTickStatus) => void;
        onSubscribed?: (symbol: string) => void;
        onError?: (symbol: string, message: string) => void;
    };

    constructor(
        settings: TSpeedSettings,
        account: TSpeedAccount,
        callbacks: TSpeedCallbacks,
        catalog: TContractOption[] = []
    ) {
        this.settings = { ...settings };
        this.account = account;
        this.callbacks = callbacks;
        this.catalog = catalog;
        this.api = getHedgerApi();
        this.daily = loadDailySpeedRecord(account.loginid);
        this.snapshot = {
            phase: 'idle',
            reason: null,
            status_text: 'Ready',
            symbol: settings.symbol,
            next_trade: this.previewTrade(0),
            recovery_status: 'Initial trade',
            cards: loadRecentTransactions(account.loginid).map(storedToCard),
            stats: { ...emptyStats(this.daily.realized_pnl), current_stake: nextTradeStake(settings, 0, catalog) },
            martingale: {
                enabled: settings.martingale_enabled,
                active: martingaleActive(settings),
                initial_stake: round2(parsePositive(settings.initial_stake) || 0),
                current_stake: nextTradeStake(settings, 0, catalog),
                next_recovery_stake: nextTradeStake(settings, 1, catalog),
                step: 0,
                multiplier: martingaleMultiplier(settings),
                consecutive_losses: 0,
                last_result: 'none',
                last_profit: null,
                max_steps: Math.max(0, Math.trunc(parsePositive(settings.max_recovery_steps) || 0)),
                max_recovery_stake: maxRecoveryStakeCap(settings) ?? 0,
            },
            ticks: emptyTicks(),
            telemetry: emptyTelemetry(),
            market: emptyMarket(),
            feed: [],
            active_contracts: 0,
            daily_trades: this.daily.trades,
            account: {
                loginid: account.loginid,
                currency: account.currency,
                is_virtual: account.is_virtual,
                balance: account.getBalance(),
            },
            last_tick: null,
        };
    }

    private previewTrade(step: number): TSpeedTradePreview {
        const legs = nextTradeLegs(this.settings, step, this.catalog);
        return {
            legs: legs.map(leg => ({
                label: leg.label,
                contract_type: leg.contract_type,
                stake: leg.stake,
                barrier: leg.barrier,
                prediction: leg.prediction,
            })),
            total_stake: round2(legs.reduce((sum, leg) => sum + leg.stake, 0)),
            step,
            recovery: step > 0 && this.settings.strategy !== 'independent',
        };
    }

    private emit(): void {
        if (this.disposed) return;
        this.snapshot = {
            ...this.snapshot,
            symbol: this.settings.symbol,
            next_trade: this.previewTrade(this.recovery.step),
            active_contracts: this.open_contracts.size,
            daily_trades: this.daily.trades,
            martingale: {
                enabled: this.settings.martingale_enabled,
                active: martingaleActive(this.settings),
                initial_stake: round2(parsePositive(this.settings.initial_stake) || 0),
                current_stake: nextTradeStake(this.settings, this.recovery.step, this.catalog),
                next_recovery_stake: nextTradeStake(this.settings, this.recovery.step + 1, this.catalog),
                step: this.recovery.step,
                multiplier: martingaleMultiplier(this.settings),
                consecutive_losses: this.snapshot.stats.consecutive_losses,
                last_result: this.last_result,
                last_profit: this.last_profit,
                max_steps: Math.max(0, Math.trunc(parsePositive(this.settings.max_recovery_steps) || 0)),
                max_recovery_stake: maxRecoveryStakeCap(this.settings) ?? 0,
            },
            stats: {
                ...this.snapshot.stats,
                active_contracts: this.open_contracts.size,
                recovery_step: this.recovery.step,
                current_stake: nextTradeStake(this.settings, this.recovery.step, this.catalog),
                daily_pnl: this.daily.realized_pnl,
                win_rate:
                    this.snapshot.stats.winning_trades + this.snapshot.stats.losing_trades > 0
                        ? Math.round(
                              (this.snapshot.stats.winning_trades /
                                  (this.snapshot.stats.winning_trades + this.snapshot.stats.losing_trades)) *
                                  1000
                          ) / 10
                        : 0,
            },
            telemetry: {
                ...this.snapshot.telemetry,
                reconnects: getExecutionStats().reconnects,
            },
            account: {
                ...this.snapshot.account,
                balance: this.account.getBalance(),
            },
        };
        this.callbacks.onUpdate(this.snapshot);
    }

    private setStatus(phase: TSpeedPhase, status_text: string, reason: string | null = null): void {
        this.snapshot = { ...this.snapshot, phase, status_text, reason };
        this.emit();
    }

    private addFeed(tone: TSpeedFeedTone, text: string): void {
        const item: TSpeedFeedItem = { id: makeId('feed'), at: Date.now(), tone, text };
        this.snapshot = { ...this.snapshot, feed: [item, ...this.snapshot.feed].slice(0, 80) };
        this.emit();
    }

    private patchCardByContract(contract_id: number, patch: Partial<TSpeedCard>): void {
        this.snapshot = {
            ...this.snapshot,
            cards: this.snapshot.cards.map(card =>
                card.contract_id === contract_id ? { ...card, ...patch } : card
            ),
        };
        const open = this.open_contracts.get(contract_id);
        if (open) this.open_contracts.set(contract_id, { ...open, ...patch });
        this.emit();
    }

    isRunning(): boolean {
        return this.snapshot.phase === 'running' || this.snapshot.phase === 'stopping';
    }

    hasOpenContracts(): boolean {
        return this.open_contracts.size > 0 || this.pending_legs > 0;
    }

    private proposalRequest(leg: TSpeedOrderLeg): Record<string, unknown> {
        const contract_type =
            (leg.contract_type === 'CALL' || leg.contract_type === 'PUT') && leg.param_kind === 'barrier'
                ? leg.contract_type === 'CALL'
                    ? 'HIGHER'
                    : 'LOWER'
                : leg.contract_type;
        const request: Record<string, unknown> = {
            proposal: 1,
            amount: round2(leg.stake),
            basis: 'stake',
            contract_type,
            currency: this.account.currency,
            duration: Math.trunc(leg.duration),
            duration_unit: leg.duration_unit,
            symbol: this.settings.symbol,
            req_id: nextRequestId(),
        };
        if (leg.param_kind === 'digit') {
            request.barrier = String(Math.trunc(Number(leg.prediction)));
        } else if (leg.param_kind === 'tick') {
            request.selected_tick = Math.trunc(Number(leg.prediction));
        } else if (leg.param_kind === 'barrier') {
            if (leg.second_barrier) {
                const parts = leg.barrier.split(',').map(part => part.trim());
                request.barrier = parts[0];
                if (parts[1]) request.barrier2 = parts[1];
            } else {
                request.barrier = leg.barrier;
            }
        }
        return request;
    }

    private async requestProposal(
        api: TSpeedApi,
        leg: TSpeedOrderLeg
    ): Promise<{ ok: true; proposal: TProposalLite & { id: string } } | { ok: false; error: string; code: string }> {
        try {
            const response = (await api.send(this.proposalRequest(leg))) as {
                proposal?: Record<string, unknown>;
                error?: unknown;
            };
            if (response?.error) {
                return {
                    ok: false,
                    error: readError(response.error, 'Deriv rejected the quote request.'),
                    code: errorCode(response.error),
                };
            }
            const proposal = response?.proposal;
            if (!proposal || proposal.id === undefined || proposal.ask_price === undefined) {
                return { ok: false, error: 'Deriv did not return a quote for this contract.', code: '' };
            }
            return {
                ok: true,
                proposal: {
                    id: String(proposal.id),
                    ask_price: Number(proposal.ask_price),
                    payout: Number(proposal.payout ?? 0),
                    spot: proposal.spot === undefined ? undefined : Number(proposal.spot),
                    longcode: typeof proposal.longcode === 'string' ? proposal.longcode : undefined,
                    contract_type: typeof proposal.contract_type === 'string' ? proposal.contract_type : leg.contract_type,
                },
            };
        } catch (error) {
            return { ok: false, error: readError(error, 'The quote request failed.'), code: errorCode(error) };
        }
    }

    private async buyProposal(api: TSpeedApi, proposal: TProposalLite & { id: string }): Promise<TBuyResult> {
        if (this.sent_proposal_ids.has(proposal.id)) {
            return { ok: false, error: 'This quote was already used. A new quote is needed.' };
        }
        this.sent_proposal_ids.add(proposal.id);
        if (this.sent_proposal_ids.size > 500) {
            const oldest = this.sent_proposal_ids.values().next().value;
            if (oldest) this.sent_proposal_ids.delete(oldest);
        }
        try {
            const response = (await api.send({
                buy: proposal.id,
                price: proposal.ask_price,
                req_id: nextRequestId(),
            })) as {
                buy?: { contract_id?: unknown; buy_price?: unknown; payout?: unknown };
                error?: unknown;
            };
            if (response?.error) return { ok: false, error: readError(response.error, 'Deriv rejected the purchase.') };
            const buy = response?.buy;
            if (!buy || buy.contract_id === undefined) return { ok: false, error: 'Deriv did not confirm the purchase.' };
            return {
                ok: true,
                contract_id: Number(buy.contract_id),
                buy_price: Number(buy.buy_price ?? proposal.ask_price),
                payout: Number(buy.payout ?? proposal.payout),
            };
        } catch (error) {
            return { ok: false, error: readError(error, 'The purchase request failed.') };
        }
    }

    /** Fetch a live quote for the next trade. No purchase is sent. */
    async previewQuote(): Promise<
        { ok: true; label: string; ask_price: number; payout: number; stake: number } | { ok: false; error: string }
    > {
        const api = getHedgerApi();
        this.api = api;
        if (!api || typeof api.send !== 'function') return { ok: false, error: 'Deriv is not connected.' };
        const legs = nextTradeLegs(this.settings, this.recovery.step, this.catalog);
        const leg = legs[0];
        if (!leg) return { ok: false, error: 'No contract is selected.' };
        const quote = await this.requestProposal(api, leg);
        if (!quote.ok) return { ok: false, error: `${leg.label}: ${quote.error}` };
        return {
            ok: true,
            label: leg.label,
            ask_price: quote.proposal.ask_price,
            payout: quote.proposal.payout,
            stake: leg.stake,
        };
    }

    async start(): Promise<void> {
        if (this.isRunning()) return;
        const api = getHedgerApi();
        this.api = api;
        if (!api || typeof api.send !== 'function') {
            this.setStatus('error', 'Deriv is not connected', 'No authenticated socket is available. Log in and retry.');
            this.callbacks.onSound?.('error');
            return;
        }
        this.disposed = false;
        this.stop_requested = false;
        this.stop_reason = null;
        this.take_profit_notified = false;
        this.take_profit_target = Number(String(this.settings.take_profit ?? '').trim()) || 0;
        this.recovery = { step: 0 };
        this.last_result = 'none';
        this.last_profit = null;
        this.daily = loadDailySpeedRecord(this.account.loginid);
        this.last_tick_epoch = null;
        this.tick_number = 0;
        this.speed_cycle_tick = 0;
        // Keep any contract that is still open from an earlier session. Its
        // monitor keeps running and its settlement stays visible.
        this.open_exposure = round2(
            Array.from(this.open_contracts.values()).reduce((sum, card) => sum + card.stake, 0)
        );
        this.pending_legs = 0;
        this.pending_exposure = 0;
        this.tick_in_flight.clear();
        this.sent_proposal_ids.clear();
        this.snapshot = {
            ...this.snapshot,
            phase: 'running',
            reason: null,
            status_text: 'Starting - waiting for the first live tick',
            symbol: this.settings.symbol,
            next_trade: this.previewTrade(0),
            recovery_status: 'Initial trade',
            cards: [
                ...this.snapshot.cards.filter(card => card.status === 'open'),
                ...loadRecentTransactions(this.account.loginid).map(storedToCard),
            ].slice(0, 60),
            stats: {
                ...emptyStats(this.daily.realized_pnl),
                current_stake: nextTradeStake(this.settings, 0, this.catalog),
                active_contracts: this.open_contracts.size,
            },
            ticks: emptyTicks(),
            telemetry: emptyTelemetry(),
            market: emptyMarket(),
            feed: [],
            active_contracts: this.open_contracts.size,
            daily_trades: this.daily.trades,
            last_tick: null,
        };
        this.subscribeTicks();
        this.callbacks.onSound?.('start');
        const skip = executionSkipTicks(this.settings.speed_mode);
        this.addFeed(
            'info',
            `Speed Bot started on ${this.settings.symbol}. Execution speed: ${skip} Tick. Skip ${skip} tick${skip === 1 ? '' : 's'}, then evaluate the next tick at once.`
        );
        this.emit();
    }

    private subscribeTicks(): void {
        this.unsubscribeFromTicks();
        this.tick_handlers = {
            onTick: tick => this.onTick(tick),
            onStatus: (_symbol, status) => {
                this.snapshot = { ...this.snapshot, telemetry: { ...this.snapshot.telemetry, ws_status: status } };
                this.emit();
            },
            onSubscribed: () => {
                this.snapshot = { ...this.snapshot, telemetry: { ...this.snapshot.telemetry, ws_status: 'live' } };
                this.emit();
            },
            onError: (_symbol, message) => {
                this.addFeed('error', `Market feed error: ${message}`);
            },
        };
        this.unsubscribe_ticks = subscribeToLiveTicks([this.settings.symbol], this.tick_handlers);
    }

    private unsubscribeFromTicks(): void {
        if (this.unsubscribe_ticks) {
            this.unsubscribe_ticks();
            this.unsubscribe_ticks = null;
        }
    }

    private onTick(tick: TLiveTick): void {
        if (this.disposed || tick.symbol !== this.settings.symbol) return;
        // A duplicate or out-of-order tick must not be counted or traded.
        if (this.last_tick_epoch !== null && tick.epoch <= this.last_tick_epoch) {
            if (tick.epoch === this.last_tick_epoch) {
                this.snapshot = {
                    ...this.snapshot,
                    ticks: {
                        ...this.snapshot.ticks,
                        duplicates_ignored: this.snapshot.ticks.duplicates_ignored + 1,
                    },
                };
                this.emit();
            }
            return;
        }
        const previous_price = this.snapshot.market.price;
        const direction: TSpeedMarket['direction'] =
            previous_price === null ? 'flat' : tick.price > previous_price ? 'up' : tick.price < previous_price ? 'down' : 'flat';
        this.last_tick_epoch = tick.epoch;
        this.tick_number += 1;
        const tick_latency_ms = Math.max(0, Math.round(perfNow() - tick.received_perf));

        this.open_contracts.forEach((card, id) => {
            const next = { ...card, current_spot: tick.price };
            this.open_contracts.set(id, next);
        });

        this.snapshot = {
            ...this.snapshot,
            last_tick: tick,
            market: {
                price: tick.price,
                previous_price,
                last_digit: lastDigitOf(tick.price, tick.symbol),
                direction,
                tick_time: tick.received_at,
                tick_age_ms: 0,
            },
            cards: this.snapshot.cards.map(card =>
                card.status === 'open' ? { ...card, current_spot: tick.price } : card
            ),
            ticks: { ...this.snapshot.ticks, received: this.snapshot.ticks.received + 1 },
            telemetry: {
                ...this.snapshot.telemetry,
                tick_latency_ms,
                last_tick_at: tick.received_at,
                ws_status: 'live',
            },
        };

        if (this.stop_requested || this.snapshot.phase !== 'running') {
            this.emit();
            return;
        }

        this.speed_cycle_tick += 1;
        const decision = tickDecision(this.settings.speed_mode, this.speed_cycle_tick);
        if (decision.skipped) {
            const skip = executionSkipTicks(this.settings.speed_mode);
            this.snapshot = {
                ...this.snapshot,
                ticks: {
                    ...this.snapshot.ticks,
                    skipped_speed: this.snapshot.ticks.skipped_speed + 1,
                },
                status_text: `Tick ${this.tick_number} skipped (${skip} Tick mode: ${this.speed_cycle_tick} of ${skip}).`,
            };
            this.emit();
            return;
        }
        this.speed_cycle_tick = 0;

        this.snapshot = {
            ...this.snapshot,
            ticks: {
                ...this.snapshot.ticks,
                evaluated: this.snapshot.ticks.evaluated + 1,
                last_evaluated_tick: this.tick_number,
            },
        };

        // One synchronized recovery sequence: while Martingale is active, the
        // next trade waits for the open contract to settle. Several unsettled
        // contracts can then never raise or reset the stake at the same time.
        if (martingaleActive(this.settings) && this.open_contracts.size + this.pending_legs > 0) {
            this.snapshot = {
                ...this.snapshot,
                ticks: { ...this.snapshot.ticks, skipped_recovery: this.snapshot.ticks.skipped_recovery + 1 },
            };
            const now = Date.now();
            if (now - this.last_recovery_wait_feed_at > 4000) {
                this.last_recovery_wait_feed_at = now;
                const waiting = this.open_contracts.size + this.pending_legs;
                this.addFeed(
                    'info',
                    `Tick ${this.tick_number} skipped. Martingale sequence waits for ${waiting} open contract${waiting === 1 ? '' : 's'} to settle before the next trade.`
                );
            } else {
                this.emit();
            }
            return;
        }

        const legs = nextTradeLegs(this.settings, this.recovery.step, this.catalog);
        const cost = round2(legs.reduce((sum, leg) => sum + leg.stake, 0));
        const max_concurrent = Math.max(1, Math.trunc(parsePositive(this.settings.max_concurrent) || 1));
        const used_slots = this.open_contracts.size + this.pending_legs;

        // Capacity limit: report the missed tick as overloaded instead of hiding it.
        if (used_slots + legs.length > max_concurrent) {
            this.snapshot = {
                ...this.snapshot,
                ticks: { ...this.snapshot.ticks, skipped_overload: this.snapshot.ticks.skipped_overload + 1 },
            };
            const now = Date.now();
            if (now - this.last_overload_feed_at > 4000) {
                this.last_overload_feed_at = now;
                this.addFeed(
                    'warn',
                    `Tick ${this.tick_number} could not start: the concurrency limit is full (${this.open_contracts.size} active, ${this.pending_legs} pending of ${max_concurrent}).`
                );
            } else {
                this.emit();
            }
            return;
        }

        // Optional recovery stake cap. It is ignored when empty, 0 or not
        // above the initial stake, so a large initial stake is never blocked.
        const max_recovery_stake = maxRecoveryStakeCap(this.settings);
        if (max_recovery_stake !== null && this.recovery.step > 0) {
            const over = legs.find(leg => leg.stake > max_recovery_stake + 0.0001);
            if (over) {
                this.haltOpening(
                    `Recovery stake ${over.stake} is more than the maximum recovery stake ${max_recovery_stake}. The stake is not increased further.`
                );
                return;
            }
        }

        const limit_reason = limitBreach(this.settings, {
            session_pnl: this.snapshot.stats.session_pnl,
            daily_pnl: this.daily.realized_pnl,
            consecutive_losses: this.snapshot.stats.consecutive_losses,
            trades_opened: this.snapshot.stats.total_trades,
            open_exposure: this.open_exposure,
            new_exposure: cost,
            balance: this.account.getBalance(),
            pending_contracts: this.pending_legs,
            pending_exposure: this.pending_exposure,
        });
        if (limit_reason) {
            this.haltOpening(limit_reason);
            return;
        }

        // Duplicate-purchase protection: one execution per tick epoch.
        if (this.tick_in_flight.has(tick.epoch)) return;
        this.tick_in_flight.add(tick.epoch);
        this.pending_legs += legs.length;
        this.pending_exposure = round2(this.pending_exposure + cost);
        this.emit();
        void this.executeCycle(tick, legs, cost);
    }

    private releasePending(count: number, exposure: number): void {
        this.pending_legs = Math.max(0, this.pending_legs - count);
        this.pending_exposure = Math.max(0, round2(this.pending_exposure - exposure));
    }

    /**
     * Change the execution speed while the bot runs. The next tick starts a
     * new skip/evaluate cycle for the selected mode. No restart is needed.
     */
    setExecutionSpeed(mode: TSpeedExecutionMode): void {
        this.settings = { ...this.settings, speed_mode: mode };
        this.speed_cycle_tick = 0;
        const skip = executionSkipTicks(mode);
        this.snapshot = {
            ...this.snapshot,
            status_text: `Execution speed set to ${skip} Tick. Skip ${skip} tick${skip === 1 ? '' : 's'}, then evaluate the next tick.`,
        };
        this.addFeed(
            'info',
            `Execution speed changed to ${skip} Tick. The engine will skip ${skip} incoming tick${skip === 1 ? '' : 's'} before the next evaluation.`
        );
    }

    private async executeCycle(
        trigger_tick: TLiveTick,
        legs: TSpeedOrderLeg[],
        planned_cost: number
    ): Promise<void> {
        // Bot processing time only: from socket tick arrival to the outgoing
        // quote request. Network round trips are measured separately below.
        const internal_ms = Math.max(0, Math.round(perfNow() - trigger_tick.received_perf));
        const api = this.api ?? getHedgerApi();
        if (!api || typeof api.send !== 'function') {
            this.releasePending(legs.length, planned_cost);
            this.tick_in_flight.delete(trigger_tick.epoch);
            this.haltOpening('Deriv is not connected.', 'error');
            return;
        }
        this.api = api;
        const cycle_id = makeId('cycle');
        const labels = legs.map(leg => `${leg.label}${leg.param_kind === 'digit' ? ` ${leg.prediction}` : ''}`);
        this.setStatus('running', `Tick ${this.tick_number}: requesting a quote for ${labels.join(' + ')}`);

        const quote_started = perfNow();
        const quotes = await Promise.all(legs.map(leg => this.requestProposal(api, leg)));
        const proposal_ms = Math.round(perfNow() - quote_started);

        const quoted: TProposalWithLeg[] = [];
        const quote_errors: string[] = [];
        let recovery_error_code = '';
        quotes.forEach((quote, index) => {
            if (quote.ok) {
                quoted.push({ leg: legs[index], proposal: quote.proposal });
            } else {
                quote_errors.push(`${legs[index].label}: ${quote.error}`);
                recovery_error_code = recovery_error_code || quote.code;
                this.releasePending(1, legs[index].stake);
            }
        });

        const failures = quote_errors.length;
        this.snapshot = {
            ...this.snapshot,
            telemetry: {
                ...this.snapshot.telemetry,
                internal_ms,
                proposal_ms,
                api_errors: this.snapshot.telemetry.api_errors + failures,
            },
            ticks: { ...this.snapshot.ticks, failed: this.snapshot.ticks.failed + failures },
        };
        quote_errors.forEach(message => this.addFeed('error', `Quote failed: ${message}`));

        if (!quoted.length) {
            this.tick_in_flight.delete(trigger_tick.epoch);
            if (this.stop_requested) {
                this.maybeFinishAfterStop();
                return;
            }
            if (recovery_error_code === 'InvalidToken' || recovery_error_code === 'MarketIsClosed' || recovery_error_code === 'AuthorizationRequired') {
                this.haltOpening(quote_errors[0] || 'Deriv rejected the quote request.', 'error');
                return;
            }
            this.setStatus('running', 'Quote failed. The bot will try again on the next eligible tick.');
            return;
        }

        if (this.stop_requested) {
            quoted.forEach(item => this.releasePending(1, item.leg.stake));
            this.tick_in_flight.delete(trigger_tick.epoch);
            this.maybeFinishAfterStop();
            return;
        }

        // Check exposure again with the real ask prices before any purchase.
        const actual_cost = round2(quoted.reduce((sum, item) => sum + item.proposal.ask_price, 0));
        const planned_quoted = round2(quoted.reduce((sum, item) => sum + item.leg.stake, 0));
        const exposure_reason = limitBreach(this.settings, {
            session_pnl: this.snapshot.stats.session_pnl,
            daily_pnl: this.daily.realized_pnl,
            consecutive_losses: this.snapshot.stats.consecutive_losses,
            trades_opened: this.snapshot.stats.total_trades,
            open_exposure: this.open_exposure,
            new_exposure: round2(actual_cost - planned_quoted),
            balance: this.account.getBalance(),
            // The quoted legs are this trade, not other pending trades.
            pending_contracts: Math.max(0, this.pending_legs - quoted.length),
            pending_exposure: this.pending_exposure,
        });
        if (exposure_reason) {
            quoted.forEach(item => this.releasePending(1, item.leg.stake));
            this.tick_in_flight.delete(trigger_tick.epoch);
            this.haltOpening(exposure_reason);
            return;
        }

        this.snapshot = {
            ...this.snapshot,
            ticks: { ...this.snapshot.ticks, attempts: this.snapshot.ticks.attempts + quoted.length },
        };
        this.setStatus('running', `Tick ${this.tick_number}: sending ${quoted.length === 1 ? 'the purchase' : 'both purchases'}`);

        const buy_started = perfNow();
        const buys = await Promise.all(quoted.map(item => this.buyProposal(api, item.proposal)));
        const buy_ack_ms = Math.round(perfNow() - buy_started);
        const total_ms = Math.round(perfNow() - trigger_tick.received_perf);

        let bought_count = 0;
        const tracker: TCycleTracker = { id: cycle_id, remaining: new Set(), pnl: 0, contracts: 0, unverified: false };

        buys.forEach((result, index) => {
            const item = quoted[index];
            this.releasePending(1, item.leg.stake);
            if (!result.ok) {
                this.snapshot = {
                    ...this.snapshot,
                    ticks: { ...this.snapshot.ticks, failed: this.snapshot.ticks.failed + 1 },
                    telemetry: { ...this.snapshot.telemetry, api_errors: this.snapshot.telemetry.api_errors + 1 },
                };
                this.addFeed('error', `${item.leg.label} purchase failed: ${result.error}`);
                return;
            }
            bought_count += 1;
            const contract_id = result.contract_id;
            const card: TSpeedCard = {
                id: `ct-${contract_id}`,
                cycle_id,
                leg: item.leg.key,
                label: item.leg.label,
                contract_type: item.leg.contract_type,
                symbol: this.settings.symbol,
                stake: round2(result.buy_price),
                entry_spot: item.proposal.spot ?? this.snapshot.market.price,
                current_spot: this.snapshot.market.price,
                exit_spot: null,
                status: 'open',
                payout: round2(result.payout || item.proposal.payout),
                profit: null,
                contract_id,
                error: null,
                executed_at: Date.now(),
                settled_at: null,
            };
            this.open_contracts.set(contract_id, card);
            this.open_exposure = round2(this.open_exposure + card.stake);
            tracker.remaining.add(contract_id);
            tracker.contracts += 1;
            this.snapshot = {
                ...this.snapshot,
                cards: [card, ...this.snapshot.cards].slice(0, 60),
                stats: { ...this.snapshot.stats, total_trades: this.snapshot.stats.total_trades + 1 },
                ticks: { ...this.snapshot.ticks, bought: this.snapshot.ticks.bought + 1 },
                telemetry: {
                    ...this.snapshot.telemetry,
                    internal_ms,
                    proposal_ms,
                    buy_ack_ms,
                    total_ms,
                    last_execution_ms: total_ms,
                },
            };
            this.addFeed(
                'trade',
                `Bought ${item.leg.label}${item.leg.param_kind === 'digit' ? ` ${item.leg.prediction}` : ''} at ${round2(result.buy_price)} ${this.account.currency}. Contract ${contract_id}.`
            );
            if (Math.abs(result.buy_price - item.leg.stake) > 0.005) {
                this.addFeed(
                    'warn',
                    `Purchase confirmation shows ${round2(result.buy_price)} ${this.account.currency}, planned stake was ${round2(item.leg.stake)} ${this.account.currency}. The confirmed stake is used.`
                );
            }
        });

        if (!bought_count) {
            this.tick_in_flight.delete(trigger_tick.epoch);
            if (this.pending_legs === 0 && this.pending_exposure > 0) this.pending_exposure = 0;
            if (this.stop_requested) {
                this.maybeFinishAfterStop();
                return;
            }
            this.setStatus('running', 'No purchase was confirmed. The bot will try again on the next eligible tick.');
            return;
        }

        if (quoted.length > 1 && bought_count < quoted.length) {
            this.addFeed(
                'warn',
                'Partial execution: only one direction was filled. The bot monitors the open contract to settlement. This is not a hedged pair.'
            );
        }

        this.cycles.set(cycle_id, tracker);
        this.tick_in_flight.delete(trigger_tick.epoch);
        this.pending_exposure = this.pending_legs === 0 ? 0 : this.pending_exposure;
        this.callbacks.onSound?.('purchase');
        this.setStatus(
            'running',
            `${bought_count} contract${bought_count === 1 ? '' : 's'} open. Watching for the next eligible tick.`
        );

        // Monitor asynchronously so tick processing never waits for settlement.
        tracker.remaining.forEach(contract_id => {
            void this.monitorContract(contract_id, cycle_id);
        });
    }

    private async monitorContract(contract_id: number, cycle_id: string): Promise<void> {
        const card = this.open_contracts.get(contract_id);
        if (!card) return;
        const timeout_ms = card.contract_type.startsWith('TICK') ? 60 * 60 * 1000 : 30 * 60 * 1000;
        const result = await waitForContractUpdate(contract_id, timeout_ms);
        if (this.disposed) return;
        const live_card = this.open_contracts.get(contract_id);
        const tracker = this.cycles.get(cycle_id);
        // Duplicate or late settlement events must not count the same contract twice.
        if (!live_card || !tracker || !tracker.remaining.has(contract_id)) return;

        this.open_contracts.delete(contract_id);
        this.open_exposure = Math.max(0, round2(this.open_exposure - live_card.stake));
        tracker.remaining.delete(contract_id);

        if (!result.ok) {
            tracker.unverified = true;
            this.patchCardByContract(contract_id, { status: 'error', error: result.error, profit: null });
            this.persistRecent();
            this.addFeed('error', `Contract ${contract_id} status failed: ${result.error}. Profit is not guessed.`);
            if (tracker.remaining.size === 0) this.finalizeCycle(tracker);
            return;
        }

        const settled = result.settled;
        const won = settled.status === 'won' || (settled.profit !== null && settled.profit > 0);
        const profit =
            settled.profit !== null ? settled.profit : won ? round2(live_card.payout - live_card.stake) : round2(-live_card.stake);
        const settled_at = settlementTime(settled.raw);
        const status: TSpeedCardStatus = won ? 'won' : settled.status === 'sold' ? 'sold' : 'lost';
        this.last_result = won ? 'win' : 'loss';
        this.last_profit = round2(profit);
        tracker.pnl = round2(tracker.pnl + profit);

        const stats = { ...this.snapshot.stats };
        stats.settled_trades += 1;
        if (won) {
            stats.winning_trades += 1;
            stats.current_streak = stats.current_streak >= 0 ? stats.current_streak + 1 : 1;
        } else if (profit < 0) {
            stats.losing_trades += 1;
            stats.current_streak = stats.current_streak <= 0 ? stats.current_streak - 1 : -1;
        }
        this.snapshot = { ...this.snapshot, stats };
        this.patchCardByContract(contract_id, {
            status,
            profit: round2(profit),
            exit_spot: settled.exit_tick ?? this.snapshot.market.price,
            entry_spot: settled.entry_tick ?? live_card.entry_spot,
            payout: settled.payout ?? live_card.payout,
            settled_at,
            error: null,
        });

        // Show the confirmed WIN or LOSS result at once, before the feed,
        // history and recovery bookkeeping. Deriv settlement is the source.
        const recovery_active = !won && this.settings.strategy !== 'independent';
        this.callbacks.onResult?.({
            id: makeId('result'),
            won,
            profit: round2(profit),
            label: live_card.label,
            contract_id,
            recovery_active,
            recovery_text: recovery_active
                ? this.snapshot.recovery_status
                : this.settings.strategy === 'independent'
                  ? 'Independent trading. Fixed stake and contract.'
                  : 'Recovery reset. Next trade uses the initial contract.',
        });
        this.callbacks.onSound?.(won ? 'win' : profit < 0 ? 'loss' : 'stop');
        this.callbacks.onNotification?.(
            won ? 'Speed Bot: trade won' : 'Speed Bot: trade lost',
            `${live_card.label}: ${profit >= 0 ? '+' : ''}${round2(profit)} ${this.account.currency}.`
        );

        if (tracker.remaining.size === 0) this.finalizeCycle(tracker);
        this.persistRecent();
        this.addFeed(
            won ? 'success' : 'error',
            `Contract ${contract_id} (${live_card.label}) settled: ${won ? 'WIN' : 'LOSS'} ${profit >= 0 ? '+' : ''}${round2(profit)} ${this.account.currency}.`
        );
    }

    private finalizeCycle(tracker: TCycleTracker): void {
        this.cycles.delete(tracker.id);
        if (tracker.unverified) {
            this.haltOpening(
                'A contract status could not be verified. The bot stopped and made no guess about profit or loss.',
                'error'
            );
            return;
        }
        const pnl = round2(tracker.pnl);
        const stats = { ...this.snapshot.stats };
        stats.session_pnl = round2(stats.session_pnl + pnl);
        stats.realized_pnl = round2(stats.realized_pnl + pnl);
        stats.consecutive_losses = pnl < 0 ? stats.consecutive_losses + 1 : 0;
        this.daily = {
            ...this.daily,
            realized_pnl: round2(this.daily.realized_pnl + pnl),
            trades: this.daily.trades + tracker.contracts,
        };
        saveDailySpeedRecord(this.daily);

        const recovery = recoveryAfterResult(this.settings, this.recovery, pnl);
        this.recovery = recovery.state;
        stats.recovery_step = recovery.state.step;
        stats.daily_pnl = this.daily.realized_pnl;
        this.snapshot = {
            ...this.snapshot,
            stats,
            recovery_status: recovery.note,
            daily_trades: this.daily.trades,
        };
        this.emit();

        this.addFeed(
            pnl >= 0 ? 'success' : 'warn',
            `Cycle settled: ${pnl >= 0 ? '+' : ''}${pv(pnl)} ${this.account.currency} from ${tracker.contracts} contract${tracker.contracts === 1 ? '' : 's'}. ${recovery.note}`
        );

        // Session Take Profit uses the actual realized session profit. Stop new
        // trades at once; open contracts keep being monitored to settlement.
        const tp_target = Number(String(this.settings.take_profit ?? '').trim());
        if (Number.isFinite(tp_target) && tp_target > 0 && stats.session_pnl >= tp_target) {
            this.take_profit_target = tp_target;
            this.haltOpening(`Session take profit reached (${round2(stats.session_pnl)}).`);
            return;
        }
        if (recovery.stop_reason) {
            this.haltOpening(recovery.stop_reason);
            return;
        }

        const next_cost = nextTradeStake(this.settings, this.recovery.step, this.catalog);
        const next_limit = limitBreach(this.settings, {
            session_pnl: stats.session_pnl,
            daily_pnl: this.daily.realized_pnl,
            consecutive_losses: stats.consecutive_losses,
            trades_opened: stats.total_trades,
            open_exposure: this.open_exposure,
            new_exposure: next_cost,
            balance: this.account.getBalance(),
            pending_contracts: 0,
            pending_exposure: 0,
        });
        if (next_limit) {
            this.haltOpening(next_limit);
            return;
        }
        if (this.stop_requested) {
            this.maybeFinishAfterStop();
            return;
        }
        this.emit();
    }

    /**
     * Clear local display history and statistics. Open contracts keep their
     * cards and monitoring. Configuration and recovery state are unchanged.
     * This never deletes official Deriv account transactions.
     */
    clearHistory(scope: 'session' | 'all'): void {
        try {
            if (scope === 'all') {
                window.localStorage.removeItem('davies-speed-bot-daily-v1');
                this.daily = loadDailySpeedRecord(this.account.loginid);
            }
        } catch {
            // Local storage can be blocked. The in-memory reset still applies.
        }
        if (scope === 'all') clearRecentTransactionsStore();
        const open_cards = this.snapshot.cards.filter(card => card.status === 'open');
        // Reset the execution state too, but only when no contract is open or in flight
        // and no Martingale recovery sequence is active.
        const reset_execution = this.open_contracts.size === 0 && this.pending_legs === 0 && this.recovery.step === 0;
        if (reset_execution) {
            this.recovery = { step: 0 };
            this.cycles.clear();
        }
        this.snapshot = {
            ...this.snapshot,
            cards: open_cards,
            feed: [],
            recovery_status: reset_execution ? 'Initial trade' : this.snapshot.recovery_status,
            stats: {
                ...emptyStats(scope === 'all' ? 0 : this.daily.realized_pnl),
                recovery_step: this.recovery.step,
                current_stake: nextTradeStake(this.settings, this.recovery.step, this.catalog),
                active_contracts: this.open_contracts.size,
            },
            daily_trades: this.daily.trades,
            active_contracts: this.open_contracts.size,
        };
        this.addFeed(
            'info',
            scope === 'all'
                ? 'Local page history cleared. Open contracts and bot configuration are kept. Deriv account transactions were not deleted.'
                : 'Session display cleared. Open contracts and bot configuration are kept. Deriv account transactions were not deleted.'
        );
    }

    /**
     * Clear recent transactions from the display and local storage.
     * Open contracts stay monitored. The bot keeps running. Configuration and
     * Martingale recovery state are not changed. Deriv account records are not deleted.
     */
    clearRecentTransactions(): void {
        clearRecentTransactionsStore();
        const open_cards = this.snapshot.cards.filter(card => card.status === 'open');
        const keep_recovery = this.recovery.step > 0;
        this.snapshot = {
            ...this.snapshot,
            cards: open_cards,
            stats: {
                ...emptyStats(this.daily.realized_pnl),
                consecutive_losses: keep_recovery ? this.snapshot.stats.consecutive_losses : 0,
                recovery_step: this.recovery.step,
                current_stake: nextTradeStake(this.settings, this.recovery.step, this.catalog),
                active_contracts: this.open_contracts.size,
            },
            daily_trades: this.daily.trades,
            active_contracts: this.open_contracts.size,
        };
        this.addFeed(
            'info',
            `Recent transactions cleared. ${open_cards.length} open contract${open_cards.length === 1 ? '' : 's'} still monitored. Bot configuration${keep_recovery ? ` and Martingale step ${this.recovery.step}` : ''} kept. Deriv account transactions were not deleted.`
        );
    }

    private persistRecent(): void {
        const trades: TSpeedStoredTrade[] = this.snapshot.cards
            .filter(card => card.status !== 'open' && card.contract_id !== null)
            .map(card => ({
                id: card.id,
                contract_id: card.contract_id as number,
                leg: card.leg,
                label: card.label,
                contract_type: card.contract_type,
                symbol: card.symbol,
                stake: card.stake,
                payout: card.payout,
                profit: card.profit,
                status: card.status as TSpeedStoredTrade['status'],
                executed_at: card.executed_at,
                settled_at: card.settled_at,
            }));
        saveRecentTransactions(this.account.loginid, trades);
    }

    private haltOpening(reason: string, phase: 'stopped' | 'error' = 'stopped'): void {
        this.stop_requested = true;
        this.stop_reason = reason;
        if (this.open_contracts.size === 0 && this.pending_legs === 0) {
            this.finish(phase, phase === 'error' ? 'Bot stopped' : 'Stopped', reason, phase === 'error' ? 'error' : 'stop');
            return;
        }
        this.setStatus('stopping', `Stopping - ${reason} Open contracts stay monitored.`, reason);
        this.addFeed(phase === 'error' ? 'error' : 'warn', reason);
    }

    private maybeFinishAfterStop(): void {
        if (!this.stop_requested) return;
        if (this.snapshot.phase === 'stopped' || this.snapshot.phase === 'idle' || this.snapshot.phase === 'error') return;
        if (this.open_contracts.size > 0 || this.pending_legs > 0) {
            this.setStatus('stopping', `Stopping - waiting for ${this.open_contracts.size} open contract${this.open_contracts.size === 1 ? '' : 's'} to settle.`, this.stop_reason);
            return;
        }
        this.finish(this.snapshot.reason?.includes('unverified') ? 'error' : 'stopped', 'Stopped', this.stop_reason || 'Stopped by user.');
    }

    private finish(phase: TSpeedPhase, status_text: string, reason: string | null = null, sound: 'stop' | 'error' = 'stop'): void {
        this.stop_requested = true;
        this.stop_reason = reason;
        this.unsubscribeFromTicks();
        // Any finished in-flight work has already released its reservation.
        const pending_open = this.open_contracts.size;
        const take_profit_hit = phase === 'stopped' && /take profit reached/i.test(reason ?? '');
        const final_status = take_profit_hit ? 'STOPPED – TAKE PROFIT REACHED' : status_text;
        this.setStatus(phase, final_status, reason);
        if (reason) this.addFeed(phase === 'error' ? 'error' : 'warn', reason);
        if (pending_open > 0) {
            this.addFeed('info', `${pending_open} open contract${pending_open === 1 ? '' : 's'} still monitored to settlement.`);
        }
        if (take_profit_hit) {
            const final_profit = round2(this.snapshot.stats.session_pnl);
            const target = this.take_profit_target || Number(String(this.settings.take_profit ?? '').trim()) || 0;
            if (!this.take_profit_notified) {
                this.take_profit_notified = true;
                this.callbacks.onSound?.('take_profit');
                this.callbacks.onTakeProfit?.({ profit: final_profit, target, currency: this.account.currency });
            }
            this.callbacks.onNotification?.(
                'Speed Bot: Take Profit reached',
                `Final realized session profit ${final_profit} ${this.account.currency}. Target ${target}. The bot stopped.`
            );
            return;
        }
        this.callbacks.onSound?.(sound);
        this.callbacks.onNotification?.('Speed Bot', reason || status_text);
    }

    stop(): void {
        if (this.snapshot.phase !== 'running' && this.snapshot.phase !== 'stopping') return;
        this.stop_requested = true;
        this.stop_reason = this.stop_reason ?? 'Stopped by user.';
        if (this.open_contracts.size === 0 && this.pending_legs === 0) {
            this.finish('stopped', 'Stopped', 'Stopped by user. No new trade will open.');
            return;
        }
        this.setStatus(
            'stopping',
            `Stopping - no new trade will open. ${this.open_contracts.size} open contract${this.open_contracts.size === 1 ? '' : 's'} stay monitored.`,
            this.stop_reason
        );
        this.addFeed('warn', 'Stop requested. No new trade will open. Open contracts stay monitored to settlement.');
    }

    emergencyHalt(): void {
        this.stop_requested = true;
        this.stop_reason = 'Emergency halt active. No new purchase will be sent.';
        this.unsubscribeFromTicks();
        this.setStatus(
            'stopped',
            `Emergency halt. No new purchase. ${this.open_contracts.size} open contract${this.open_contracts.size === 1 ? '' : 's'} still monitored.`,
            this.stop_reason
        );
        this.addFeed('error', 'Emergency halt pressed. New purchases are blocked.');
        this.callbacks.onSound?.('error');
    }

    /** Close open contracts at market where Deriv allows it. */
    async closeActiveContracts(): Promise<void> {
        const api = this.api ?? getHedgerApi();
        if (!api || typeof api.send !== 'function') {
            this.addFeed('error', 'Cannot close contracts: Deriv is not connected.');
            return;
        }
        const ids = Array.from(this.open_contracts.keys());
        if (!ids.length) {
            this.addFeed('info', 'There are no open contracts to close.');
            return;
        }
        for (const contract_id of ids) {
            try {
                const status = (await api.send({ proposal_open_contract: 1, contract_id })) as {
                    proposal_open_contract?: Record<string, unknown>;
                    error?: unknown;
                };
                if (status?.error) {
                    this.addFeed('error', `Contract ${contract_id}: ${readError(status.error, 'status failed')}`);
                    continue;
                }
                const contract = normaliseContractUpdate(status?.proposal_open_contract ?? {});
                if (!contract || contract.is_sold) continue;
                const can_sell = contract.raw.is_valid_to_sell === true || contract.raw.is_valid_to_sell === 1;
                if (!can_sell) {
                    this.addFeed('warn', `Contract ${contract_id} cannot be closed early. The bot keeps monitoring it to settlement.`);
                    continue;
                }
                const bid = Number(contract.raw.bid_price);
                if (!Number.isFinite(bid) || bid <= 0) {
                    this.addFeed('warn', `Contract ${contract_id} has no sell price yet. The bot keeps monitoring it.`);
                    continue;
                }
                const sell = (await api.send({ sell: contract_id, price: bid, req_id: nextRequestId() })) as {
                    sell?: { sold_for?: unknown };
                    error?: unknown;
                };
                if (sell?.error) {
                    this.addFeed('error', `Contract ${contract_id} sell failed: ${readError(sell.error, 'sell rejected')}`);
                } else {
                    this.addFeed('success', `Sell request accepted for contract ${contract_id} at ${bid}.`);
                }
            } catch (error) {
                this.addFeed('error', `Contract ${contract_id} close failed: ${readError(error, 'sell failed')}`);
            }
        }
    }

    dispose(): void {
        this.disposed = true;
        this.stop_requested = true;
        this.unsubscribeFromTicks();
    }
}

const pv = (value: number): string => (value < 0 ? `-${Math.abs(value)}` : `${value}`);
