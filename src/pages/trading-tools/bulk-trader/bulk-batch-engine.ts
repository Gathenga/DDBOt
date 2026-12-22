import type {
    TProposal,
    TProposalResult,
    TPurchase,
    TPurchaseContext,
    TPurchaseResult,
} from '../trading-api';
import { formatApiError, PurchaseGuard, type TInstrument } from '../trading-tools-utils';
import { bulkConfirmationSpanMs, clampBulkConcurrency, type TBulkItemStatus } from './bulk-trader-utils';

export type TBulkLogTone = 'info' | 'success' | 'error' | 'warn';

export type TBulkItem = {
    index: number;
    status: TBulkItemStatus;
    proposal?: TProposal;
    purchase?: TPurchase;
    error?: string;
    error_code?: string;
    quote_ms?: number;
    buy_ms?: number;
    quote_attempts?: number;
    buy_attempts?: number;
    requested_at?: number;
    quoted_at?: number;
    submitted_at?: number;
    confirmed_at?: number;
};

export type TBulkBatchDeps = {
    batch_id: string;
    count: number;
    instrument: TInstrument;
    currency: string;
    buy_context: TPurchaseContext;
    max_concurrent?: number;
    available_balance?: number | null;
    requestProposal: (instrument: TInstrument, currency: string) => Promise<TProposalResult>;
    buyProposal: (
        proposal: Pick<TProposal, 'id' | 'ask_price'>,
        context?: TPurchaseContext
    ) => Promise<TPurchaseResult>;
    checkStop: () => boolean;
    waitIfPaused: () => Promise<void>;
    onUpdate: (index: number, patch: Partial<TBulkItem>) => void;
    onLog?: (message: string, tone: TBulkLogTone) => void;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    clock?: () => number;
    random?: () => number;
    retry_base_ms?: number;
    retry_max_delay_ms?: number;
    retry_jitter_ms?: number;
    request_timeout_ms?: number;
    buy_timeout_ms?: number;
    max_proposal_attempts?: number;
    max_buy_attempts?: number;
    max_fresh_quote_attempts?: number;
    guard?: PurchaseGuard;
};

export type TBulkBatchResult = {
    batch_id: string;
    items: TBulkItem[];
    started_at: number;
    ended_at: number;
    quote_phase_ms: number;
    purchase_phase_ms: number;
    stopped_by_user: boolean;
    confirmation_span_ms: number | null;
};

const DEFAULT_REQUEST_TIMEOUT_MS = 15000;
const DEFAULT_BUY_TIMEOUT_MS = 20000;

