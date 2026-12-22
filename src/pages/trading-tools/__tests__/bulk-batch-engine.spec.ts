import {
    createBatchId,
    runBulkBatch,
    type TBulkBatchDeps,
    type TBulkItem,
} from '../bulk-trader/bulk-batch-engine';
import {
    bulkConfirmationSpanMs,
    summariseBulkBatch,
    type TBulkContractStatus,
} from '../bulk-trader/bulk-trader-utils';
import type { TProposalResult, TPurchaseResult } from '../trading-api';

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const instrument = {
    symbol: 'R_50',
    contract_type: 'DIGITOVER',
    stake: '1',
    duration: '5',
    duration_unit: 't' as const,
    prediction: '4',
};

type TCounters = {
    proposal_calls: number;
    buy_calls: number;
    proposal_in_flight: number;
    buy_in_flight: number;
    max_proposals: number;
    max_buys: number;
    quotes_done: number;
    buy_started_before_quotes_done: number;
};

const createCounters = (): TCounters => ({
    proposal_calls: 0,
    buy_calls: 0,
    proposal_in_flight: 0,
    buy_in_flight: 0,
    max_proposals: 0,
    max_buys: 0,
    quotes_done: 0,
    buy_started_before_quotes_done: 0,
});

const makeDeps = (
    overrides: Partial<TBulkBatchDeps> = {},
    options: { count?: number; delay_ms?: number; counters?: TCounters; max_concurrent?: number } = {}
) => {
    const count = options.count ?? 5;
    const delay_ms = options.delay_ms ?? 5;
    const counters = options.counters ?? createCounters();
    let proposal_sequence = 0;
    let contract_sequence = 1000;

    const base: TBulkBatchDeps = {
        batch_id: 'B-TEST-0001',
        count,
        instrument,
        currency: 'USD',
        buy_context: {
            account: 'VRTC123',
            currency: 'USD',
            source: 'bulk-trader',
            symbol: 'R_50',
            contract_type: 'DIGITOVER',
        },
        max_concurrent: options.max_concurrent ?? 20,
        available_balance: count,
        retry_base_ms: 1,
        retry_jitter_ms: 0,
        requestProposal: async (): Promise<TProposalResult> => {
            counters.proposal_calls += 1;
            counters.proposal_in_flight += 1;
            counters.max_proposals = Math.max(counters.max_proposals, counters.proposal_in_flight);
            await wait(delay_ms);
            counters.proposal_in_flight -= 1;
            counters.quotes_done += 1;
            proposal_sequence += 1;
            return {
                ok: true,
                proposal: {
                    id: `proposal-${proposal_sequence}`,
                    ask_price: 1,
                    payout: 2,
                    spot: 1000 + proposal_sequence,
                    contract_type: 'DIGITOVER',
                    symbol: 'R_50',
                },
            };
        },
        buyProposal: async (proposal): Promise<TPurchaseResult> => {
            counters.buy_calls += 1;
            if (counters.quotes_done < count) counters.buy_started_before_quotes_done += 1;
            counters.buy_in_flight += 1;
            counters.max_buys = Math.max(counters.max_buys, counters.buy_in_flight);
            await wait(delay_ms);
            counters.buy_in_flight -= 1;
            contract_sequence += 1;
            return {
                ok: true,
                purchase: {
                    contract_id: contract_sequence,
                    transaction_id: contract_sequence + 5000,
                    buy_price: proposal.ask_price,
                    payout: 2,
                },
            };
        },
        checkStop: () => false,
        waitIfPaused: async () => undefined,
        onUpdate: () => undefined,
        ...overrides,
    };
    return { deps: base, counters };
};

const sortedUnique = (values: number[]) => new Set(values).size === values.length;

