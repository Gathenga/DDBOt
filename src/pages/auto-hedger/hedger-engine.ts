import { api_base } from '@/external/bot-skeleton';
import { getExecutionStats } from '@/utils/execution-mode';
import { subscribeToLiveTicks, TLiveTick, TLiveTickStatus } from '@/utils/live-ticks';
import { normaliseContractUpdate, waitForContractUpdate } from '@/pages/analysis-centre/contract-monitor';
import { nextRequestId } from '@/pages/trading-tools/trading-api';
import {
    buildContractCatalog,
    computeNextStakes,
    computePairMath,
    getPair,
    initialRecoveryState,
    loadDailyRecord,
    maxCycles,
    parsePositive,
    parseWhole,
    round2,
    saveDailyRecord,
    TContractOption,
    TContractSide,
    TCycleResult,
    TDailyRecord,
    TPairMath,
    TPairRuntime,
    TProposalLite,
    TRecoveryState,
    TSettings,
    TOffer,
} from './hedger-model';

export type THedgerApi = {
    send: (request: Record<string, unknown>) => Promise<unknown> | unknown;
    forget?: (id: string) => Promise<unknown> | unknown;
    onMessage?: () => {
        subscribe: (callback: (message: unknown) => void) => { unsubscribe: () => void };
    };
    connection?: { readyState?: number };
};

export const getHedgerApi = (): THedgerApi | null => (api_base.api as unknown as THedgerApi | null) ?? null;

/** Read the real contract offers for one symbol from the Deriv API. */
export const fetchSymbolOffers = async (symbol: string): Promise<TOffer[]> => {
    const api = getHedgerApi();
    if (!api || typeof api.send !== 'function' || !symbol) return [];
    try {
        const response = (await api.send({ contracts_for: symbol })) as {
            contracts_for?: { available?: unknown[] } | unknown[];
            error?: unknown;
        };
        if (response?.error || !response?.contracts_for) return [];
        const raw = response.contracts_for;
        const list = Array.isArray(raw) ? raw : Array.isArray(raw.available) ? raw.available : [];
        return list
            .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
            .map(item => ({
                contract_type: String(item.contract_type ?? '').toUpperCase(),
                contract_category: typeof item.contract_category === 'string' ? item.contract_category : undefined,
                contract_display: typeof item.contract_display === 'string' ? item.contract_display : undefined,
                barrier_category: typeof item.barrier_category === 'string' ? item.barrier_category : undefined,
                min_duration: typeof item.min_contract_duration === 'string' ? item.min_contract_duration : undefined,
                max_duration: typeof item.max_contract_duration === 'string' ? item.max_contract_duration : undefined,
            }))
            .filter(item => item.contract_type);
    } catch {
        return [];
    }
};

/** Build the selectable contract catalog from the live Deriv response. */
export const fetchContractCatalog = async (symbol: string): Promise<TContractOption[]> => {
    const offers = await fetchSymbolOffers(symbol);
    return buildContractCatalog(offers);
};

export type TCardStatus = 'idle' | 'preparing' | 'buying' | 'open' | 'won' | 'lost' | 'sold' | 'error' | 'unfilled';

export type THedgerCard = {
    side: 'A' | 'B';
    label: string;
    contract_type: string;
    symbol: string;
    stake: number;
    entry_spot: number | null;
    current_spot: number | null;
    exit_spot: number | null;
    status: TCardStatus;
    payout: number;
    profit: number | null;
    contract_id: number | null;
    error: string | null;
    executed_at: number | null;
    settled_at: number | null;
};

export type THedgerLog = {
    id: string;
    at: number;
    level: 'info' | 'success' | 'warn' | 'error';
    text: string;
};

export type THedgerHistoryRow = {
    id: string;
    cycle: number;
    at: number;
    symbol: string;
    pair_label: string;
    contract_type_a: string;
    contract_type_b: string;
    stake_a: number;
    stake_b: number;
    payout_a: number;
    payout_b: number;
    pnl_a: number;
    pnl_b: number;
    pnl: number;
    outcome: string;
};

export type THedgerTelemetry = {
    ws_status: TLiveTickStatus | 'idle';
    tick_latency_ms: number | null;
    proposal_ms: number | null;
    buy_ack_ms: number | null;
    total_ms: number | null;
    init_ms: number | null;
    api_errors: number;
    reconnects: number;
    active_subscriptions: number;
    last_tick_at: number | null;
};

export type THedgerStats = {
    paired_trades: number;
    winning_pairs: number;
    losing_pairs: number;
    winning_contracts: number;
    losing_contracts: number;
    realized_pnl: number;
    session_pnl: number;
    daily_pnl: number;
    current_cycle: number;
    cycles_completed: number;
    cycles_total: number;
    cycles_remaining: number | null;
    consecutive_losses: number;
};

export type THedgerPhase = 'idle' | 'running' | 'paused' | 'stopping' | 'stopped' | 'error';

export type THedgerSnapshot = {
    phase: THedgerPhase;
    reason: string | null;
    status_text: string;
    symbol: string;
    pair: TPairRuntime;
    cards: { a: THedgerCard; b: THedgerCard };
    pre_trade: TPairMath | null;
    preview_error: string | null;
    preview_loading: boolean;
    next_stakes: { a: number; b: number };
    recovery_status: string;
    stats: THedgerStats;
    history: THedgerHistoryRow[];
    log: THedgerLog[];
    telemetry: THedgerTelemetry;
    current_spot: number | null;
    reference_tick_epoch: number | null;
    next_cycle_at: number | null;
    active_contracts: number;
    account: { loginid: string; currency: string; is_virtual: boolean; balance: number };
    last_tick: TLiveTick | null;
};

export type THedgerAccount = {
    loginid: string;
    currency: string;
    is_virtual: boolean;
    getBalance: () => number;
};

export type THedgerCallbacks = {
    onUpdate: (snapshot: THedgerSnapshot) => void;
    onSound?: (kind: 'start' | 'settle' | 'win' | 'loss' | 'error' | 'stop' | 'take_profit') => void;
    onTakeProfit?: (info: { profit: number; target: number; currency: string }) => void;
    onNotification?: (title: string, body: string) => void;
};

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

