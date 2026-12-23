/**
 * Controllable fake Deriv WebSocket server used by the execution-engine tests.
 * It speaks the same request/response shapes as the real WebSocket API and
 * lets a test set quote and buy latency, inject rejections, push ticks and
 * settle contracts at an exact moment.
 */

type TListener = (message: unknown) => void;

export type TFakeServerOptions = {
    symbol?: string;
    proposal_latency_ms?: number;
    stream_proposal_latency_ms?: number;
    buy_latency_ms?: number;
    balance?: number;
    auto_settle_ms?: number | null;
};

export type TFakeContract = {
    contract_id: number;
    stake: number;
    status: 'open' | 'won' | 'lost';
    settled: boolean;
    profit: number | null;
    payout: number;
    proposal_id: string;
    symbol: string;
    contract_type: string;
    purchase_time: number;
};

/** Simulates an interrupted buy: the reply is lost, with or without the contract being created. */
export type TFakeBuyFailure = 'lost_after_create' | 'lost_before_create';

const wait = (ms: number) => (ms > 0 ? new Promise<void>(resolve => setTimeout(resolve, ms)) : Promise.resolve());

let fake_server_seq = 0;

export class FakeDerivServer {
    private readonly instance_id: number;
    readonly symbol: string;
    readonly options: Required<Omit<TFakeServerOptions, 'auto_settle_ms'>> & { auto_settle_ms: number | null };
    readonly listeners = new Set<TListener>();
    readonly connection_listeners: Record<string, Set<() => void>> = { open: new Set(), close: new Set() };
    readonly requests: Array<Record<string, unknown>> = [];
    readonly contracts = new Map<number, TFakeContract>();
    readonly buy_error_codes: string[] = [];
    readonly buy_failures: TFakeBuyFailure[] = [];
    readonly sent_buy_ids: string[] = [];
    readonly sent_proposal_ids: string[] = [];
    /** Extra contracts to include in the portfolio reply (for reconciliation tests). */
    portfolio_extra: Array<Record<string, unknown>> = [];
    /** If set, the portfolio reply never resolves (timeout test). */
    portfolio_hangs = false;
    /** Use the new Options API field name underlying_symbol in portfolio entries. */
    portfolio_use_underlying_symbol = false;
    /** Number of portfolio replies that hide newly created contracts (delayed appearance). */
    portfolio_hidden_polls = 0;
    portfolio_requests = 0;
    portfolio_error: string | null = null;
    proposal_requests = 0;
    stream_requests = 0;
    buy_requests = 0;
    stream_proposals_emitted = 0;
    private readonly proposal_meta = new Map<string, { symbol: string; contract_type: string }>();
    private proposal_seq = 0;
    private contract_seq = 0;
    private stream_request: Record<string, unknown> | null = null;
    private stream_passthrough: Record<string, unknown> | null = null;
    private stream_subscription_closed = false;
    private auto_outcomes: Array<'won' | 'lost'> = ['won', 'lost'];

    readonly api: {
        send: (request: Record<string, unknown>) => Promise<unknown>;
        forget: (id: string) => Promise<unknown>;
        onMessage: () => { subscribe: (callback: TListener) => { unsubscribe: () => void } };
        connection: {
            readyState: number;
            addEventListener: (event: string, callback: () => void) => void;
            removeEventListener: (event: string, callback: () => void) => void;
        };
    };

    constructor(options: TFakeServerOptions = {}) {
        fake_server_seq += 1;
        this.instance_id = fake_server_seq;
        this.symbol = options.symbol ?? 'R_100';
        this.options = {
            symbol: this.symbol,
            proposal_latency_ms: options.proposal_latency_ms ?? 20,
            stream_proposal_latency_ms: options.stream_proposal_latency_ms ?? 5,
            buy_latency_ms: options.buy_latency_ms ?? 20,
            balance: options.balance ?? 1000,
            auto_settle_ms: options.auto_settle_ms ?? null,
        };
        this.api = {
            send: request => this.handleSend(request),
            forget: () => Promise.resolve({ forget: 1 }),
            onMessage: () => ({
                subscribe: callback => {
                    this.listeners.add(callback);
                    return { unsubscribe: () => this.listeners.delete(callback) };
                },
            }),
            connection: {
                readyState: 1,
                addEventListener: (event, callback) => {
                    (this.connection_listeners[event] ??= new Set()).add(callback);
                },
                removeEventListener: (event, callback) => {
                    this.connection_listeners[event]?.delete(callback);
                },
            },
        };
    }