/** Reject when a socket request gets no reply in time, so a batch cannot hang. */
const withTimeout = <T>(promise: Promise<T>, ms: number, message: string): Promise<T> => {
    if (!(ms > 0)) return promise;
    return new Promise<T>((resolve, reject) => {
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
};

const default_now = () => Date.now();
const default_clock = () =>
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
const default_sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export const createBatchId = (now: number = Date.now(), random: () => number = Math.random): string => {
    const date = new Date(now);
    const pad = (value: number, length = 2) => String(value).padStart(length, '0');
    const stamp = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(
        date.getUTCHours()
    )}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
    const suffix = Math.floor(random() * 0xffff)
        .toString(16)
        .toUpperCase()
        .padStart(4, '0');
    return `B-${stamp}-${suffix}`;
};

const RETRYABLE_PROPOSAL_CODES = new Set([
    'RateLimit',
    'DisconnectError',
    'InternalError',
    'TimeoutError',
    'WrongResponse',
    'ServerBusy',
]);

// A Deriv error response means no contract was created. A transport error does
// not prove that, so purchases are never retried after a transport failure.
const RETRYABLE_BUY_CODES = new Set(['RateLimit', 'InternalError', 'ServerBusy', 'WrongResponse']);

const EXPIRED_PROPOSAL_CODES = new Set(['PriceMoved', 'InvalidContractProposal']);

export const isRetryableProposalFailure = (failure: Extract<TProposalResult, { ok: false }>): boolean => {
    if (failure.error_source === 'transport') return true;
    return !!failure.error_code && RETRYABLE_PROPOSAL_CODES.has(failure.error_code);
};

export const isRetryableBuyFailure = (failure: Extract<TPurchaseResult, { ok: false }>): boolean => {
    if (failure.error_source !== 'api') return false;
    return !!failure.error_code && RETRYABLE_BUY_CODES.has(failure.error_code);
};

export const isExpiredProposalFailure = (failure: Extract<TPurchaseResult, { ok: false }>): boolean => {
    if (failure.error_source !== 'api') return false;
    const code = failure.error_code ?? '';
    if (EXPIRED_PROPOSAL_CODES.has(code)) return true;
    if (code === 'ContractBuyValidationError') {
        return /expir|moved|no longer|not available|proposal/i.test(failure.error);
    }
    return false;
};

const backoffFor = (
    attempt: number,
    failure: { retry_after_ms?: number },
    deps: Pick<TBulkBatchDeps, 'retry_base_ms' | 'retry_max_delay_ms' | 'retry_jitter_ms' | 'random'>
): number => {
    const max_delay = deps.retry_max_delay_ms ?? 5000;
    if (typeof failure.retry_after_ms === 'number' && Number.isFinite(failure.retry_after_ms) && failure.retry_after_ms > 0) {
        return Math.min(max_delay, failure.retry_after_ms);
    }
    const base = deps.retry_base_ms ?? 250;
    const exponential = Math.min(max_delay, base * 2 ** Math.max(0, attempt - 1));
    const jitter = Math.floor((deps.random ?? Math.random)() * (deps.retry_jitter_ms ?? 120));
    return exponential + jitter;
};

class Semaphore {
    private active = 0;
    private readonly queue: Array<() => void> = [];

    constructor(private readonly limit: number) {}

    acquire(): Promise<() => void> {
        if (this.active < this.limit) {
            this.active += 1;
            return Promise.resolve(() => this.release());
        }
        return new Promise(resolve => {
            this.queue.push(() => {
                this.active += 1;
                resolve(() => this.release());
            });
        });
    }

    private release(): void {
        this.active = Math.max(0, this.active - 1);
        const next = this.queue.shift();
        if (next) next();
    }
}

class BalanceBudget {
    private committed = 0;

    constructor(private readonly limit: number | null) {}

    reserve(amount: number): boolean {
        if (this.limit === null) return true;
        const next = this.committed + Math.max(0, amount);
        if (next > this.limit + 1e-9) return false;
        this.committed = next;
        return true;
    }

    release(amount: number): void {
        if (this.limit === null) return;
        this.committed = Math.max(0, this.committed - Math.max(0, amount));
    }

    commit(reserved: number, actual: number): void {
        if (this.limit === null) return;
        this.committed = Math.max(0, this.committed - Math.max(0, reserved) + Math.max(0, actual));
    }
}

const abortableWait = async (
    ms: number,
    checkStop: () => boolean,
    sleep: (ms: number) => Promise<void>,
    clock: () => number
): Promise<boolean> => {
    const started = clock();
    for (;;) {
        if (checkStop()) return false;
        const remaining = ms - (clock() - started);
        if (remaining <= 0) return !checkStop();
        await sleep(Math.min(25, remaining));
    }
};

/**
 * Submit one Bulk Trader batch.
 *
 * Phase 1 requests all proposals through a shared concurrency limit.
 * Phase 2 sends purchases for every valid proposal without waiting for any
 * contract to settle. Each item has its own contract ID and independent
 * settlement tracking through the contract status hook.
 */
export const runBulkBatch = async (deps: TBulkBatchDeps): Promise<TBulkBatchResult> => {
    const count = Math.max(0, Math.trunc(deps.count));
    const max_concurrent = clampBulkConcurrency(deps.max_concurrent);
    const now = deps.now ?? default_now;
    const clock = deps.clock ?? default_clock;
    const sleep = deps.sleep ?? default_sleep;
    const max_proposal_attempts = Math.max(1, deps.max_proposal_attempts ?? 5);
    const max_buy_attempts = Math.max(1, deps.max_buy_attempts ?? 4);
    const max_fresh_quotes = Math.max(0, deps.max_fresh_quote_attempts ?? 2);
    const guard = deps.guard ?? new PurchaseGuard();
    const pool = new Semaphore(max_concurrent);
    const budget = new BalanceBudget(
        typeof deps.available_balance === 'number' && Number.isFinite(deps.available_balance)
            ? deps.available_balance
            : null
    );

    const started_at = now();
    const started_clock = clock();
    const items: TBulkItem[] = Array.from({ length: count }, (_, index) => ({
        index,
        status: 'pending' as TBulkItemStatus,
        requested_at: started_at,
    }));

    const log = (message: string, tone: TBulkLogTone = 'info') => deps.onLog?.(message, tone);

    const update = (index: number, patch: Partial<TBulkItem>) => {
        items[index] = { ...items[index], ...patch };
        deps.onUpdate(index, patch);
    };

    const cancel = (index: number, message: string) => {
        update(index, { status: 'cancelled', error: message });
    };

    const requestQuoteForItem = async (index: number, extra_attempts: number = max_proposal_attempts): Promise<boolean> => {
        let attempts = items[index].quote_attempts ?? 0;
        const attempt_limit = attempts + Math.max(1, extra_attempts);
        while (attempts < attempt_limit) {
            if (deps.checkStop()) {
                cancel(index, 'Stopped before this trade was sent.');
                return false;
            }
            await deps.waitIfPaused();
            if (deps.checkStop()) {
                cancel(index, 'Stopped before this trade was sent.');
                return false;
            }

            const release = await pool.acquire();
            let quote: TProposalResult;
            let duration = 0;
            let retry_wait_ms: number | null = null;
            try {
                if (deps.checkStop()) {
                    cancel(index, 'Stopped before this trade was sent.');
                    return false;
                }
                await deps.waitIfPaused();
                if (deps.checkStop()) {
                    cancel(index, 'Stopped before this trade was sent.');
                    return false;
                }

                attempts += 1;
                update(index, {
                    status: 'quoting',
                    quote_attempts: attempts,
                    error: undefined,
                    error_code: undefined,
                });
                const quote_started = clock();
                try {
                    quote = await withTimeout(
                        deps.requestProposal(deps.instrument, deps.currency),
                        deps.request_timeout_ms ?? DEFAULT_REQUEST_TIMEOUT_MS,
                        'The quote request did not get a reply in time.'
                    );
                } catch (error) {
                    quote = { ok: false, error: formatApiError(error), error_source: 'transport' };
                }
                duration = Math.max(0, clock() - quote_started);

                if (quote.ok) {
                    if (deps.checkStop()) {
                        update(index, {
                            status: 'cancelled',
                            proposal: quote.proposal,
                            quote_ms: duration,
                            error: 'Stopped before this trade was sent.',
                        });
                        return false;
                    }
                    update(index, {
                        status: 'quoted',
                        proposal: quote.proposal,
                        quote_ms: duration,
                        quoted_at: now(),
                        error: undefined,
                        error_code: undefined,
                    });
                    log(
                        `Trade #${index + 1} quoted in ${Math.round(duration)} ms: ${quote.proposal.ask_price.toFixed(
                            2
                        )} ${deps.currency} → ${quote.proposal.payout.toFixed(2)} ${deps.currency}.`,
                        'info'
                    );
                    return true;
                }

                const retryable = isRetryableProposalFailure(quote) && attempts < attempt_limit;
                if (retryable) {
                    retry_wait_ms = backoffFor(attempts, quote, deps);
                    update(index, {
                        quote_ms: duration,
                        error: quote.error,
                        error_code: quote.error_code,
                    });
                    log(
                        `Trade #${index + 1} quote failed (${quote.error_code ?? 'connection'}); retrying in ${Math.round(
                            retry_wait_ms
                        )} ms.`,
                        'warn'
                    );
                } else {
                    update(index, {
                        status: 'failed',
                        quote_ms: duration,
                        error: quote.error,
                        error_code: quote.error_code,
                    });
                    log(`Trade #${index + 1} quote rejected after ${Math.round(duration)} ms: ${quote.error}`, 'error');
                    return false;
                }
            } finally {
                release();
            }

            if (retry_wait_ms !== null) {
                const proceed = await abortableWait(retry_wait_ms, deps.checkStop, sleep, clock);
                if (!proceed) {
                    cancel(index, 'Stopped before this trade was sent.');
                    return false;
                }
            }
        }
        return false;
    };

    const buyItem = async (index: number): Promise<void> => {
        let proposal = items[index].proposal;
        if (!proposal || items[index].status !== 'quoted') return;
        let fresh_quotes = 0;
        let locked_proposal_id: string | null = null;

        for (;;) {
            if (deps.checkStop()) {
                cancel(index, 'Stopped before this purchase was sent.');
                return;
            }
            await deps.waitIfPaused();
            if (deps.checkStop()) {
                cancel(index, 'Stopped before this purchase was sent.');
                return;
            }

            const release = await pool.acquire();
            let action: { kind: 'bought' } | { kind: 'failed' } | { kind: 'refresh' } | { kind: 'retry'; wait_ms: number };
            try {
                if (deps.checkStop()) {
                    cancel(index, 'Stopped before this purchase was sent.');
                    return;
                }
                await deps.waitIfPaused();
                if (deps.checkStop()) {
                    cancel(index, 'Stopped before this purchase was sent.');
                    return;
                }

                if (locked_proposal_id !== proposal.id) {
                    if (!guard.tryLock(`bulk:${proposal.id}`)) {
                        update(index, {
                            status: 'failed',
                            error: 'This proposal was already submitted once. The duplicate purchase was blocked.',
                        });
                        log(`Trade #${index + 1} was blocked because its proposal was already sent.`, 'warn');
                        return;
                    }
                    locked_proposal_id = proposal.id;
                }

                if (!budget.reserve(proposal.ask_price)) {
                    update(index, {
                        status: 'failed',
                        error: 'The available balance is not enough for this purchase.',
                    });
                    log(`Trade #${index + 1} was not sent because the available balance is not enough.`, 'error');
                    return;
                }

                const buy_attempt = (items[index].buy_attempts ?? 0) + 1;
                update(index, {
                    status: 'submitting',
                    proposal,
                    submitted_at: items[index].submitted_at ?? now(),
                    buy_attempts: buy_attempt,
                    error: undefined,
                    error_code: undefined,
                });
                const buy_started = clock();
                let bought: TPurchaseResult;
                try {
                    bought = await withTimeout(
                        deps.buyProposal({ id: proposal.id, ask_price: proposal.ask_price }, deps.buy_context),
                        deps.buy_timeout_ms ?? DEFAULT_BUY_TIMEOUT_MS,
                        'The purchase request did not get a reply in time. The outcome is unknown.'
                    );
                } catch (error) {
                    bought = { ok: false, error: formatApiError(error), error_source: 'transport' };
                }
                const duration = Math.max(0, clock() - buy_started);

                if (bought.ok) {
                    budget.commit(proposal.ask_price, bought.purchase.buy_price);
                    update(index, {
                        status: 'bought',
                        purchase: bought.purchase,
                        buy_ms: duration,
                        buy_attempts: buy_attempt,
                        confirmed_at: now(),
                        error: undefined,
                        error_code: undefined,
                    });
                    log(
                        `Trade #${index + 1} confirmed: contract ${bought.purchase.contract_id} bought in ${Math.round(
                            duration
                        )} ms for ${bought.purchase.buy_price.toFixed(2)} ${deps.currency}.`,
                        'success'
                    );
                    action = { kind: 'bought' };
                } else {
                    budget.release(proposal.ask_price);
                    if (isExpiredProposalFailure(bought) && fresh_quotes < max_fresh_quotes) {
                        fresh_quotes += 1;
                        log(
                            `Trade #${index + 1} proposal was rejected (${bought.error}). Requesting a fresh quote; the rejected proposal will not be reused.`,
                            'warn'
                        );
                        action = { kind: 'refresh' };
                    } else if (isRetryableBuyFailure(bought) && buy_attempt < max_buy_attempts) {
                        const wait_ms = backoffFor(buy_attempt, bought, deps);
                        update(index, {
                            status: 'submitting',
                            buy_ms: duration,
                            buy_attempts: buy_attempt,
                            error: bought.error,
                            error_code: bought.error_code,
                        });
                        log(
                            `Trade #${index + 1} purchase got ${bought.error_code}; retrying the same proposal once after ${Math.round(
                                wait_ms
                            )} ms. Deriv rejects duplicates, so no second contract can be created.`,
                            'warn'
                        );
                        action = { kind: 'retry', wait_ms };
                    } else {
                        const ambiguous = bought.error_source === 'transport';
                        const message = ambiguous
                            ? 'Purchase outcome unknown because the connection failed. This trade was not retried automatically. Check open contracts before starting another batch.'
                            : bought.error;
                        update(index, {
                            status: 'failed',
                            buy_ms: duration,
                            buy_attempts: buy_attempt,
                            error: message,
                            error_code: bought.error_code,
                        });
                        log(`Trade #${index + 1} purchase rejected after ${Math.round(duration)} ms: ${message}`, 'error');
                        action = { kind: 'failed' };
                    }
                }
            } finally {
                release();
            }

            if (action.kind === 'bought' || action.kind === 'failed') return;
            if (action.kind === 'refresh') {
                if (deps.checkStop()) {
                    cancel(index, 'Stopped before this purchase was sent.');
                    return;
                }
                const refreshed = await requestQuoteForItem(index, max_proposal_attempts);
                if (!refreshed || !items[index].proposal) return;
                proposal = items[index].proposal as TProposal;
                continue;
            }
            const proceed = await abortableWait(action.wait_ms, deps.checkStop, sleep, clock);
            if (!proceed) {
                cancel(index, 'Stopped before this purchase was sent.');
                return;
            }
        }
    };

    log(
        `Batch ${deps.batch_id} prepared: ${count} contracts, up to ${Math.min(
            count,
            max_concurrent
        )} concurrent requests.`,
        'info'
    );

    // Phase 1: every proposal is requested concurrently, up to the request limit.
    await Promise.all(items.map((_, index) => requestQuoteForItem(index)));
    const quote_phase_ms = Math.max(0, clock() - started_clock);

    // Phase 2: every valid proposal is bought concurrently. Settlement is never awaited here.
    if (deps.checkStop()) {
        items.forEach(item => {
            if (item.status === 'pending' || item.status === 'quoting' || item.status === 'quoted') {
                cancel(item.index, 'Stopped before this trade was sent.');
            }
        });
    } else {
        await Promise.all(items.map((_, index) => buyItem(index)));
    }

    const purchase_phase_ms = Math.max(0, clock() - started_clock) - quote_phase_ms;
    const ended_at = now();
    const stopped_by_user = deps.checkStop();
    const confirmation_span_ms = bulkConfirmationSpanMs(items);

    return {
        batch_id: deps.batch_id,
        items: items.map(item => ({ ...item })),
        started_at,
        ended_at,
        quote_phase_ms: Math.max(0, quote_phase_ms),
        purchase_phase_ms: Math.max(0, purchase_phase_ms),
        stopped_by_user,
        confirmation_span_ms,
    };
};