const emptyCard = (side: 'A' | 'B', config: TContractSide, symbol: string): THedgerCard => ({
    side,
    label: config.label,
    contract_type: config.contract_type,
    symbol,
    stake: 0,
    entry_spot: null,
    current_spot: null,
    exit_spot: null,
    status: 'idle',
    payout: 0,
    profit: null,
    contract_id: null,
    error: null,
    executed_at: null,
    settled_at: null,
});

const emptyStats = (cycles_total: number, daily_pnl: number): THedgerStats => ({
    paired_trades: 0,
    winning_pairs: 0,
    losing_pairs: 0,
    winning_contracts: 0,
    losing_contracts: 0,
    realized_pnl: 0,
    session_pnl: 0,
    daily_pnl,
    current_cycle: 0,
    cycles_completed: 0,
    cycles_total,
    cycles_remaining: cycles_total > 0 ? cycles_total : null,
    consecutive_losses: 0,
});

const settlementTime = (raw: Record<string, unknown>): number => {
    const value = raw.sell_time ?? raw.date_expiry ?? raw.purchase_time;
    const number = Number(value);
    if (Number.isFinite(number) && number > 0) {
        // Deriv timestamps are in seconds.
        return number > 10_000_000_000 ? number : number * 1000;
    }
    return Date.now();
};

/**
 * The Auto Hedger engine.
 *
 * It uses the shared authenticated Deriv socket (api_base.api) for quotes,
 * purchases, contract monitoring and early sell. It uses the shared live tick
 * feed (live-ticks) for prices. It never opens a second WebSocket.
 *
 * Tick flow for a new session:
 *   START -> subscribe -> first tick (reference, skipped)
 *   -> next tick: request both quotes in parallel -> buy both back to back
 *   -> monitor each contract by its own contract_id -> settle -> next cycle.
 *
 * Execution modes:
 *   once       -> one paired cycle, then stop.
 *   limited    -> run `cycles` paired cycles, then stop.
 *   continuous -> repeat until STOP or a safety limit is reached.
 * Cycles never overlap. A configurable delay is applied before the next cycle.
 */
export class HedgerEngine {
    private api: THedgerApi | null;
    private snapshot: THedgerSnapshot;
    private callbacks: THedgerCallbacks;
    private unsubscribe_ticks: (() => void) | null = null;
    private busy = false;
    private waiting_for_entry = false;
    private reference_epoch: number | null = null;
    private last_tick_epoch: number | null = null;
    private paused = false;
    private stop_requested = false;
    private halted = false;
    private take_profit_notified = false;
    private disposed = false;
    private recovery: TRecoveryState = initialRecoveryState();
    private daily: TDailyRecord;
    private sent_proposal_ids = new Set<string>();
    private open_contract_ids = new Set<number>();
    private tick_handlers = { onTick: () => undefined } as {
        onTick: (tick: TLiveTick) => void;
        onStatus?: (symbol: string, status: TLiveTickStatus) => void;
        onSubscribed?: (symbol: string) => void;
        onError?: (symbol: string, message: string) => void;
    };
    private start_perf: number | null = null;
    private settings: TSettings;
    private catalog: TContractOption[];
    private pair: TPairRuntime;
    private next_cycle_at: number | null = null;

    constructor(
        settings: TSettings,
        account: THedgerAccount,
        callbacks: THedgerCallbacks,
        catalog: TContractOption[] = []
    ) {
        this.settings = { ...settings };
        this.catalog = catalog;
        this.pair = getPair(settings, catalog);
        this.callbacks = callbacks;
        this.api = getHedgerApi();
        this.daily = loadDailyRecord(account.loginid);
        const cycles_total = maxCycles(settings);
        this.snapshot = {
            phase: 'idle',
            reason: null,
            status_text: 'Ready',
            symbol: settings.symbol,
            pair: this.pair,
            cards: {
                a: emptyCard('A', this.pair.a, settings.symbol),
                b: emptyCard('B', this.pair.b, settings.symbol),
            },
            pre_trade: null,
            preview_error: null,
            preview_loading: false,
            next_stakes: {
                a: this.pair.a.stake,
                b: this.pair.b.stake,
            },
            recovery_status: 'Fixed stake',
            stats: emptyStats(cycles_total, this.daily.realized_pnl),
            history: [],
            log: [],
            telemetry: {
                ws_status: 'idle',
                tick_latency_ms: null,
                proposal_ms: null,
                buy_ack_ms: null,
                total_ms: null,
                init_ms: null,
                api_errors: 0,
                reconnects: 0,
                active_subscriptions: 0,
                last_tick_at: null,
            },
            current_spot: null,
            reference_tick_epoch: null,
            next_cycle_at: null,
            active_contracts: 0,
            account: {
                loginid: account.loginid,
                currency: account.currency,
                is_virtual: account.is_virtual,
                balance: account.getBalance(),
            },
            last_tick: null,
        };
        this.account = account;
        this.callbacks.onUpdate(this.snapshot);
    }

    private account: THedgerAccount;

    private emit(): void {
        if (this.disposed) return;
        this.snapshot = {
            ...this.snapshot,
            account: {
                ...this.snapshot.account,
                balance: this.account.getBalance(),
            },
            telemetry: {
                ...this.snapshot.telemetry,
                reconnects: getExecutionStats().reconnects,
                active_subscriptions: (this.unsubscribe_ticks ? 1 : 0) + this.open_contract_ids.size,
            },
            active_contracts: this.open_contract_ids.size,
            next_cycle_at: this.next_cycle_at,
        };
        this.callbacks.onUpdate(this.snapshot);
    }

    private log(level: THedgerLog['level'], text: string): void {
        const entry: THedgerLog = { id: makeId('log'), at: Date.now(), level, text };
        this.snapshot = { ...this.snapshot, log: [entry, ...this.snapshot.log].slice(0, 200) };
        this.emit();
    }

    private setCard(side: 'A' | 'B', patch: Partial<THedgerCard>): void {
        const key = side === 'A' ? 'a' : 'b';
        this.snapshot = {
            ...this.snapshot,
            cards: {
                ...this.snapshot.cards,
                [key]: { ...this.snapshot.cards[key], ...patch },
            },
        };
    }

    private setStatus(phase: THedgerPhase, status_text: string, reason: string | null = null): void {
        this.snapshot = { ...this.snapshot, phase, status_text, reason };
        this.emit();
    }

