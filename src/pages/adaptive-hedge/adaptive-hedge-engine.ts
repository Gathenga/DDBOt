import { subscribeToLiveTicks, TLiveTick, TLiveTickStatus } from '@/utils/live-ticks';
import { waitForContractUpdate } from '@/pages/analysis-centre/contract-monitor';
import { nextRequestId } from '@/pages/trading-tools/trading-api';
import {
    fetchContractCatalog,
    fetchSymbolOffers,
    getHedgerApi,
    THedgerApi,
} from '@/pages/auto-hedger/hedger-engine';
import {
    parsePositive,
    parseWhole,
    round2,
    TContractOption,
    TContractSide,
    TProposalLite,
    TPairMath,
} from '@/pages/auto-hedger/hedger-model';
import {
    adaptiveBaseStake,
    adaptivePairMath,
    adaptiveSide,
    evaluateWinSetup,
    identifyWinner,
    recoveryAfterFollow,
    shouldReassess,
    stakeForSide,
    TAdaptiveSettings,
    TDirection,
    TWinnerOutcome,
    WIN_RECONFIRM_TICKS,
} from './adaptive-hedge-model';

export { fetchContractCatalog, fetchSymbolOffers };

export type TAdaptiveApi = THedgerApi;

export type TAdaptiveStage = 'discovery' | 'follow';
export type TAdaptivePhase = 'idle' | 'discovering' | 'following' | 'reassessing' | 'stopping' | 'stopped' | 'error';
export type TAdaptiveCardStatus = 'open' | 'won' | 'lost' | 'sold' | 'error';

export type TAdaptiveCard = {
    id: string;
    stage: TAdaptiveStage;
    side: TDirection;
    label: string;
    contract_type: string;
    symbol: string;
    stake: number;
    entry_spot: number | null;
    current_spot: number | null;
    exit_spot: number | null;
    status: TAdaptiveCardStatus;
    payout: number;
    profit: number | null;
    contract_id: number | null;
    error: string | null;
    purchased_at: number | null;
    settled_at: number | null;
};

export type TAdaptiveLogEntry = {
    id: string;
    at: number;
    level: 'info' | 'success' | 'warn' | 'error';
    text: string;
};

export type TAdaptiveNotice = {
    id: string;
    won: boolean;
    profit: number;
    label: string;
    contract_id: number | null;
    text: string;
};

export type TAdaptiveStats = {
    discovery_cycles: number;
    follow_trades: number;
    total_trades: number;
    settled: number;
    wins: number;
    losses: number;
    contract_a_cost: number;
    contract_b_cost: number;
    contract_a_payout: number;
    contract_b_payout: number;
    contract_a_net: number;
    contract_b_net: number;
    discovery_pnl: number;
    follow_pnl: number;
    recovery_spend: number;
    total_pnl: number;
    consecutive_follow_losses: number;
    total_consecutive_losses: number;
    recovery_step: number;
    recovery_active: boolean;
    winner: TDirection | null;
    active_direction: TDirection | null;
    paused_direction: TDirection | null;
    reassessment_pending: boolean;
    discovery_attempts: number;
    follow_since_discovery: number;
};

export type TAdaptivePreview = {
    a_label: string;
    b_label: string;
    a_cost: number;
    b_cost: number;
    a_payout: number;
    b_payout: number;
    math: TPairMath;
};

export type TAdaptiveSnapshot = {
    phase: TAdaptivePhase;
    stage: TAdaptiveStage;
    status_text: string;
    reason: string | null;
    symbol: string;
    stats: TAdaptiveStats;
    cards: TAdaptiveCard[];
    log: TAdaptiveLogEntry[];
    recovery_note: string;
    preview: TAdaptivePreview | null;
    preview_error: string | null;
    active_contracts: number;
    current_spot: number | null;
    account: { loginid: string; currency: string; is_virtual: boolean; balance: number };
    last_tick: TLiveTick | null;
};

export type TAdaptiveAccount = {
    loginid: string;
    currency: string;
    is_virtual: boolean;
    getBalance: () => number;
};

export type TAdaptiveCallbacks = {
    onUpdate: (snapshot: TAdaptiveSnapshot) => void;
    onNotice?: (notice: TAdaptiveNotice) => void;
    onSound?: (kind: 'start' | 'win' | 'loss' | 'purchase' | 'stop' | 'error' | 'take_profit') => void;
    onTakeProfit?: (info: { profit: number; target: number; currency: string }) => void;
    onNotification?: (title: string, body: string) => void;
};

type TBuyResult = { ok: true; contract_id: number; buy_price: number; payout: number; at: number } | { ok: false; error: string };
type TSettledSummary = { bought: boolean; won: boolean; profit: number; unverified: boolean };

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

const emptyStats = (): TAdaptiveStats => ({
    discovery_cycles: 0,
    follow_trades: 0,
    total_trades: 0,
    settled: 0,
    wins: 0,
    losses: 0,
    contract_a_cost: 0,
    contract_b_cost: 0,
    contract_a_payout: 0,
    contract_b_payout: 0,
    contract_a_net: 0,
    contract_b_net: 0,
    discovery_pnl: 0,
    follow_pnl: 0,
    recovery_spend: 0,
    total_pnl: 0,
    consecutive_follow_losses: 0,
    total_consecutive_losses: 0,
    recovery_step: 0,
    recovery_active: false,
    winner: null,
    active_direction: null,
    paused_direction: null,
    reassessment_pending: false,
    discovery_attempts: 0,
    follow_since_discovery: 0,
});

const other = (side: TDirection): TDirection => (side === 'A' ? 'B' : 'A');

/**
 * Adaptive Hedge AI engine.
 *
 * INITIAL DUAL HEDGING -> IDENTIFY WINNING SIDE -> FOLLOW WINNING SIDE ->
 * REASSESS WHEN NECESSARY.
 *
 * It uses the shared authenticated Deriv socket for quotes, purchases and
 * contract monitoring, and the shared live tick feed. Every decision comes
 * from real settled contract results. Cycles never overlap, so one tick can
 * never start a duplicate purchase.
 */