    emitMessage(data: Record<string, unknown>) {
        this.listeners.forEach(listener => listener({ data }));
    }

    emitTick(epoch: number, quote = 100 + (epoch % 50) / 100) {
        this.emitMessage({
            msg_type: 'tick',
            // The real Deriv API sets tick.id to the subscription id. It is the
            // same value for every tick in one stream, exactly like this.
            tick: { symbol: this.symbol, quote, epoch, id: `tick-${this.symbol}-subscription` },
        });
    }

    private nextProposal(request: Record<string, unknown>, prefix: string) {
        this.proposal_seq += 1;
        const id = `s${this.instance_id}-${prefix}-${this.proposal_seq}`;
        const meta = {
            symbol: String(request.symbol ?? this.symbol),
            contract_type: String(request.contract_type ?? 'DIGITOVER'),
        };
        this.proposal_meta.set(id, meta);
        return {
            id,
            ask_price: Number(request.amount ?? 1),
            payout: Number(request.amount ?? 1) * 1.95,
            contract_type: meta.contract_type,
            symbol: meta.symbol,
            barrier: request.barrier,
            date_expiry: Math.floor(Date.now() / 1000) + 30,
        };
    }

    private emitStreamProposal() {
        if (!this.stream_request || !this.stream_passthrough || this.stream_subscription_closed) return;
        const proposal = this.nextProposal(this.stream_request, 'stream');
        this.stream_proposals_emitted += 1;
        this.emitMessage({
            msg_type: 'proposal',
            proposal,
            passthrough: this.stream_passthrough,
            echo_req: { ...this.stream_request },
        });
    }

    private async handleSend(request: Record<string, unknown>): Promise<unknown> {
        this.requests.push({ ...request, _at: Date.now() });
        if (typeof request.ticks === 'string' && request.subscribe === 1) {
            await wait(1);
            return {
                msg_type: 'tick',
                subscription: { id: `ticks-${request.ticks}` },
                tick: { symbol: request.ticks, quote: 100, epoch: Math.floor(Date.now() / 1000), id: 'initial' },
            };
        }
        if (request.balance === 1) {
            await wait(2);
            return { balance: { balance: this.options.balance, currency: 'USD' } };
        }
        if (request.proposal === 1) {
            if (request.subscribe === 1) {
                this.stream_requests += 1;
                this.stream_request = { ...request };
                this.stream_passthrough = (request.passthrough as Record<string, unknown>) ?? null;
                this.stream_subscription_closed = false;
                await wait(this.options.stream_proposal_latency_ms);
                const proposal = this.nextProposal(request, 'stream');
                this.stream_proposals_emitted += 1;
                return { msg_type: 'proposal', proposal, subscription: { id: 'proposal-stream' } };
            }
            this.proposal_requests += 1;
            await wait(this.options.proposal_latency_ms);
            const proposal = this.nextProposal(request, 'quote');
            this.sent_proposal_ids.push(proposal.id);
            return { msg_type: 'proposal', proposal };
        }
        if (request.portfolio === 1) {
            this.portfolio_requests += 1;
            await wait(2);
            if (this.portfolio_hangs) return new Promise(() => undefined);
            if (this.portfolio_error) {
                return { msg_type: 'portfolio', error: { code: this.portfolio_error, message: this.portfolio_error } };
            }
            if (this.portfolio_hidden_polls > 0) {
                this.portfolio_hidden_polls -= 1;
                return { msg_type: 'portfolio', portfolio: { contracts: [...this.portfolio_extra] } };
            }
            const open = Array.from(this.contracts.values())
                .filter(item => !item.settled)
                .map(item => ({
                    contract_id: item.contract_id,
                    ...(this.portfolio_use_underlying_symbol ? {} : { symbol: item.symbol }),
                    ...(this.portfolio_use_underlying_symbol ? { underlying_symbol: item.symbol } : {}),
                    contract_type: item.contract_type,
                    buy_price: item.stake,
                    payout: item.payout || item.stake * 1.95,
                    purchase_time: item.purchase_time,
                    status: 'open',
                }));
            return { msg_type: 'portfolio', portfolio: { contracts: [...open, ...this.portfolio_extra] } };
        }
        if (typeof request.buy === 'string') {
            this.buy_requests += 1;
            this.sent_buy_ids.push(request.buy);
            await wait(this.options.buy_latency_ms);
            const error_code = this.buy_error_codes.shift();
            if (error_code) {
                return { msg_type: 'buy', error: { code: error_code, message: error_code } };
            }
            const meta = this.proposal_meta.get(String(request.buy)) ?? { symbol: this.symbol, contract_type: 'DIGITOVER' };
            const failure = this.buy_failures.shift();
            if (failure === 'lost_before_create') {
                throw new Error('The connection closed before the buy request reached Deriv.');
            }
            this.contract_seq += 1;
            const contract_id = 5000 + this.contract_seq;
            const stake = Number(request.price ?? 1);
            this.contracts.set(contract_id, {
                contract_id,
                stake,
                status: 'open',
                settled: false,
                profit: null,
                payout: stake * 1.95,
                proposal_id: String(request.buy),
                symbol: meta.symbol,
                contract_type: meta.contract_type,
                purchase_time: Math.floor(Date.now() / 1000),
            });
            if (failure === 'lost_after_create') {
                // Deriv accepted the purchase, but the reply never reached the client.
                setTimeout(() => this.emitStreamProposal(), 0);
                throw new Error('The connection closed before the buy reply arrived.');
            }
            // Deriv refreshes a streaming proposal after a purchase.
            setTimeout(() => this.emitStreamProposal(), 0);
            const auto_settle_ms = this.options.auto_settle_ms;
            if (auto_settle_ms !== null) {
                const outcome = this.auto_outcomes.shift() ?? 'won';
                this.auto_outcomes.push(outcome);
                setTimeout(() => this.settle(contract_id, outcome), auto_settle_ms);
            }
            return {
                msg_type: 'buy',
                buy: {
                    contract_id,
                    transaction_id: 9000 + contract_id,
                    buy_price: stake,
                    payout: stake * 1.95,
                    longcode: 'test contract',
                },
            };
        }
        if (request.proposal_open_contract === 1 && request.contract_id !== undefined) {
            const contract_id = Number(request.contract_id);
            const contract = this.contracts.get(contract_id);
            await wait(1);
            if (!contract) return { error: { code: 'ContractNotFound', message: 'Contract not found' } };
            return {
                msg_type: 'proposal_open_contract',
                subscription: { id: `poc-${contract_id}` },
                proposal_open_contract: this.contractPayload(contract),
            };
        }
        if (request.forget !== undefined || request.forget_all !== undefined) {
            return { forget: 1 };
        }
        return {};
    }