    /** Keep the PAUSED phase even when status text changes during an open cycle. */
    private setRunStatus(text: string): void {
        if (this.paused && !this.halted && !this.stop_requested) {
            this.setStatus('paused', text);
            return;
        }
        this.setStatus('running', text);
    }

    /**
     * Clear the local display history and statistics. Active contracts stay
     * monitored, open contract ids are kept, and configuration is untouched.
     * This never deletes real Deriv account transactions.
     */
    clearHistory(scope: 'session' | 'all'): void {
        const stats = this.snapshot.stats;
        const keep_cycles = this.isRunning();
        try {
            if (scope === 'all') {
                window.localStorage.removeItem('davies-auto-hedger-daily-v1');
                window.localStorage.removeItem('davies-auto-hedger-sessions');
                this.daily = loadDailyRecord(this.account.loginid);
            }
        } catch {
            // Local storage can be blocked. The in-memory reset still applies.
        }
        const fresh = emptyStats(keep_cycles ? stats.cycles_total : maxCycles(this.settings), scope === 'all' ? 0 : stats.daily_pnl);
        // Also reset the recovery steps and latest contract cards, but only when
        // no contract is open or in flight so real monitoring is not disturbed.
        const reset_execution = !this.busy && !this.hasOpenContracts();
        if (reset_execution) {
            this.recovery = initialRecoveryState();
            this.pair = getPair(this.settings, this.catalog);
        }
        this.snapshot = {
            ...this.snapshot,
            history: [],
            log: [],
            ...(reset_execution
                ? {
                      pair: this.pair,
                      cards: {
                          a: emptyCard('A', this.pair.a, this.settings.symbol),
                          b: emptyCard('B', this.pair.b, this.settings.symbol),
                      },
                      next_stakes: { a: this.pair.a.stake, b: this.pair.b.stake },
                      recovery_status: 'Fixed stake',
                      pre_trade: null,
                  }
                : {}),
            stats: {
                ...fresh,
                cycles_completed: keep_cycles ? stats.cycles_completed : 0,
                current_cycle: keep_cycles ? stats.current_cycle : 0,
                cycles_total: keep_cycles ? stats.cycles_total : fresh.cycles_total,
                cycles_remaining: keep_cycles ? stats.cycles_remaining : fresh.cycles_remaining,
            },
        };
        this.log(
            'info',
            scope === 'all'
                ? 'Local page history cleared. Active contracts and bot configuration are kept. Deriv account transactions were not deleted.'
                : 'Session display cleared. Active contracts and bot configuration are kept. Deriv account transactions were not deleted.'
        );
    }

    private applyStakes(stake_a: number, stake_b: number): void {
        const base_a = this.pair.a.stake;
        const base_b = this.pair.b.stake;
        this.pair = {
            ...this.pair,
            a: { ...this.pair.a, stake: stake_a },
            b: { ...this.pair.b, stake: stake_b },
        };
        this.snapshot = {
            ...this.snapshot,
            pair: this.pair,
            next_stakes: { a: stake_a, b: stake_b },
            cards: {
                a: { ...this.snapshot.cards.a, stake: stake_a, label: this.pair.a.label, contract_type: this.pair.a.contract_type },
                b: { ...this.snapshot.cards.b, stake: stake_b, label: this.pair.b.label, contract_type: this.pair.b.contract_type },
            },
        };
        // Keep the base stakes in the sides for recovery math through the engine settings.
        void base_a;
        void base_b;
    }

    isRunning(): boolean {
        return this.snapshot.phase === 'running' || this.snapshot.phase === 'paused' || this.snapshot.phase === 'stopping';
    }

    hasOpenContracts(): boolean {
        return this.open_contract_ids.size > 0;
    }

    /** Fetch both live quotes, calculate the combined result and show it. No purchase. */
    async previewPair(): Promise<TPairMath | null> {
        const api = getHedgerApi();
        this.api = api;
        if (!api) {
            this.snapshot = { ...this.snapshot, preview_error: 'Deriv is not connected.', preview_loading: false };
            this.emit();
            return null;
        }
        this.pair = getPair(this.settings, this.catalog);
        const side_a = { ...this.pair.a, stake: this.snapshot.next_stakes.a || this.pair.a.stake };
        const side_b = { ...this.pair.b, stake: this.snapshot.next_stakes.b || this.pair.b.stake };
        const stake_a = side_a.stake;
        const stake_b = side_b.stake;
        if (!Number.isFinite(stake_a) || !Number.isFinite(stake_b) || stake_a <= 0 || stake_b <= 0) {
            this.snapshot = { ...this.snapshot, preview_error: 'Enter a valid stake for both contracts.', preview_loading: false };
            this.emit();
            return null;
        }
        this.snapshot = { ...this.snapshot, preview_error: null, preview_loading: true };
        this.emit();
        try {
            const [left, right] = await Promise.all([
                this.requestSideProposal(api, side_a),
                this.requestSideProposal(api, side_b),
            ]);
            if (!left.ok || !right.ok) {
                const message = !left.ok ? `${side_a.label}: ${left.error}` : `${side_b.label}: ${(right as { error: string }).error}`;
                this.snapshot = { ...this.snapshot, preview_error: message, preview_loading: false, pre_trade: null };
                this.emit();
                return null;
            }
            const math = computePairMath(stake_a, stake_b, left.proposal.payout, right.proposal.payout);
            this.snapshot = { ...this.snapshot, preview_error: null, preview_loading: false, pre_trade: math };
            this.emit();
            return math;
        } catch (error) {
            this.snapshot = {
                ...this.snapshot,
                preview_error: error instanceof Error ? error.message : 'Could not get the pair quote.',
                preview_loading: false,
            };
            this.emit();
            return null;
        }
    }