export class AdaptiveHedgeEngine {
    private api: TAdaptiveApi | null;
    private snapshot: TAdaptiveSnapshot;
    private callbacks: TAdaptiveCallbacks;
    private account: TAdaptiveAccount;
    private settings: TAdaptiveSettings;
    private catalog: TContractOption[];
    private unsubscribe_ticks: (() => void) | null = null;
    private tick_handlers = { onTick: () => undefined } as {
        onTick: (tick: TLiveTick) => void;
        onStatus?: (symbol: string, status: TLiveTickStatus) => void;
        onSubscribed?: (symbol: string) => void;
        onError?: (symbol: string, message: string) => void;
    };
    private disposed = false;
    private stop_requested = false;
    private halted = false;
    private take_profit_notified = false;
    private busy = false;
    private waiting_for_entry = false;
    private reference_epoch: number | null = null;
    private last_tick_epoch: number | null = null;
    private stage: TAdaptiveStage = 'discovery';
    private direction: TDirection | null = null;
    private discovery_attempts = 0;
    private follow_since_discovery = 0;
    private consecutive_follow_losses = 0;
    private recovery_step = 0;
    private tick_prices: number[] = [];
    private reconfirm_after_loss = false;
    private win_confirmations = 0;
    private filter_blocked_note: string | null = null;
    private clear_epoch = 0;
    private open_contract_ids = new Set<number>();
    private open_exposure = 0;
    private sent_proposal_ids = new Set<string>();

    constructor(
        settings: TAdaptiveSettings,
        account: TAdaptiveAccount,
        callbacks: TAdaptiveCallbacks,
        catalog: TContractOption[] = []
    ) {
        this.settings = { ...settings };
        this.account = account;
        this.callbacks = callbacks;
        this.catalog = catalog;
        this.api = getHedgerApi();
        this.snapshot = {
            phase: 'idle',
            stage: 'discovery',
            status_text: 'Ready',
            reason: null,
            symbol: settings.symbol,
            stats: emptyStats(),
            cards: [],
            log: [],
            recovery_note: 'Dual probes use the configured base stakes for both contracts.',
            preview: null,
            preview_error: null,
            active_contracts: 0,
            current_spot: null,
            account: {
                loginid: account.loginid,
                currency: account.currency,
                is_virtual: account.is_virtual,
                balance: account.getBalance(),
            },
            last_tick: null,
        };
    }

    private emit(): void {
        if (this.disposed) return;
        this.snapshot = {
            ...this.snapshot,
            symbol: this.settings.symbol,
            stage: this.stage,
            active_contracts: this.open_contract_ids.size,
            account: { ...this.snapshot.account, balance: this.account.getBalance() },
        };
        this.callbacks.onUpdate(this.snapshot);
    }

    private setStatus(phase: TAdaptivePhase, status_text: string, reason: string | null = null): void {
        this.snapshot = { ...this.snapshot, phase, status_text, reason };
        this.emit();
    }

    private addLog(level: TAdaptiveLogEntry['level'], text: string): void {
        const entry: TAdaptiveLogEntry = { id: makeId('log'), at: Date.now(), level, text };
        this.snapshot = { ...this.snapshot, log: [entry, ...this.snapshot.log].slice(0, 120) };
        this.emit();
    }

    private updateStats(patch: Partial<TAdaptiveStats>): void {
        this.snapshot = { ...this.snapshot, stats: { ...this.snapshot.stats, ...patch } };
    }

    private patchCardByContract(contract_id: number, patch: Partial<TAdaptiveCard>): void {
        this.snapshot = {
            ...this.snapshot,
            cards: this.snapshot.cards.map(card => (card.contract_id === contract_id ? { ...card, ...patch } : card)),
        };
        this.emit();
    }

    isRunning(): boolean {
        return (
            this.snapshot.phase === 'discovering' ||
            this.snapshot.phase === 'following' ||
            this.snapshot.phase === 'reassessing' ||
            this.snapshot.phase === 'stopping'
        );
    }

    hasOpenContracts(): boolean {
        return this.open_contract_ids.size > 0;
    }

    private proposalRequest(side: TContractSide, stake: number): Record<string, unknown> {
        const contract_type =
            (side.contract_type === 'CALL' || side.contract_type === 'PUT') && side.param_kind === 'barrier'
                ? side.contract_type === 'CALL'
                    ? 'HIGHER'
                    : 'LOWER'
                : side.contract_type;
        const request: Record<string, unknown> = {
            proposal: 1,
            amount: round2(stake),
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

    private async requestProposal(
        api: TAdaptiveApi,
        side: TContractSide,
        stake: number
    ): Promise<{ ok: true; proposal: TProposalLite & { id: string } } | { ok: false; error: string; code: string }> {
        try {
            const response = (await api.send(this.proposalRequest(side, stake))) as {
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
                    contract_type: typeof proposal.contract_type === 'string' ? proposal.contract_type : side.contract_type,
                },
            };
        } catch (error) {
            return { ok: false, error: readError(error, 'The quote request failed.'), code: errorCode(error) };
        }
    }

    private async buyProposal(api: TAdaptiveApi, proposal: TProposalLite & { id: string }): Promise<TBuyResult> {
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
            const at = Date.now();
            if (response?.error) return { ok: false, error: readError(response.error, 'Deriv rejected the purchase.') };
            const buy = response?.buy;
            if (!buy || buy.contract_id === undefined) return { ok: false, error: 'Deriv did not confirm the purchase.' };
            return {
                ok: true,
                contract_id: Number(buy.contract_id),
                buy_price: Number(buy.buy_price ?? proposal.ask_price),
                payout: Number(buy.payout ?? proposal.payout),
                at,
            };
        } catch (error) {
            return { ok: false, error: readError(error, 'The purchase request failed.') };
        }
    }