    private contractPayload(contract: TFakeContract) {
        const profit = contract.profit ?? 0;
        return {
            contract_id: contract.contract_id,
            buy_price: contract.stake,
            payout: contract.status === 'won' ? contract.stake + profit : 0,
            profit: contract.settled ? profit : 0,
            symbol: contract.symbol,
            contract_type: contract.contract_type,
            purchase_time: contract.purchase_time,
            status: contract.status === 'open' ? 'open' : contract.status,
            is_sold: contract.settled ? 1 : 0,
            is_expired: contract.settled ? 1 : 0,
            entry_tick: 100.1,
            exit_tick: contract.settled ? 100.2 : undefined,
            transaction_ids: { buy: 9000 + contract.contract_id, sell: contract.settled ? 7000 + contract.contract_id : undefined },
            currency: 'USD',
        };
    }

    settle(contract_id: number, outcome: 'won' | 'lost' = 'won') {
        const contract = this.contracts.get(contract_id);
        if (!contract || contract.settled) return false;
        contract.settled = true;
        contract.status = outcome;
        contract.profit = outcome === 'won' ? Math.round(contract.stake * 0.95 * 100) / 100 : -contract.stake;
        contract.payout = outcome === 'won' ? contract.stake + contract.profit : 0;
        this.emitMessage({
            msg_type: 'proposal_open_contract',
            subscription: { id: `poc-${contract_id}` },
            proposal_open_contract: this.contractPayload(contract),
        });
        return true;
    }

    settleAll(outcome: 'won' | 'lost' = 'won') {
        const ids = Array.from(this.contracts.values())
            .filter(item => !item.settled)
            .map(item => item.contract_id);
        ids.forEach(id => this.settle(id, outcome));
        return ids;
    }

    openContractIds(): number[] {
        return Array.from(this.contracts.values())
            .filter(item => !item.settled)
            .map(item => item.contract_id);
    }
}

export const waitFor = async (predicate: () => boolean, timeout_ms = 2000, label = 'condition'): Promise<void> => {
    const started = Date.now();
    while (Date.now() - started < timeout_ms) {
        if (predicate()) return;
        await new Promise<void>(resolve => setTimeout(resolve, 5));
    }
    throw new Error(`Timed out after ${timeout_ms} ms waiting for ${label}.`);
};

export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