    private proposalRequest(side: TContractSide): Record<string, unknown> {
        // Deriv now refuses CALL/PUT with a barrier. Use HIGHER/LOWER for
        // barrier Rise/Fall contracts, whichever contract type was discovered.
        const contract_type =
            (side.contract_type === 'CALL' || side.contract_type === 'PUT') && side.param_kind === 'barrier'
                ? side.contract_type === 'CALL'
                    ? 'HIGHER'
                    : 'LOWER'
                : side.contract_type;
        const request: Record<string, unknown> = {
            proposal: 1,
            amount: round2(side.stake),
            basis: 'stake',
            contract_type,
            currency: this.account.currency,
            duration: Math.trunc(side.duration),
            duration_unit: side.duration_unit,
            symbol: this.settings.symbol,
            req_id: nextRequestId(),
        };
        if (side.param_kind === 'digit') {
            request.barrier = String(Math.trunc(Number(side.prediction)));
        } else if (side.param_kind === 'tick') {
            request.selected_tick = Math.trunc(Number(side.prediction));
        } else if (side.param_kind === 'barrier') {
            if (side.second_barrier) {
                const parts = side.barrier.split(',').map(part => part.trim());
                request.barrier = parts[0];
                if (parts[1]) request.barrier2 = parts[1];
            } else {
                request.barrier = side.barrier;
            }
        }
        return request;
    }