describe('Bulk Trader concurrent batch engine', () => {
    it.each([1, 3, 5, 7, 12, 20])(
        'starts %i proposals and purchases concurrently without waiting for settlement',
        async count => {
            const counters = createCounters();
            const { deps } = makeDeps({}, { count, counters });
            const result = await runBulkBatch(deps);

            expect(result.items).toHaveLength(count);
            expect(result.items.every(item => item.status === 'bought')).toBe(true);
            expect(counters.proposal_calls).toBe(count);
            expect(counters.buy_calls).toBe(count);
            expect(counters.max_proposals).toBe(count);
            expect(counters.max_buys).toBe(count);
            expect(counters.buy_started_before_quotes_done).toBe(0);
            const contract_ids = result.items.map(item => item.purchase?.contract_id as number);
            expect(sortedUnique(contract_ids)).toBe(true);
            if (count > 1) expect(result.confirmation_span_ms).not.toBeNull();
            else expect(result.confirmation_span_ms).toBeNull();
            expect(result.items.every(item => (item.buy_attempts ?? 0) === 1)).toBe(true);
        }
    );

    it('never exceeds the configured concurrent request limit', async () => {
        const counters = createCounters();
        const { deps } = makeDeps({ max_concurrent: 4 }, { count: 12, delay_ms: 4, counters });
        const result = await runBulkBatch(deps);

        expect(counters.max_proposals).toBeLessThanOrEqual(4);
        expect(counters.max_buys).toBeLessThanOrEqual(4);
        expect(counters.max_proposals).toBe(4);
        expect(counters.max_buys).toBe(4);
        expect(result.items.filter(item => item.status === 'bought')).toHaveLength(12);
    });

    it('keeps independent confirmations and correct totals when part of the batch fails', async () => {
        const counters = createCounters();
        const { deps } = makeDeps(
            {
                requestProposal: async () => {
                    counters.proposal_calls += 1;
                    const call = counters.proposal_calls;
                    await wait(2);
                    if (call === 2) {
                        return {
                            ok: false,
                            error: 'Contract is not offered for this barrier.',
                            error_code: 'ContractBuyValidationError',
                            error_source: 'api',
                        };
                    }
                    return {
                        ok: true,
                        proposal: {
                            id: `proposal-${call}`,
                            ask_price: 1,
                            payout: 2,
                            contract_type: 'DIGITOVER',
                            symbol: 'R_50',
                        },
                    };
                },
                buyProposal: async (proposal, _context) => {
                    counters.buy_calls += 1;
                    const call = counters.buy_calls;
                    await wait(2);
                    if (call === 2) {
                        return {
                            ok: false,
                            error: 'Not enough balance.',
                            error_code: 'InsufficientBalance',
                            error_source: 'api',
                        };
                    }
                    const contract_id = 2000 + call;
                    return {
                        ok: true,
                        purchase: {
                            contract_id,
                            transaction_id: contract_id + 100,
                            buy_price: proposal.ask_price,
                            payout: 2,
                        },
                    };
                },
            },
            { count: 5, counters }
        );
        const result = await runBulkBatch(deps);
        const summary = summariseBulkBatch(result.items);

        expect(summary.requested).toBe(5);
        expect(summary.bought).toBe(3);
        expect(summary.failed).toBe(2);
        expect(summary.pending).toBe(0);
        expect(summary.submitted).toBe(4);
        expect(summary.total_stake).toBe(3);
        expect(counters.proposal_calls).toBe(5);
        expect(counters.buy_calls).toBe(4);
        const ids = result.items
            .map(item => item.purchase?.contract_id)
            .filter((id): id is number => typeof id === 'number');
        expect(sortedUnique(ids)).toBe(true);
        expect(result.items.filter(item => item.status === 'failed').map(item => item.error)).toEqual(
            expect.arrayContaining(['Contract is not offered for this barrier.', 'Not enough balance.'])
        );

        const statuses: Record<number, TBulkContractStatus> = {
            [ids[0]]: { is_sold: true, status: 'won', payout: 2, profit: 1 },
            [ids[1]]: { is_sold: true, status: 'lost', payout: 0, profit: -1 },
        };
        const settled = summariseBulkBatch(result.items, statuses);
        expect(settled.total_stake).toBe(3);
        expect(settled.total_payout).toBe(2);
        expect(settled.total_profit).toBe(0);
        expect(settled.settled).toBe(2);
        expect(settled.open).toBe(1);
        expect(settled.won).toBe(1);
        expect(settled.lost).toBe(1);
    });

    it('retries a rate-limited proposal with backoff without losing the trade', async () => {
        const counters = createCounters();
        const { deps } = makeDeps(
            {
                requestProposal: async () => {
                    counters.proposal_calls += 1;
                    await wait(1);
                    if (counters.proposal_calls < 3) {
                        return {
                            ok: false,
                            error: 'Rate limit exceeded.',
                            error_code: 'RateLimit',
                            error_source: 'api',
                        };
                    }
                    return {
                        ok: true,
                        proposal: {
                            id: 'proposal-after-rate-limit',
                            ask_price: 1,
                            payout: 2,
                            contract_type: 'DIGITOVER',
                            symbol: 'R_50',
                        },
                    };
                },
            },
            { count: 1, counters }
        );
        const result = await runBulkBatch(deps);

        expect(counters.proposal_calls).toBe(3);
        expect(result.items[0].status).toBe('bought');
        expect(result.items[0].quote_attempts).toBe(3);
    });

    it('retries a rate-limited purchase with the same proposal and never buys it twice', async () => {
        const counters = createCounters();
        const bought_proposals: string[] = [];
        const { deps } = makeDeps(
            {
                buyProposal: async proposal => {
                    counters.buy_calls += 1;
                    bought_proposals.push(proposal.id);
                    await wait(1);
                    if (counters.buy_calls === 1) {
                        return {
                            ok: false,
                            error: 'Rate limit exceeded.',
                            error_code: 'RateLimit',
                            error_source: 'api',
                        };
                    }
                    return {
                        ok: true,
                        purchase: {
                            contract_id: 3001,
                            transaction_id: 4001,
                            buy_price: proposal.ask_price,
                            payout: 2,
                        },
                    };
                },
            },
            { count: 1, counters }
        );
        const result = await runBulkBatch(deps);

        expect(counters.proposal_calls).toBe(1);
        expect(counters.buy_calls).toBe(2);
        expect(bought_proposals).toEqual(['proposal-1', 'proposal-1']);
        expect(result.items[0].status).toBe('bought');
        expect(result.items[0].buy_attempts).toBe(2);
    });

    it('requests a fresh proposal when Deriv rejects an expired proposal id', async () => {
        const counters = createCounters();
        const attempted_ids: string[] = [];
        const { deps } = makeDeps(
            {
                buyProposal: async proposal => {
                    counters.buy_calls += 1;
                    attempted_ids.push(proposal.id);
                    await wait(1);
                    if (counters.buy_calls === 1) {
                        return {
                            ok: false,
                            error: 'Contract price moved.',
                            error_code: 'PriceMoved',
                            error_source: 'api',
                        };
                    }
                    return {
                        ok: true,
                        purchase: {
                            contract_id: 3101,
                            transaction_id: 4101,
                            buy_price: proposal.ask_price,
                            payout: 2,
                        },
                    };
                },
            },
            { count: 1, counters }
        );
        const result = await runBulkBatch(deps);

        expect(counters.proposal_calls).toBe(2);
        expect(attempted_ids).toHaveLength(2);
        expect(attempted_ids[0]).not.toBe(attempted_ids[1]);
        expect(result.items[0].status).toBe('bought');
        expect(result.items[0].proposal?.id).toBe(attempted_ids[1]);
    });

    it('does not retry an ambiguous transport failure on a purchase', async () => {
        const counters = createCounters();
        const { deps } = makeDeps(
            {
                buyProposal: async () => {
                    counters.buy_calls += 1;
                    throw new Error('WebSocket closed before the reply arrived.');
                },
            },
            { count: 1, counters }
        );
        const result = await runBulkBatch(deps);

        expect(counters.buy_calls).toBe(1);
        expect(result.items[0].status).toBe('failed');
        expect(result.items[0].error).toContain('Purchase outcome unknown');
    });

    it('fails an unanswered purchase safely instead of hanging the whole batch', async () => {
        const counters = createCounters();
        const { deps } = makeDeps(
            {
                buy_timeout_ms: 30,
                buyProposal: () => {
                    counters.buy_calls += 1;
                    return new Promise<TPurchaseResult>(() => undefined);
                },
            },
            { count: 1, counters }
        );
        const result = await runBulkBatch(deps);

        expect(result.items[0].status).toBe('failed');
        expect(result.items[0].error).toContain('Purchase outcome unknown');
        expect(counters.buy_calls).toBe(1);
    });

    it('blocks two items that point at the same proposal id', async () => {
        const counters = createCounters();
        let proposal_sequence = 0;
        const { deps } = makeDeps(
            {
                requestProposal: async () => {
                    counters.proposal_calls += 1;
                    proposal_sequence += 1;
                    return {
                        ok: true,
                        proposal: {
                            id: 'same-proposal-id',
                            ask_price: 1,
                            payout: 2,
                            contract_type: 'DIGITOVER',
                            symbol: 'R_50',
                        },
                    };
                },
            },
            { count: 2, counters }
        );
        const result = await runBulkBatch(deps);
        const summary = summariseBulkBatch(result.items);

        expect(proposal_sequence).toBe(2);
        expect(counters.buy_calls).toBe(1);
        expect(summary.bought).toBe(1);
        expect(summary.failed).toBe(1);
        expect(result.items.find(item => item.status === 'failed')?.error).toContain('duplicate');
    });

    it('stops before any purchase when Stop is pressed during proposal collection', async () => {
        const counters = createCounters();
        let stopped = false;
        const { deps } = makeDeps(
            {
                checkStop: () => stopped,
                requestProposal: async () => {
                    counters.proposal_calls += 1;
                    const call = counters.proposal_calls;
                    await wait(4);
                    if (call === 2) stopped = true;
                    return {
                        ok: true,
                        proposal: {
                            id: `proposal-${call}`,
                            ask_price: 1,
                            payout: 2,
                            contract_type: 'DIGITOVER',
                            symbol: 'R_50',
                        },
                    };
                },
            },
            { count: 3, max_concurrent: 1, counters }
        );
        const result = await runBulkBatch(deps);
        const summary = summariseBulkBatch(result.items);

        expect(result.stopped_by_user).toBe(true);
        expect(counters.buy_calls).toBe(0);
        expect(summary.bought).toBe(0);
        expect(summary.cancelled).toBe(3);
    });

    it('stops new purchases while keeping an already submitted purchase', async () => {
        const counters = createCounters();
        let stopped = false;
        const { deps } = makeDeps(
            {
                checkStop: () => stopped,
                buyProposal: async proposal => {
                    counters.buy_calls += 1;
                    stopped = true;
                    await wait(2);
                    return {
                        ok: true,
                        purchase: {
                            contract_id: 5001,
                            transaction_id: 6001,
                            buy_price: proposal.ask_price,
                            payout: 2,
                        },
                    };
                },
            },
            { count: 5, max_concurrent: 1, counters }
        );
        const result = await runBulkBatch(deps);
        const summary = summariseBulkBatch(result.items);

        expect(counters.proposal_calls).toBe(5);
        expect(counters.buy_calls).toBe(1);
        expect(summary.bought).toBe(1);
        expect(summary.cancelled).toBe(4);
        expect(summary.failed).toBe(0);
    });

    it('respects the available balance snapshot before sending purchases', async () => {
        const counters = createCounters();
        const { deps } = makeDeps(
            {
                available_balance: 2,
                buyProposal: async proposal => {
                    counters.buy_calls += 1;
                    await wait(4);
                    return {
                        ok: true,
                        purchase: {
                            contract_id: 7000 + counters.buy_calls,
                            transaction_id: 8000 + counters.buy_calls,
                            buy_price: proposal.ask_price,
                            payout: 2,
                        },
                    };
                },
            },
            { count: 3, delay_ms: 2, counters }
        );
        const result = await runBulkBatch(deps);
        const summary = summariseBulkBatch(result.items);

        expect(counters.buy_calls).toBe(2);
        expect(summary.bought).toBe(2);
        expect(summary.failed).toBe(1);
        expect(result.items.find(item => item.status === 'failed')?.error).toContain('available balance');
    });

    it('creates unique batch ids', () => {
        const first = createBatchId(1797784800000, () => 0.25);
        const second = createBatchId(1797784800000, () => 0.75);
        expect(first).toMatch(/^B-\d{8}-\d{6}-[0-9A-F]{4}$/);
        expect(first).not.toBe(second);
    });

    it('computes the first-to-last confirmation span', () => {
        const items: TBulkItem[] = [
            { index: 0, status: 'bought', confirmed_at: 1000 },
            { index: 1, status: 'bought', confirmed_at: 1240 },
            { index: 2, status: 'bought', confirmed_at: 1120 },
        ];
        expect(bulkConfirmationSpanMs(items)).toBe(240);
        expect(bulkConfirmationSpanMs([{ confirmed_at: 1000 }])).toBeNull();
    });
});