    /** Fetch both discovery quotes with base stakes. No purchase is sent. */
    async previewPair(): Promise<TPairMath | null> {
        const api = getHedgerApi();
        this.api = api;
        if (!api || typeof api.send !== 'function') {
            this.snapshot = { ...this.snapshot, preview_error: 'Deriv is not connected.', preview: null };
            this.emit();
            return null;
        }
        const side_a = adaptiveSide(this.settings, 'A', this.catalog);
        const side_b = adaptiveSide(this.settings, 'B', this.catalog);
        const stake_a = adaptiveBaseStake(this.settings, 'A');
        const stake_b = adaptiveBaseStake(this.settings, 'B');
        if (stake_a <= 0 || stake_b <= 0) {
            this.snapshot = { ...this.snapshot, preview_error: 'Enter a valid stake for both contracts.', preview: null };
            this.emit();
            return null;
        }
        try {
            const [left, right] = await Promise.all([
                this.requestProposal(api, side_a, stake_a),
                this.requestProposal(api, side_b, stake_b),
            ]);
            if (!left.ok || !right.ok) {
                const message = !left.ok ? `${side_a.label}: ${left.error}` : `${side_b.label}: ${(right as { error: string }).error}`;
                this.snapshot = { ...this.snapshot, preview_error: message, preview: null };
                this.emit();
                return null;
            }
            const math = adaptivePairMath(stake_a, stake_b, left.proposal.payout, right.proposal.payout);
            this.snapshot = {
                ...this.snapshot,
                preview_error: null,
                preview: {
                    a_label: side_a.label,
                    b_label: side_b.label,
                    a_cost: round2(left.proposal.ask_price),
                    b_cost: round2(right.proposal.ask_price),
                    a_payout: round2(left.proposal.payout),
                    b_payout: round2(right.proposal.payout),
                    math,
                },
            };
            this.emit();
            return math;
        } catch (error) {
            this.snapshot = {
                ...this.snapshot,
                preview_error: error instanceof Error ? error.message : 'Could not get the pair quote.',
                preview: null,
            };
            this.emit();
            return null;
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
        this.stop_requested = false;
        this.halted = false;
        this.take_profit_notified = false;
        this.busy = false;
        this.waiting_for_entry = false;
        this.reference_epoch = null;
        this.last_tick_epoch = null;
        this.stage = 'discovery';
        this.direction = null;
        this.discovery_attempts = 0;
        this.follow_since_discovery = 0;
        this.consecutive_follow_losses = 0;
        this.recovery_step = 0;
        this.tick_prices = [];
        this.reconfirm_after_loss = false;
        this.win_confirmations = 0;
        this.filter_blocked_note = null;
        this.clear_epoch += 1;
        this.open_contract_ids.clear();
        this.open_exposure = 0;
        this.sent_proposal_ids.clear();
        this.snapshot = {
            ...this.snapshot,
            phase: 'discovering',
            stage: 'discovery',
            reason: null,
            status_text: 'Starting - waiting for the reference tick',
            symbol: this.settings.symbol,
            stats: emptyStats(),
            cards: [],
            log: [],
            recovery_note: 'Dual probes use the configured base stakes for both contracts.',
            preview: null,
            preview_error: null,
            active_contracts: 0,
            current_spot: null,
            last_tick: null,
        };
        this.subscribeTicks();
        this.callbacks.onSound?.('start');
        this.addLog(
            'info',
            `Adaptive Hedge AI started on ${this.settings.symbol}. Mode: ${
                this.settings.mode === 'discovery'
                    ? 'Probe only'
                    : this.settings.mode === 'winner_follow'
                      ? 'Win-only follow'
                      : this.settings.mode === 'rehedge'
                        ? 'Win-only + periodic probe'
                        : this.settings.mode === 'switching'
                          ? 'Win-only + rotate on losses'
                          : 'Win-only autonomous'
            }. Win filter: ${this.settings.win_filter ? 'on' : 'off'}.`
        );
        this.emit();
    }

    private subscribeTicks(): void {
        this.unsubscribeFromTicks();
        this.tick_handlers = {
            onTick: tick => this.onTick(tick),
            onStatus: (_symbol, status) => {
                this.snapshot = { ...this.snapshot, account: { ...this.snapshot.account } };
                if (status === 'disconnected') this.addLog('warn', 'Live tick feed disconnected. Reconnecting.');
                this.emit();
            },
            onSubscribed: () => this.emit(),
            onError: (_symbol, message) => this.addLog('error', `Tick feed error: ${message}`),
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
        if (this.last_tick_epoch !== null && tick.epoch <= this.last_tick_epoch) return;
        this.last_tick_epoch = tick.epoch;
        this.tick_prices = [...this.tick_prices.slice(-4), tick.price];
        this.snapshot = {
            ...this.snapshot,
            current_spot: tick.price,
            last_tick: tick,
            cards: this.snapshot.cards.map(card =>
                card.status === 'open' ? { ...card, current_spot: tick.price } : card
            ),
        };

        if (this.reference_epoch === null) {
            this.reference_epoch = tick.epoch;
            this.waiting_for_entry = true;
            this.setStatus(
                this.stage === 'discovery' ? 'discovering' : 'following',
                'Reference tick captured (skipped). Next tick will be evaluated.'
            );
            return;
        }

        if (!this.waiting_for_entry || this.busy || this.stop_requested || this.halted) {
            this.emit();
            return;
        }
        if (!this.isRunning()) {
            this.emit();
            return;
        }
        // Win filter: in the win-only stage, buy the active side only when
        // real tick prices support it. After a loss, wait for two confirming
        // ticks before the next real purchase.
        if (this.stage === 'follow' && this.direction && this.settings.win_filter) {
            const side_config = adaptiveSide(this.settings, this.direction, this.catalog);
            const setup = evaluateWinSetup(side_config.contract_type, this.tick_prices);
            if (!setup.pass) {
                this.win_confirmations = 0;
                this.waiting_for_entry = true;
                if (this.filter_blocked_note !== setup.reason) {
                    this.filter_blocked_note = setup.reason;
                    this.addLog('info', setup.reason);
                }
                this.setStatus('following', `${setup.reason} Waiting for the next tick.`);
                return;
            }
            const needed = this.reconfirm_after_loss ? WIN_RECONFIRM_TICKS : 1;
            if (this.win_confirmations + 1 < needed) {
                this.win_confirmations += 1;
                this.waiting_for_entry = true;
                const text = `Win filter passed. Confirmation ${this.win_confirmations} of ${needed} after the loss. Waiting for the next tick before buying.`;
                this.addLog('info', text);
                this.setStatus('following', text);
                return;
            }
            this.filter_blocked_note = null;
        }
        this.waiting_for_entry = false;
        void this.runNextCycle(tick);
    }

    private checkSessionLimits(new_exposure: number): string | null {
        const stats = this.snapshot.stats;
        const tp = Number(this.settings.take_profit);
        const sl = Number(this.settings.stop_loss);
        const max_exposure = parsePositive(this.settings.max_exposure);
        const max_trades = parseWhole(this.settings.max_trades);
        const balance = this.account.getBalance();

        if (Number.isFinite(max_trades) && max_trades > 0 && stats.total_trades >= max_trades) {
            return `Maximum trades reached (${max_trades}).`;
        }
        if (Number.isFinite(tp) && tp > 0 && stats.total_pnl >= tp) {
            return `Take profit reached (${round2(stats.total_pnl)} ${this.account.currency}).`;
        }
        if (Number.isFinite(sl) && sl > 0 && stats.total_pnl <= -sl) {
            return `Stop loss reached (${round2(stats.total_pnl)} ${this.account.currency}).`;
        }
        const exposure = round2(this.open_exposure + new_exposure);
        if (Number.isFinite(max_exposure) && exposure > max_exposure) {
            return `Next trade would make exposure ${exposure}, more than the maximum exposure ${max_exposure}.`;
        }
        if (balance > 0 && exposure > balance) {
            return `Next trade is more than the account balance (${round2(balance)}).`;
        }
        return null;
    }

    private finish(phase: 'stopped' | 'error', status_text: string, reason: string | null = null, sound: 'stop' | 'error' = 'stop'): void {
        this.stop_requested = true;
        this.waiting_for_entry = false;
        this.busy = false;
        this.unsubscribeFromTicks();
        const take_profit_hit = phase === 'stopped' && /take profit reached/i.test(reason ?? '');
        const final_status = take_profit_hit ? 'STOPPED – TAKE PROFIT REACHED' : status_text;
        this.setStatus(phase, final_status, reason);
        if (reason) this.addLog(phase === 'error' ? 'error' : 'warn', reason);
        if (take_profit_hit) {
            const final_profit = round2(this.snapshot.stats.total_pnl);
            const target = Number(String(this.settings.take_profit ?? '').trim()) || 0;
            if (!this.take_profit_notified) {
                this.take_profit_notified = true;
                this.callbacks.onSound?.('take_profit');
                this.callbacks.onTakeProfit?.({ profit: final_profit, target, currency: this.account.currency });
            }
            this.callbacks.onNotification?.(
                'Adaptive Hedge AI: Take Profit reached',
                `Final realized session profit ${final_profit} ${this.account.currency}. Target ${target}. The bot stopped.`
            );
            return;
        }
        this.callbacks.onSound?.(sound);
        this.callbacks.onNotification?.('Adaptive Hedge AI', reason || status_text);
    }

    private failNextWait(message: string): void {
        this.busy = false;
        this.waiting_for_entry = true;
        if (this.stop_requested || this.halted) {
            this.finish('stopped', 'Stopped', 'Stopped by user. No purchase was sent.');
            return;
        }
        this.setStatus(this.stage === 'discovery' ? 'discovering' : 'following', `${message} Waiting for the next tick to retry.`);
    }

    private async runNextCycle(trigger: TLiveTick): Promise<void> {
        const api = this.api ?? getHedgerApi();
        this.api = api;
        if (!api || typeof api.send !== 'function') {
            this.finish('error', 'Bot stopped', 'Deriv is not connected.', 'error');
            return;
        }
        this.busy = true;
        if (this.stage === 'discovery' || !this.direction) {
            if (this.stage === 'follow' && !this.direction) this.stage = 'discovery';
            await this.executeDiscovery(api, trigger);
            return;
        }
        await this.executeFollow(api, trigger, this.direction);
    }

    private async executeDiscovery(api: TAdaptiveApi, trigger: TLiveTick): Promise<void> {
        const epoch = this.clear_epoch;
        const reassessing = this.direction !== null;
        const planned_a = adaptiveBaseStake(this.settings, 'A');
        const planned_b = adaptiveBaseStake(this.settings, 'B');
        const limit_reason = this.checkSessionLimits(round2(planned_a + planned_b));
        if (limit_reason) {
            this.finish('stopped', 'Stopped', limit_reason);
            return;
        }
        const side_a = adaptiveSide(this.settings, 'A', this.catalog);
        const side_b = adaptiveSide(this.settings, 'B', this.catalog);
        this.updateStats({ reassessment_pending: reassessing });
        this.setStatus(
            reassessing ? 'reassessing' : 'discovering',
            reassessing
                ? `Reassessment: requesting paired quotes for ${side_a.label} and ${side_b.label}`
                : `Discovery: requesting paired quotes for ${side_a.label} and ${side_b.label}`
        );

        const [quote_a, quote_b] = await Promise.all([
            this.requestProposal(api, side_a, planned_a),
            this.requestProposal(api, side_b, planned_b),
        ]);
        if (!quote_a.ok || !quote_b.ok) {
            const message = !quote_a.ok ? `${side_a.label}: ${quote_a.error}` : `${side_b.label}: ${(quote_b as { error: string }).error}`;
            const code = !quote_a.ok ? quote_a.code : (quote_b as { code: string }).code;
            this.addLog('error', `Quote failed: ${message}`);
            if (code === 'InvalidToken' || code === 'MarketIsClosed' || code === 'AuthorizationRequired') {
                this.finish('error', 'Bot stopped', message, 'error');
                return;
            }
            this.failNextWait('Paired quote failed.');
            return;
        }

        const actual_cost = round2(quote_a.proposal.ask_price + quote_b.proposal.ask_price);
        const exposure_reason = this.checkSessionLimits(round2(actual_cost - planned_a - planned_b));
        if (exposure_reason) {
            this.finish('stopped', 'Stopped', exposure_reason);
            return;
        }
        if (this.stop_requested || this.halted) {
            this.finish('stopped', 'Stopped', 'Stopped by user. No purchase was sent.');
            return;
        }
        if (epoch !== this.clear_epoch) {
            this.abandonCycleAfterClear();
            return;
        }

        this.setStatus(
            reassessing ? 'reassessing' : 'discovering',
            `${reassessing ? 'Reassessment' : 'Discovery'}: sending both purchases`
        );
        // Send both purchases in the same turn so they are as close as the API allows.
        const buy_started = perfNow();
        const [bought_a, bought_b] = await Promise.all([
            this.buyProposal(api, quote_a.proposal),
            this.buyProposal(api, quote_b.proposal),
        ]);
        const ack_ms = Math.round(perfNow() - buy_started);
        const total_ms = Math.round(perfNow() - trigger.received_perf);

        type BoughtLeg = { side: TDirection; side_config: TContractSide; proposal: TProposalLite & { id: string }; result: TBuyResult };
        const legs: BoughtLeg[] = [
            { side: 'A', side_config: side_a, proposal: quote_a.proposal, result: bought_a },
            { side: 'B', side_config: side_b, proposal: quote_b.proposal, result: bought_b },
        ];
        const cards_open: TAdaptiveCard[] = [];
        const confirmed: Array<{ leg: BoughtLeg; contract_id: number; buy_price: number; payout: number; at: number }> = [];
        for (const leg of legs) {
            if (!leg.result.ok) {
                this.addLog('error', `${leg.side_config.label} purchase failed: ${leg.result.error}`);
                continue;
            }
            const bought = leg.result;
            this.open_contract_ids.add(bought.contract_id);
            this.open_exposure = round2(this.open_exposure + bought.buy_price);
            confirmed.push({ leg, contract_id: bought.contract_id, buy_price: bought.buy_price, payout: bought.payout, at: bought.at });
            cards_open.push({
                id: `ct-${bought.contract_id}`,
                stage: 'discovery',
                side: leg.side,
                label: leg.side_config.label,
                contract_type: leg.side_config.contract_type,
                symbol: this.settings.symbol,
                stake: round2(bought.buy_price),
                entry_spot: leg.proposal.spot ?? this.snapshot.current_spot,
                current_spot: this.snapshot.current_spot,
                exit_spot: null,
                status: 'open',
                payout: round2(bought.payout || leg.proposal.payout),
                profit: null,
                contract_id: bought.contract_id,
                error: null,
                purchased_at: bought.at,
                settled_at: null,
            });
            this.addLog(
                'success',
                `${leg.side === 'A' ? 'Contract A' : 'Contract B'} (${leg.side_config.label}) bought: contract ${bought.contract_id}, stake ${round2(bought.buy_price)} ${this.account.currency}, at ${new Date(bought.at).toLocaleTimeString()}.`
            );
        }

        if (!confirmed.length) {
            this.failNextWait('Neither discovery purchase was confirmed.');
            return;
        }

        const cost_a = confirmed.find(item => item.leg.side === 'A')?.buy_price ?? 0;
        const cost_b = confirmed.find(item => item.leg.side === 'B')?.buy_price ?? 0;
        const stats = { ...this.snapshot.stats };
        stats.total_trades += confirmed.length;
        stats.contract_a_cost = round2(stats.contract_a_cost + cost_a);
        stats.contract_b_cost = round2(stats.contract_b_cost + cost_b);
        this.snapshot = {
            ...this.snapshot,
            stats,
            cards: [...cards_open, ...this.snapshot.cards].slice(0, 60),
        };
        if (confirmed.length < 2) {
            this.addLog('warn', 'Partial discovery fill: only one contract was confirmed. The result may be unclear and the ambiguity rule will apply.');
        }
        this.addLog('info', `Discovery quotes and purchases completed in ${ack_ms} ms. Tick to confirmation: ${total_ms} ms.`);
        this.callbacks.onSound?.('purchase');
        this.setStatus(reassessing ? 'reassessing' : 'discovering', `Monitoring ${confirmed.length} discovery contract(s) to settlement`);

        const summaries = await Promise.all(
            confirmed.map(item =>
                this.monitorContract(
                    'discovery',
                    item.leg.side,
                    item.leg.side_config.label,
                    item.contract_id,
                    item.buy_price,
                    item.payout,
                    item.leg.proposal.spot ?? this.snapshot.current_spot
                )
            )
        );
        const summary_a = confirmed.some(item => item.leg.side === 'A') ? summaries[confirmed.findIndex(item => item.leg.side === 'A')] : null;
        const summary_b = confirmed.some(item => item.leg.side === 'B') ? summaries[confirmed.findIndex(item => item.leg.side === 'B')] : null;
        const unverified = summaries.some(item => item.unverified);
        const pnl = round2(summaries.reduce((sum, item) => sum + item.profit, 0));

        if (epoch !== this.clear_epoch) {
            this.abandonCycleAfterClear();
            return;
        }

        if (unverified) {
            this.halted = true;
            this.finish(
                'error',
                'Bot stopped',
                'A discovery contract status could not be verified. The bot stopped and made no guess about profit or loss.',
                'error'
            );
            return;
        }

        const final_stats = { ...this.snapshot.stats };
        final_stats.discovery_cycles += 1;
        final_stats.discovery_pnl = round2(final_stats.discovery_pnl + pnl);
        final_stats.total_pnl = round2(final_stats.total_pnl + pnl);
        final_stats.total_consecutive_losses = pnl < 0 ? final_stats.total_consecutive_losses + 1 : 0;
        this.snapshot = { ...this.snapshot, stats: final_stats };
        this.addLog(
            pnl >= 0 ? 'success' : 'warn',
            `${reassessing ? 'Reassessment' : 'Discovery'} cycle settled: combined ${pnl >= 0 ? '+' : ''}${pnl} ${this.account.currency}.`
        );

        const outcome: TWinnerOutcome = identifyWinner(
            {
                a_bought: Boolean(summary_a?.bought),
                b_bought: Boolean(summary_b?.bought),
                a_won: Boolean(summary_a?.bought && summary_a.won),
                b_won: Boolean(summary_b?.bought && summary_b.won),
                attempts: this.discovery_attempts + 1,
            },
            this.settings.ambiguity_rule,
            this.direction
        );
        this.discovery_attempts += 1;
        this.updateStats({ discovery_attempts: this.discovery_attempts });

        if (this.halted || this.stop_requested) {
            this.finish('stopped', 'Stopped', 'Stopped by user after the discovery contracts settled.');
            return;
        }

        this.addLog(outcome.ambiguous ? 'warn' : 'success', outcome.reason);

        if (outcome.action === 'stop') {
            this.updateStats({ reassessment_pending: false });
            this.finish('stopped', 'Stopped', outcome.reason);
            return;
        }
        if (outcome.action === 'repeat' || outcome.winner === 'none') {
            // Another paired discovery will run on the next tick.
            this.discovery_attempts = outcome.action === 'repeat' ? this.discovery_attempts : 0;
            this.updateStats({ reassessment_pending: true, discovery_attempts: this.discovery_attempts });
            this.busy = false;
            this.waiting_for_entry = true;
            this.setStatus('reassessing', `${outcome.reason} Waiting for the next tick.`);
            return;
        }

        const winner = outcome.winner;
        const winner_label = winner === 'A' ? 'Contract A' : 'Contract B';
        const paused_label = winner === 'A' ? 'Contract B' : 'Contract A';
        const was_reassessment = reassessing;
        this.direction = winner;
        this.discovery_attempts = 0;
        this.follow_since_discovery = 0;
        this.consecutive_follow_losses = 0;
        this.recovery_step = 0;
        this.reconfirm_after_loss = false;
        this.win_confirmations = 0;
        this.filter_blocked_note = null;
        this.updateStats({
            winner,
            active_direction: winner,
            paused_direction: other(winner),
            reassessment_pending: false,
            discovery_attempts: 0,
            follow_since_discovery: 0,
            consecutive_follow_losses: 0,
            recovery_step: 0,
            recovery_active: false,
        });
        this.addLog('success', `Winner selected: ${winner_label}. Active win-only side: ${winner_label}. Left side (not traded): ${paused_label}.`);

        if (this.settings.mode === 'discovery' && !was_reassessment) {
            this.finish(
                'stopped',
                'Stopped',
                `Discovery complete. Winning side: ${winner_label}. Mode A stops after discovery, so no following trades were opened.`
            );
            return;
        }

        this.stage = 'follow';
        this.busy = false;
        this.waiting_for_entry = true;
        this.setStatus(
            'following',
            `Winner: ${winner_label}. Win-only buying on ${winner_label}. ${paused_label} is left alone. ${this.settings.win_filter ? 'The win filter will check live ticks before each buy. ' : ''}Waiting for the next tick.`
        );
        this.emit();
    }

    private async executeFollow(api: TAdaptiveApi, trigger: TLiveTick, direction: TDirection): Promise<void> {
        const epoch = this.clear_epoch;
        const side_config = adaptiveSide(this.settings, direction, this.catalog);
        const side_label = direction === 'A' ? 'Contract A' : 'Contract B';
        const stake = stakeForSide(this.settings, direction, this.recovery_step);
        const limit_reason = this.checkSessionLimits(stake);
        if (limit_reason) {
            this.finish('stopped', 'Stopped', limit_reason);
            return;
        }
        this.setStatus(
            'following',
            `Winner follow: requesting a quote for ${side_label} (${side_config.label}) with stake ${stake}`
        );
        const quote = await this.requestProposal(api, side_config, stake);
        if (!quote.ok) {
            this.addLog('error', `Quote failed for ${side_label}: ${quote.error}`);
            if (quote.code === 'InvalidToken' || quote.code === 'MarketIsClosed' || quote.code === 'AuthorizationRequired') {
                this.finish('error', 'Bot stopped', quote.error, 'error');
                return;
            }
            this.failNextWait('Winner-following quote failed.');
            return;
        }
        const exposure_reason = this.checkSessionLimits(round2(quote.proposal.ask_price - stake));
        if (exposure_reason) {
            this.finish('stopped', 'Stopped', exposure_reason);
            return;
        }
        if (this.stop_requested || this.halted) {
            this.finish('stopped', 'Stopped', 'Stopped by user. No purchase was sent.');
            return;
        }
        if (epoch !== this.clear_epoch) {
            this.abandonCycleAfterClear();
            return;
        }
        this.setStatus('following', `Win-only buy: sending the purchase for ${side_label}`);
        const buy = await this.buyProposal(api, quote.proposal);
        if (!buy.ok) {
            this.addLog('error', `${side_label} purchase failed: ${buy.error}`);
            this.failNextWait('Winner-following purchase was not confirmed.');
            return;
        }
        const total_ms = Math.round(perfNow() - trigger.received_perf);
        this.open_contract_ids.add(buy.contract_id);
        this.open_exposure = round2(this.open_exposure + buy.buy_price);
        this.reconfirm_after_loss = false;
        this.win_confirmations = 0;

        const card: TAdaptiveCard = {
            id: `ct-${buy.contract_id}`,
            stage: 'follow',
            side: direction,
            label: side_config.label,
            contract_type: side_config.contract_type,
            symbol: this.settings.symbol,
            stake: round2(buy.buy_price),
            entry_spot: quote.proposal.spot ?? this.snapshot.current_spot,
            current_spot: this.snapshot.current_spot,
            exit_spot: null,
            status: 'open',
            payout: round2(buy.payout || quote.proposal.payout),
            profit: null,
            contract_id: buy.contract_id,
            error: null,
            purchased_at: buy.at,
            settled_at: null,
        };
        const stats = { ...this.snapshot.stats };
        stats.total_trades += 1;
        stats.follow_trades += 1;
        if (direction === 'A') stats.contract_a_cost = round2(stats.contract_a_cost + buy.buy_price);
        else stats.contract_b_cost = round2(stats.contract_b_cost + buy.buy_price);
        if (this.recovery_step > 0) stats.recovery_spend = round2(stats.recovery_spend + buy.buy_price);
        this.snapshot = { ...this.snapshot, stats, cards: [card, ...this.snapshot.cards].slice(0, 60) };
        this.addLog(
            'success',
            `Winner follow ${side_label === 'Contract A' ? 'Contract A' : 'Contract B'} (${side_config.label}) bought: contract ${buy.contract_id}, stake ${round2(buy.buy_price)}${this.recovery_step > 0 ? ` (recovery step ${this.recovery_step})` : ''}, at ${new Date(buy.at).toLocaleTimeString()}. Tick to confirmation: ${total_ms} ms.`
        );
        this.callbacks.onSound?.('purchase');
        this.setStatus('following', `Monitoring winner-following contract ${buy.contract_id} (${side_config.label})`);

        const summary = await this.monitorContract(
            'follow',
            direction,
            side_config.label,
            buy.contract_id,
            buy.buy_price,
            buy.payout || quote.proposal.payout,
            quote.proposal.spot ?? this.snapshot.current_spot
        );
        if (summary.unverified) {
            this.halted = true;
            this.finish(
                'error',
                'Bot stopped',
                'The winner-following contract status could not be verified. The bot stopped and made no guess about profit or loss.',
                'error'
            );
            return;
        }

        const pnl = round2(summary.profit);
        if (epoch !== this.clear_epoch) {
            this.abandonCycleAfterClear();
            return;
        }
        const next_stats = { ...this.snapshot.stats };
        next_stats.follow_pnl = round2(next_stats.follow_pnl + pnl);
        next_stats.total_pnl = round2(next_stats.total_pnl + pnl);
        next_stats.total_consecutive_losses = pnl < 0 ? next_stats.total_consecutive_losses + 1 : 0;
        this.follow_since_discovery += 1;
        this.consecutive_follow_losses = pnl < 0 ? this.consecutive_follow_losses + 1 : 0;
        if (pnl < 0) {
            this.reconfirm_after_loss = true;
            this.win_confirmations = 0;
        } else {
            this.reconfirm_after_loss = false;
            this.win_confirmations = 0;
        }
        const recovery = recoveryAfterFollow(this.settings, this.recovery_step, pnl);
        this.recovery_step = recovery.step;
        next_stats.follow_since_discovery = this.follow_since_discovery;
        next_stats.consecutive_follow_losses = this.consecutive_follow_losses;
        next_stats.recovery_step = recovery.step;
        next_stats.recovery_active = recovery.step > 0;
        next_stats.active_direction = direction;
        next_stats.paused_direction = other(direction);
        this.snapshot = { ...this.snapshot, stats: next_stats, recovery_note: recovery.note };
        this.addLog(pnl >= 0 ? 'success' : 'warn', `Win-only trade settled: ${pnl >= 0 ? '+' : ''}${pnl} ${this.account.currency}. ${recovery.note}`);
        if (pnl < 0 && this.settings.win_filter) {
            this.addLog('info', `Loss recorded. The bot now needs ${WIN_RECONFIRM_TICKS} win-filter confirmations before the next buy. No purchase is sent until then.`);
        }

        if (this.halted || this.stop_requested) {
            this.finish('stopped', 'Stopped', 'Stopped by user after the open contract settled.');
            return;
        }
        if (recovery.stop_reason) {
            this.finish('stopped', 'Stopped', recovery.stop_reason);
            return;
        }
        const limit_after = this.checkSessionLimits(stakeForSide(this.settings, direction, this.recovery_step));
        if (limit_after) {
            this.finish('stopped', 'Stopped', limit_after);
            return;
        }
        const reassess_reason = shouldReassess(this.settings, {
            follow_since_discovery: this.follow_since_discovery,
            consecutive_follow_losses: this.consecutive_follow_losses,
            pending_reassess: false,
        });
        if (reassess_reason) {
            this.stage = 'discovery';
            this.updateStats({ reassessment_pending: true });
            this.addLog('info', reassess_reason);
            this.busy = false;
            this.waiting_for_entry = true;
            this.setStatus('reassessing', `${reassess_reason} Waiting for the next tick to run a new paired discovery.`);
            return;
        }
        const next_stake = stakeForSide(this.settings, direction, this.recovery_step);
        this.busy = false;
        this.waiting_for_entry = true;
        this.setStatus(
            'following',
            `Win-only buying on ${direction === 'A' ? 'Contract A' : 'Contract B'} only. Next stake ${next_stake}${this.recovery_step > 0 ? ` (recovery step ${this.recovery_step})` : ''}. Waiting for the next tick${this.settings.win_filter ? ' and the win filter' : ''}.`
        );
        this.emit();
    }

    private async monitorContract(
        stage: TAdaptiveStage,
        side: TDirection,
        label: string,
        contract_id: number,
        buy_price: number,
        expected_payout: number,
        expected_entry: number | null
    ): Promise<TSettledSummary> {
        const result = await waitForContractUpdate(contract_id, 30 * 60 * 1000);
        this.open_contract_ids.delete(contract_id);
        this.open_exposure = Math.max(0, round2(this.open_exposure - buy_price));
        if (this.disposed) return { bought: true, won: false, profit: 0, unverified: true };
        if (!result.ok) {
            this.patchCardByContract(contract_id, { status: 'error', error: result.error, profit: null });
            this.addLog('error', `Contract ${contract_id} status failed: ${result.error}. Profit is not guessed.`);
            return { bought: true, won: false, profit: 0, unverified: true };
        }
        const settled = result.settled;
        const won = settled.status === 'won' || (settled.profit !== null && settled.profit > 0);
        const profit =
            settled.profit !== null ? round2(settled.profit) : round2(won ? expected_payout - buy_price : -buy_price);
        const settled_at = settlementTime(settled.raw);
        const payout = settled.payout ?? expected_payout;
        const status: TAdaptiveCardStatus = won ? 'won' : settled.status === 'sold' ? 'sold' : 'lost';
        this.patchCardByContract(contract_id, {
            status,
            profit,
            payout: round2(payout),
            exit_spot: settled.exit_tick ?? this.snapshot.current_spot,
            entry_spot: settled.entry_tick ?? expected_entry,
            settled_at,
            error: null,
        });

        const stats = { ...this.snapshot.stats };
        stats.settled += 1;
        if (won) stats.wins += 1;
        else if (profit < 0) stats.losses += 1;
        if (side === 'A') {
            stats.contract_a_payout = round2(stats.contract_a_payout + payout);
            stats.contract_a_net = round2(stats.contract_a_net + profit);
        } else {
            stats.contract_b_payout = round2(stats.contract_b_payout + payout);
            stats.contract_b_net = round2(stats.contract_b_net + profit);
        }
        this.snapshot = { ...this.snapshot, stats };

        const side_label = side === 'A' ? 'Contract A' : 'Contract B';
        this.addLog(
            won ? 'success' : 'error',
            `${stage === 'discovery' ? 'Dual probe' : 'Win-only buy'} ${side_label} (${label}) contract ${contract_id} settled: ${won ? 'WIN' : 'LOSS'} ${profit >= 0 ? '+' : ''}${profit} ${this.account.currency}.`
        );
        this.callbacks.onNotice?.({
            id: makeId('notice'),
            won,
            profit,
            label: `${side_label} · ${label}`,
            contract_id,
            text:
                stage === 'discovery'
                    ? `Dual probe contract ${contract_id} settled.`
                    : `Win-only contract ${contract_id} settled.`,
        });
        this.callbacks.onSound?.(won ? 'win' : profit < 0 ? 'loss' : 'stop');
        this.callbacks.onNotification?.(
            won ? 'Adaptive Hedge AI: contract won' : 'Adaptive Hedge AI: contract lost',
            `${side_label} ${label}: ${profit >= 0 ? '+' : ''}${profit} ${this.account.currency}.`
        );
        return { bought: true, won, profit, unverified: false };
    }

    /**
     * Reset the displayed trades, statistics and execution state. Open
     * contracts stay monitored, configuration stays intact, and real Deriv
     * account transactions are never deleted.
     */
    clearHistory(scope: 'session' | 'all'): void {
        const was_running = this.isRunning();
        this.clear_epoch += 1;
        try {
            if (scope === 'all') window.localStorage.removeItem('davies-adaptive-hedge-history-v1');
        } catch {
            // Local storage can be blocked. The in-memory reset still applies.
        }
        const open_cards = this.snapshot.cards.filter(card => card.status === 'open');
        this.direction = null;
        this.stage = 'discovery';
        this.discovery_attempts = 0;
        this.follow_since_discovery = 0;
        this.consecutive_follow_losses = 0;
        this.recovery_step = 0;
        this.reconfirm_after_loss = false;
        this.win_confirmations = 0;
        this.filter_blocked_note = null;
        if (!was_running) {
            this.stop_requested = false;
            this.halted = false;
            this.busy = false;
            this.waiting_for_entry = false;
        } else if (!this.busy) {
            this.waiting_for_entry = true;
        }
        this.snapshot = {
            ...this.snapshot,
            phase: was_running ? 'discovering' : 'idle',
            stage: 'discovery',
            status_text: was_running
                ? 'History cleared. A new dual probe starts on the next tick.'
                : 'Ready',
            reason: null,
            stats: emptyStats(),
            cards: open_cards,
            log: [],
            recovery_note: 'Dual probes use the configured base stakes for both contracts.',
            preview: null,
            preview_error: null,
            active_contracts: this.open_contract_ids.size,
        };
        this.addLog(
            'info',
            scope === 'all'
                ? 'All local page history cleared. Open contracts stay monitored and your configuration is kept. Deriv account transactions were not deleted.'
                : 'Session display cleared. Open contracts stay monitored and your configuration is kept. Deriv account transactions were not deleted.'
        );
    }

    /** Stop the rest of an in-flight cycle after the user cleared history. */
    private abandonCycleAfterClear(): void {
        this.busy = false;
        if (this.stop_requested || this.halted) {
            this.finish('stopped', 'Stopped', 'Stopped by user.');
            return;
        }
        this.direction = null;
        this.stage = 'discovery';
        this.waiting_for_entry = true;
        this.setStatus('discovering', 'History cleared. A new dual probe starts on the next tick.');
    }

    stop(): void {
        if (!this.isRunning()) return;
        this.stop_requested = true;
        if (this.busy || this.hasOpenContracts()) {
            this.setStatus('stopping', 'Stopping - no new trade will open. Open contracts stay monitored.');
            this.addLog('warn', 'Stop requested. Open contracts stay monitored until settlement.');
            return;
        }
        this.finish('stopped', 'Stopped', 'Stopped by user.');
    }

    emergencyHalt(): void {
        if (!this.isRunning() && this.snapshot.phase === 'idle') return;
        this.halted = true;
        this.stop_requested = true;
        this.waiting_for_entry = false;
        this.unsubscribeFromTicks();
        this.updateStats({ reassessment_pending: false });
        this.setStatus(
            'stopped',
            'Emergency stop',
            `Emergency halt active. No new purchase will be sent. ${this.open_contract_ids.size} open contract(s) stay monitored.`
        );
        this.addLog('error', 'Emergency halt pressed. New purchases are blocked.');
        this.callbacks.onSound?.('error');
    }

    dispose(): void {
        this.disposed = true;
        this.stop_requested = true;
        this.unsubscribeFromTicks();
    }
}