    private async requestSideProposal(
        api: THedgerApi,
        side: TContractSide
    ): Promise<{ ok: true; proposal: TProposalLite & { id: string } } | { ok: false; error: string; code: string }> {
        try {
            const response = (await api.send(this.proposalRequest(side))) as {
                proposal?: Record<string, unknown>;
                error?: unknown;
            };
            if (response?.error) {
                return { ok: false, error: readError(response.error, 'Deriv rejected the quote request.'), code: errorCode(response.error) };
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
                    contract_type: typeof proposal.contract_type === 'string' ? proposal.contract_type : side.contract_type,
                },
            };
        } catch (error) {
            return { ok: false, error: readError(error, 'The quote request failed.'), code: errorCode(error) };
        }
    }

    private async buySide(
        api: THedgerApi,
        proposal: TProposalLite & { id: string }
    ): Promise<{ ok: true; contract_id: number; buy_price: number; payout: number } | { ok: false; error: string }> {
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
            if (!buy || buy.contract_id === undefined) {
                return { ok: false, error: 'Deriv did not confirm the purchase.' };
            }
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
        this.busy = false;
        this.paused = false;
        this.stop_requested = false;
        this.halted = false;
        this.take_profit_notified = false;
        this.waiting_for_entry = false;
        this.reference_epoch = null;
        this.last_tick_epoch = null;
        this.next_cycle_at = null;
        this.recovery = initialRecoveryState();
        this.pair = getPair(this.settings, this.catalog);
        this.daily = loadDailyRecord(this.account.loginid);
        const cycles_total = maxCycles(this.settings);
        this.snapshot = {
            ...this.snapshot,
            phase: 'running',
            reason: null,
            status_text: 'Starting - waiting for the reference tick',
            symbol: this.settings.symbol,
            pair: this.pair,
            cards: {
                a: emptyCard('A', this.pair.a, this.settings.symbol),
                b: emptyCard('B', this.pair.b, this.settings.symbol),
            },
            pre_trade: null,
            preview_error: null,
            history: [],
            reference_tick_epoch: null,
            next_stakes: { a: this.pair.a.stake, b: this.pair.b.stake },
            recovery_status: 'Fixed stake',
            stats: emptyStats(cycles_total, this.daily.realized_pnl),
            telemetry: {
                ...this.snapshot.telemetry,
                tick_latency_ms: null,
                proposal_ms: null,
                buy_ack_ms: null,
                total_ms: null,
                init_ms: null,
                api_errors: 0,
                last_tick_at: null,
            },
        };
        this.start_perf = perfNow();
        this.log('info', `Starting paired session on ${this.settings.symbol} (${this.pair.label}).`);
        this.subscribeTicks();
        this.callbacks.onSound?.('start');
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
                if (this.start_perf !== null && this.snapshot.telemetry.init_ms === null) {
                    this.snapshot = {
                        ...this.snapshot,
                        telemetry: { ...this.snapshot.telemetry, init_ms: Math.round(perfNow() - this.start_perf) },
                    };
                }
                this.emit();
            },
            onError: (_symbol, message) => {
                this.log('error', `Tick feed error: ${message}`);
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
        if (this.disposed) return;
        if (this.last_tick_epoch !== null && tick.epoch <= this.last_tick_epoch) return;
        this.last_tick_epoch = tick.epoch;
        const tick_latency_ms = Math.max(0, Math.round(perfNow() - tick.received_perf));
        this.snapshot = {
            ...this.snapshot,
            current_spot: tick.price,
            last_tick: tick,
            telemetry: {
                ...this.snapshot.telemetry,
                tick_latency_ms,
                last_tick_at: tick.received_at,
            },
            cards: {
                a: { ...this.snapshot.cards.a, current_spot: tick.price },
                b: { ...this.snapshot.cards.b, current_spot: tick.price },
            },
        };

        // The first tick of a new session is only the reference tick.
        if (this.reference_epoch === null) {
            this.reference_epoch = tick.epoch;
            this.waiting_for_entry = true;
            this.snapshot = { ...this.snapshot, reference_tick_epoch: tick.epoch };
            this.setStatus('running', 'Reference tick captured (skipped). Next tick will be evaluated.');
            this.emit();
            return;
        }

        if (!this.waiting_for_entry || this.busy || this.paused || this.stop_requested || this.halted) {
            this.emit();
            return;
        }
        if (this.snapshot.phase !== 'running') {
            this.emit();
            return;
        }
        if (this.next_cycle_at !== null) {
            if (Date.now() < this.next_cycle_at) {
                this.emit();
                return;
            }
            this.next_cycle_at = null;
        }
        this.waiting_for_entry = false;
        void this.runCycle(tick);
    }

    private checkSessionLimits(): string | null {
        const stats = this.snapshot.stats;
        const tp = Number(this.settings.take_profit);
        const sl = parsePositive(this.settings.stop_loss);
        const daily_limit = parsePositive(this.settings.max_daily_loss);
        const max_exposure = parsePositive(this.settings.max_exposure);
        const balance = this.account.getBalance();

        if (stats.cycles_total > 0 && stats.cycles_completed >= stats.cycles_total) {
            return stats.cycles_total === 1
                ? 'Run once is complete. The bot stopped after one cycle.'
                : `All ${stats.cycles_total} cycles are complete. The bot stopped.`;
        }
        const max_consecutive = parseWhole(this.settings.max_consecutive_losses);
        if (Number.isFinite(max_consecutive) && max_consecutive >= 1 && stats.consecutive_losses >= max_consecutive) {
            return `Maximum consecutive losing cycles reached (${max_consecutive}).`;
        }
        if (Number.isFinite(tp) && tp > 0 && stats.session_pnl >= tp) {
            return `Take profit reached (${round2(stats.session_pnl)} ${this.account.currency}).`;
        }
        if (Number.isFinite(sl) && stats.session_pnl <= -sl) {
            return `Stop loss reached (${round2(stats.session_pnl)} ${this.account.currency}).`;
        }
        if (Number.isFinite(daily_limit) && this.daily.realized_pnl <= -daily_limit) {
            return `Maximum daily loss reached (${round2(this.daily.realized_pnl)} ${this.account.currency}).`;
        }
        const next_total = round2(this.snapshot.next_stakes.a + this.snapshot.next_stakes.b);
        if (Number.isFinite(max_exposure) && next_total > max_exposure) {
            return `Next pair stake ${next_total} is more than the maximum exposure ${max_exposure}.`;
        }
        if (balance > 0 && next_total > balance) {
            return `Next pair stake ${next_total} is more than the account balance ${round2(balance)}.`;
        }
        return null;
    }

    private finish(phase: THedgerPhase, status_text: string, reason: string | null = null, sound: 'stop' | 'error' = 'stop'): void {
        this.unsubscribeFromTicks();
        this.waiting_for_entry = false;
        this.next_cycle_at = null;
        this.busy = false;
        this.paused = false;
        const take_profit_hit = phase === 'stopped' && /take profit reached/i.test(reason ?? '');
        const final_status = take_profit_hit ? 'STOPPED – TAKE PROFIT REACHED' : status_text;
        this.setStatus(phase, final_status, reason);
        if (reason) this.log(phase === 'error' ? 'error' : 'warn', reason);
        if (take_profit_hit) {
            const final_profit = round2(this.snapshot.stats.session_pnl);
            const target = Number(String(this.settings.take_profit ?? '').trim()) || 0;
            if (!this.take_profit_notified) {
                this.take_profit_notified = true;
                this.callbacks.onSound?.('take_profit');
                this.callbacks.onTakeProfit?.({ profit: final_profit, target, currency: this.account.currency });
            }
            this.callbacks.onNotification?.(
                'Auto Hedger: Take Profit reached',
                `Final realized session profit ${final_profit} ${this.account.currency}. Target ${target}. The bot stopped.`
            );
            return;
        }
        this.callbacks.onSound?.(sound);
        this.callbacks.onNotification?.('Auto Hedger', reason || status_text);
    }

    private async runCycle(trigger_tick: TLiveTick): Promise<void> {
        const api = this.api ?? getHedgerApi();
        if (!api || typeof api.send !== 'function') {
            this.finish('error', 'Bot stopped', 'Deriv is not connected.', 'error');
            return;
        }
        this.api = api;
        this.busy = true;
        const limit_reason = this.checkSessionLimits();
        if (limit_reason) {
            this.finish('stopped', 'Stopped', limit_reason);
            return;
        }

        const pair = this.pair;
        const side_a: TContractSide = { ...pair.a, stake: this.snapshot.next_stakes.a || pair.a.stake };
        const side_b: TContractSide = { ...pair.b, stake: this.snapshot.next_stakes.b || pair.b.stake };
        const stake_a = side_a.stake;
        const stake_b = side_b.stake;
        const cycle_number = this.snapshot.stats.cycles_completed + 1;
        const cycles_remaining =
            this.snapshot.stats.cycles_total > 0
                ? Math.max(0, this.snapshot.stats.cycles_total - this.snapshot.stats.cycles_completed)
                : null;
        this.snapshot = {
            ...this.snapshot,
            stats: {
                ...this.snapshot.stats,
                current_cycle: cycle_number,
                cycles_remaining,
            },
        };
        this.setRunStatus(`Cycle ${cycle_number}: requesting both quotes`);
        this.setCard('A', {
            label: pair.a.label,
            contract_type: pair.a.contract_type,
            stake: stake_a,
            status: 'preparing',
            error: null,
            profit: null,
            exit_spot: null,
            entry_spot: null,
            contract_id: null,
            payout: 0,
            executed_at: null,
            settled_at: null,
        });
        this.setCard('B', {
            label: pair.b.label,
            contract_type: pair.b.contract_type,
            stake: stake_b,
            status: 'preparing',
            error: null,
            profit: null,
            exit_spot: null,
            entry_spot: null,
            contract_id: null,
            payout: 0,
            executed_at: null,
            settled_at: null,
        });
        this.emit();

        const quote_started = perfNow();
        const [left, right] = await Promise.all([
            this.requestSideProposal(api, side_a),
            this.requestSideProposal(api, side_b),
        ]);
        const proposal_ms = Math.round(perfNow() - quote_started);

        if (!left.ok || !right.ok) {
            const message = !left.ok ? `${pair.a.label}: ${left.error}` : `${pair.b.label}: ${(right as { error: string }).error}`;
            const code = !left.ok ? left.code : (right as { code: string }).code;
            this.setCard(!left.ok ? 'A' : 'B', { status: 'error', error: message });
            this.snapshot = { ...this.snapshot, telemetry: { ...this.snapshot.telemetry, proposal_ms, api_errors: this.snapshot.telemetry.api_errors + 1 } };
            this.log('error', `Quote failed: ${message}`);
            this.busy = false;
            this.waiting_for_entry = true;
            if (this.stop_requested || this.halted) {
                this.finish('stopped', 'Stopped', 'Stopped by user. No purchase was sent.');
                return;
            }
            if (code === 'InvalidToken' || code === 'MarketIsClosed' || code === 'AuthorizationRequired') {
                this.finish('error', 'Bot stopped', message, 'error');
                return;
            }
            this.setRunStatus('Quote failed. Waiting for the next tick to retry.');
            this.emit();
            return;
        }

        const proposal_a = left.proposal;
        const proposal_b = right.proposal;
        const math = computePairMath(stake_a, stake_b, proposal_a.payout, proposal_b.payout);
        const balance_before = this.account.getBalance();
        const exposure_reason =
            Number.isFinite(parsePositive(this.settings.max_exposure)) && math.total_cost > parsePositive(this.settings.max_exposure)
                ? `Pair cost ${math.total_cost} is more than the maximum exposure ${this.settings.max_exposure}.`
                : balance_before > 0 && math.total_cost > balance_before
                  ? `Pair cost ${math.total_cost} is more than the account balance ${round2(balance_before)}.`
                  : null;
        if (exposure_reason) {
            this.snapshot = { ...this.snapshot, pre_trade: math };
            this.finish('stopped', 'Stopped', exposure_reason);
            return;
        }

        this.snapshot = {
            ...this.snapshot,
            pre_trade: math,
            telemetry: { ...this.snapshot.telemetry, proposal_ms },
        };
        this.emit();

        // Send both purchases in the same tick turn. Do not wait for one result
        // before sending the other. Each purchase is confirmed by its own
        // contract_id before the cards show it as open.
        this.setRunStatus(`Cycle ${cycle_number}: sending both purchases`);
        this.setCard('A', { status: 'buying', payout: proposal_a.payout });
        this.setCard('B', { status: 'buying', payout: proposal_b.payout });
        this.emit();

        const buy_started = perfNow();
        const buy_a_promise = this.buySide(api, proposal_a);
        const buy_b_promise = this.buySide(api, proposal_b);
        const [result_a, result_b] = await Promise.allSettled([buy_a_promise, buy_b_promise]);
        const buy_ack_ms = Math.round(perfNow() - buy_started);
        const total_ms = Math.round(perfNow() - trigger_tick.received_perf);
        let bought_a = result_a.status === 'fulfilled' && result_a.value.ok ? result_a.value : null;
        let bought_b = result_b.status === 'fulfilled' && result_b.value.ok ? result_b.value : null;
        const error_a = result_a.status === 'fulfilled' && !result_a.value.ok ? result_a.value.error : result_a.status === 'rejected' ? 'Purchase failed.' : null;
        const error_b = result_b.status === 'fulfilled' && !result_b.value.ok ? result_b.value.error : result_b.status === 'rejected' ? 'Purchase failed.' : null;

        this.snapshot = {
            ...this.snapshot,
            telemetry: {
                ...this.snapshot.telemetry,
                buy_ack_ms,
                total_ms,
                api_errors: this.snapshot.telemetry.api_errors + (error_a ? 1 : 0) + (error_b ? 1 : 0),
            },
        };
        this.emit();

        const bought_at = Date.now();
        if (bought_a) {
            this.open_contract_ids.add(bought_a.contract_id);
            this.setCard('A', {
                status: 'open',
                contract_id: bought_a.contract_id,
                stake: bought_a.buy_price,
                payout: bought_a.payout || proposal_a.payout,
                entry_spot: proposal_a.spot ?? this.snapshot.current_spot,
                error: null,
                executed_at: bought_at,
            });
            this.log('success', `${pair.a.label} bought: contract ${bought_a.contract_id}, stake ${bought_a.buy_price}.`);
        } else {
            this.setCard('A', { status: 'unfilled', error: error_a || 'Purchase not confirmed.' });
            this.log('error', `${pair.a.label} purchase failed: ${error_a || 'not confirmed'}.`);
        }
        if (bought_b) {
            this.open_contract_ids.add(bought_b.contract_id);
            this.setCard('B', {
                status: 'open',
                contract_id: bought_b.contract_id,
                stake: bought_b.buy_price,
                payout: bought_b.payout || proposal_b.payout,
                entry_spot: proposal_b.spot ?? this.snapshot.current_spot,
                error: null,
                executed_at: bought_at,
            });
            this.log('success', `${pair.b.label} bought: contract ${bought_b.contract_id}, stake ${bought_b.buy_price}.`);
        } else {
            this.setCard('B', { status: 'unfilled', error: error_b || 'Purchase not confirmed.' });
            this.log('error', `${pair.b.label} purchase failed: ${error_b || 'not confirmed'}.`);
        }
        this.emit();

        let unmatched = false;
        // Partial execution policy: one side filled, the other did not.
        if (bought_a && !bought_b && this.settings.unmatched_policy === 'retry' && !this.stop_requested && !this.halted) {
            this.log('warn', `${pair.b.label} was not filled. Retrying the opposite side once with a new quote.`);
            const retry_quote = await this.requestSideProposal(api, side_b);
            if (retry_quote.ok) {
                const retry_buy = await this.buySide(api, retry_quote.proposal);
                if (retry_buy.ok) {
                    bought_b = retry_buy;
                    this.open_contract_ids.add(retry_buy.contract_id);
                    this.setCard('B', {
                        status: 'open',
                        contract_id: retry_buy.contract_id,
                        stake: retry_buy.buy_price,
                        payout: retry_buy.payout || retry_quote.proposal.payout,
                        entry_spot: retry_quote.proposal.spot ?? this.snapshot.current_spot,
                        error: null,
                        executed_at: Date.now(),
                    });
                    this.log('warn', `${pair.b.label} retry filled as contract ${retry_buy.contract_id}. Entry time and spot can differ from ${pair.a.label}.`);
                    this.emit();
                }
            }
        }
        if (bought_b && !bought_a && this.settings.unmatched_policy === 'retry' && !this.stop_requested && !this.halted) {
            this.log('warn', `${pair.a.label} was not filled. Retrying the opposite side once with a new quote.`);
            const retry_quote = await this.requestSideProposal(api, side_a);
            if (retry_quote.ok) {
                const retry_buy = await this.buySide(api, retry_quote.proposal);
                if (retry_buy.ok) {
                    bought_a = retry_buy;
                    this.open_contract_ids.add(retry_buy.contract_id);
                    this.setCard('A', {
                        status: 'open',
                        contract_id: retry_buy.contract_id,
                        stake: retry_buy.buy_price,
                        payout: retry_buy.payout || retry_quote.proposal.payout,
                        entry_spot: retry_quote.proposal.spot ?? this.snapshot.current_spot,
                        error: null,
                        executed_at: Date.now(),
                    });
                    this.log('warn', `${pair.a.label} retry filled as contract ${retry_buy.contract_id}. Entry time and spot can differ from ${pair.b.label}.`);
                    this.emit();
                }
            }
        }
        if ((bought_a && !bought_b) || (bought_b && !bought_a)) {
            unmatched = true;
            this.log('warn', 'Only one side is open. This position is not hedged. The bot monitors it to settlement.');
        }
        if (!bought_a && !bought_b) {
            this.busy = false;
            this.waiting_for_entry = true;
            if (this.stop_requested || this.halted) {
                this.finish('stopped', 'Stopped', 'Stopped by user. No purchase was confirmed.');
                return;
            }
            this.setRunStatus('Neither purchase was confirmed. Waiting for the next tick.');
            this.emit();
            return;
        }

        // Monitor every confirmed contract by its own contract_id.
        const monitor = async (
            side: 'A' | 'B',
            bought: { contract_id: number; buy_price: number; payout: number } | null,
            expected_payout: number
        ): Promise<{ settlement_pnl: number; update_status: string }> => {
            if (!bought) return { settlement_pnl: 0, update_status: 'unfilled' };
            const label = side === 'A' ? pair.a.label : pair.b.label;
            this.setRunStatus(`Monitoring contract ${bought.contract_id} (${label})`);
            const result = await waitForContractUpdate(bought.contract_id, 30 * 60 * 1000);
            this.open_contract_ids.delete(bought.contract_id);
            if (!result.ok) {
                const card = this.snapshot.cards[side.toLowerCase() as 'a' | 'b'];
                this.setCard(side, { status: 'error', error: result.error });
                this.log('error', `Contract ${bought.contract_id} status failed: ${result.error}`);
                this.emit();
                // The result is unverified. Keep P/L at 0 for the total and stop the bot.
                this.halted = true;
                this.snapshot = {
                    ...this.snapshot,
                    cards: { ...this.snapshot.cards, [side.toLowerCase() as 'a' | 'b']: { ...card, profit: null } },
                };
                return { settlement_pnl: 0, update_status: 'unverified' };
            }
            const settled = result.settled;
            const won = settled.status === 'won' || (settled.profit !== null && settled.profit > 0);
            const profit =
                settled.profit !== null ? settled.profit : won ? expected_payout - bought.buy_price : -bought.buy_price;
            const settled_at = settlementTime(settled.raw);
            this.setCard(side, {
                status: won ? 'won' : settled.status === 'sold' ? 'sold' : 'lost',
                profit: round2(profit),
                exit_spot: settled.exit_tick ?? this.snapshot.current_spot,
                entry_spot: settled.entry_tick ?? this.snapshot.cards[side.toLowerCase() as 'a' | 'b'].entry_spot,
                payout: settled.payout ?? expected_payout,
                contract_id: bought.contract_id,
                settled_at,
            });
            this.log('info', `Contract ${bought.contract_id} settled: ${settled.status}, profit ${round2(profit)}.`);
            this.emit();
            return { settlement_pnl: profit, update_status: settled.status };
        };

        const [settle_a, settle_b] = await Promise.all([
            monitor('A', bought_a, proposal_a.payout),
            monitor('B', bought_b, proposal_b.payout),
        ]);

        const pnl_a = round2(settle_a.settlement_pnl);
        const pnl_b = round2(settle_b.settlement_pnl);
        const pnl = round2(pnl_a + pnl_b);
        const unverified = settle_a.update_status === 'unverified' || settle_b.update_status === 'unverified';
        const a_won = pnl_a > 0;
        const b_won = pnl_b > 0;
        const both_bought = Boolean(bought_a && bought_b);

        // Update stats only from real settlement values.
        const stats = { ...this.snapshot.stats };
        stats.cycles_completed += 1;
        stats.session_pnl = round2(stats.session_pnl + pnl);
        stats.realized_pnl = round2(stats.realized_pnl + pnl);
        stats.consecutive_losses = pnl < 0 ? stats.consecutive_losses + 1 : 0;
        stats.cycles_remaining = stats.cycles_total > 0 ? Math.max(0, stats.cycles_total - stats.cycles_completed) : null;
        if (both_bought) {
            stats.paired_trades += 1;
            if (pnl > 0) stats.winning_pairs += 1;
            else if (pnl < 0) stats.losing_pairs += 1;
        }
        if (bought_a) {
            if (a_won) stats.winning_contracts += 1;
            else if (!unverified) stats.losing_contracts += 1;
        }
        if (bought_b) {
            if (b_won) stats.winning_contracts += 1;
            else if (!unverified) stats.losing_contracts += 1;
        }
        if (!unverified) {
            this.daily = {
                ...this.daily,
                realized_pnl: round2(this.daily.realized_pnl + pnl),
                paired_trades: this.daily.paired_trades + (both_bought ? 1 : 0),
            };
            saveDailyRecord(this.daily);
        }

        const cycle_result: TCycleResult = { pnl, session_pnl: stats.session_pnl, a_won, b_won };
        const recovery = computeNextStakes(this.settings, cycle_result, this.recovery);
        this.recovery = { steps: recovery.steps, streak_a: recovery.streak_a, streak_b: recovery.streak_b };
        this.applyStakes(recovery.stake_a, recovery.stake_b);

        const row: THedgerHistoryRow = {
            id: makeId('row'),
            cycle: cycle_number,
            at: Date.now(),
            symbol: this.settings.symbol,
            pair_label: pair.label,
            contract_type_a: pair.a.contract_type,
            contract_type_b: pair.b.contract_type,
            stake_a,
            stake_b,
            payout_a: Math.round(this.snapshot.cards.a.payout * 100) / 100,
            payout_b: Math.round(this.snapshot.cards.b.payout * 100) / 100,
            pnl_a,
            pnl_b,
            pnl,
            outcome: unmatched ? 'Single side (not hedged)' : pnl > 0 ? 'Pair win' : pnl < 0 ? 'Pair loss' : 'Break even',
        };

        this.snapshot = {
            ...this.snapshot,
            stats: { ...stats, daily_pnl: this.daily.realized_pnl },
            history: [row, ...this.snapshot.history].slice(0, 100),
            recovery_status: recovery.note,
        };
        this.log(
            pnl > 0 ? 'success' : pnl < 0 ? 'warn' : 'info',
            `Cycle ${cycle_number} result: combined ${pnl >= 0 ? '+' : ''}${pnl} ${this.account.currency} (${pair.a.label} ${pnl_a}, ${pair.b.label} ${pnl_b}).`
        );
        this.callbacks.onSound?.(pnl > 0 ? 'win' : pnl < 0 ? 'loss' : 'settle');
        this.callbacks.onNotification?.(
            pnl >= 0 ? 'Auto Hedger: pair settled' : 'Auto Hedger: pair settled in loss',
            `Cycle ${cycle_number}: combined ${pnl >= 0 ? '+' : ''}${pnl} ${this.account.currency}.`
        );
        this.emit();

        if (unverified || unmatched) {
            const reason = unverified
                ? 'A contract status could not be verified. The bot stopped and made no guess about profit or loss.'
                : 'Only one side of the pair was filled. The bot stopped and did not treat this as a hedged pair.';
            this.finish(unverified ? 'error' : 'stopped', 'Stopped', reason, unverified ? 'error' : 'stop');
            return;
        }
        if (this.halted || this.stop_requested) {
            this.finish('stopped', 'Stopped', 'Stopped by user after the open contracts settled.');
            return;
        }
        if (this.paused) {
            this.busy = false;
            this.setStatus('paused', 'Paused after settlement');
            return;
        }
        const next_limit = this.checkSessionLimits();
        if (next_limit) {
            this.finish('stopped', 'Stopped', next_limit);
            return;
        }
        this.busy = false;
        this.waiting_for_entry = true;
        const delay = parseWhole(this.settings.cycle_delay_ms) || 0;
        this.next_cycle_at = delay > 0 ? Date.now() + delay : null;
        const next_cycle = stats.cycles_completed + 1;
        const schedule_text =
            delay > 0
                ? `Next cycle in ${(delay / 1000).toFixed(delay % 1000 === 0 ? 0 : 1)} s`
                : 'Waiting for the next tick';
        this.setStatus(
            'running',
            `${schedule_text} for cycle ${next_cycle}${stats.cycles_total > 0 ? ` of ${stats.cycles_total}` : ''}`
        );
        this.emit();
    }

    stop(): void {
        this.stop_requested = true;
        this.halted = true;
        this.next_cycle_at = null;
        if (this.unsubscribe_ticks && !this.busy && !this.hasOpenContracts()) {
            this.finish('stopped', 'Stopped', 'Stopped by user.');
            return;
        }
        if (this.busy || this.hasOpenContracts()) {
            this.setStatus('stopping', 'Stopping - waiting for open contracts to settle');
            this.log('warn', 'Stop requested. No new cycle will start. Open contracts stay monitored until settlement.');
            return;
        }
        this.finish('stopped', 'Stopped', 'Stopped by user.');
    }

    emergencyHalt(): void {
        this.halted = true;
        this.stop_requested = true;
        this.waiting_for_entry = false;
        this.next_cycle_at = null;
        if (this.unsubscribe_ticks) {
            this.unsubscribeFromTicks();
        }
        this.setStatus('stopped', 'Emergency halt', 'Emergency halt active. No new purchase will be sent.');
        this.log('error', 'Emergency halt pressed. New purchases are blocked.');
        this.callbacks.onSound?.('error');
    }

    pause(): void {
        if (this.snapshot.phase !== 'running') return;
        this.paused = true;
        this.waiting_for_entry = false;
        this.next_cycle_at = null;
        this.setStatus('paused', this.hasOpenContracts() ? 'Paused - open contracts stay monitored' : 'Paused');
        this.log('info', 'Bot paused. No new cycle will start. Open contracts stay monitored.');
    }

    resume(): void {
        if (!this.paused || this.halted || this.stop_requested) return;
        this.paused = false;
        this.next_cycle_at = null;
        this.setStatus('running', 'Resumed - waiting for the next tick');
        this.log('info', 'Bot resumed. The next tick will be evaluated.');
        // A queued tick must not trigger a purchase; wait for a fresh tick.
        this.waiting_for_entry = true;
        this.emit();
    }

    /**
     * Close open contracts at market where Deriv allows it. Tick contracts
     * often cannot be sold early; in that case the bot reports it and keeps
     * monitoring the contract to settlement.
     */
    async closeActiveContracts(): Promise<void> {
        const api = this.api ?? getHedgerApi();
        if (!api || typeof api.send !== 'function') {
            this.log('error', 'Cannot close contracts: Deriv is not connected.');
            return;
        }
        const ids = Array.from(this.open_contract_ids);
        if (!ids.length) {
            this.log('info', 'There are no open contracts to close.');
            return;
        }
        for (const contract_id of ids) {
            try {
                const status = (await api.send({ proposal_open_contract: 1, contract_id })) as {
                    proposal_open_contract?: Record<string, unknown>;
                    error?: unknown;
                };
                if (status?.error) {
                    this.log('error', `Contract ${contract_id}: ${readError(status.error, 'status failed')}`);
                    continue;
                }
                const contract = normaliseContractUpdate(status?.proposal_open_contract ?? {});
                if (!contract) continue;
                if (contract.is_sold) continue;
                const can_sell = contract.raw.is_valid_to_sell === true || contract.raw.is_valid_to_sell === 1;
                if (!can_sell) {
                    this.log('warn', `Contract ${contract_id} cannot be closed early. The bot keeps monitoring it to settlement.`);
                    continue;
                }
                const bid = Number(contract.raw.bid_price);
                if (!Number.isFinite(bid) || bid <= 0) {
                    this.log('warn', `Contract ${contract_id} has no sell price yet. The bot keeps monitoring it.`);
                    continue;
                }
                const sell = (await api.send({ sell: contract_id, price: bid, req_id: nextRequestId() })) as {
                    sell?: { sold_for?: unknown };
                    error?: unknown;
                };
                if (sell?.error) {
                    this.log('error', `Contract ${contract_id} sell failed: ${readError(sell.error, 'sell rejected')}`);
                } else {
                    this.log('success', `Sell request accepted for contract ${contract_id} at ${bid}.`);
                }
            } catch (error) {
                this.log('error', `Contract ${contract_id} close failed: ${readError(error, 'sell failed')}`);
            }
        }
    }

    dispose(): void {
        this.disposed = true;
        this.stop_requested = true;
        this.unsubscribeFromTicks();
    }
}
