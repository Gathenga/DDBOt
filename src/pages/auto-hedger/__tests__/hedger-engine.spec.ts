const mock_send = jest.fn();
const mock_tick_handlers: { current: null | { onTick: (tick: Record<string, unknown>) => void } } = { current: null };

jest.mock('@/external/bot-skeleton', () => ({
    api_base: {
        api: {
            send: (...args: unknown[]) => mock_send(...args),
            connection: { readyState: 1 },
        },
        account_info: { balance: 1000 },
    },
}));

jest.mock('@/utils/live-ticks', () => ({
    subscribeToLiveTicks: jest.fn((symbols: string[], handlers: Record<string, unknown>) => {
        mock_tick_handlers.current = handlers as { onTick: (tick: Record<string, unknown>) => void };
        return jest.fn();
    }),
}));

jest.mock('@/pages/analysis-centre/contract-monitor', () => ({
    waitForContractUpdate: jest.fn((contract_id: number) =>
        Promise.resolve({
            ok: true,
            settled: {
                contract_id,
                is_sold: true,
                status: contract_id === 111 ? 'won' : 'lost',
                profit: contract_id === 111 ? 0.9 : -1,
                payout: contract_id === 111 ? 1.9 : 0,
                buy_price: 1,
                entry_tick: 100.1,
                exit_tick: 100.2,
                raw: {},
            },
        })
    ),
    normaliseContractUpdate: jest.fn(),
}));

jest.mock('@/pages/trading-tools/trading-api', () => ({
    nextRequestId: jest.fn(() => Math.floor(Math.random() * 100000)),
}));

import { HedgerEngine, THedgerSnapshot } from '../hedger-engine';
import { DEFAULT_SETTINGS } from '../hedger-model';

const flush = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const make_settings = {
    ...DEFAULT_SETTINGS,
    symbol: 'R_100',
    pair_id: 'rise_fall' as const,
    stake_a: '1',
    stake_b: '1',
    equal_stake: true,
    duration: '5',
    duration_unit: 't' as const,
    cycles: '1',
    take_profit: '5',
    stop_loss: '5',
    max_exposure: '10',
    max_daily_loss: '10',
    recovery_mode: 'fixed' as const,
};

describe('Auto Hedger engine tick flow and paired purchase', () => {
    beforeEach(() => {
        mock_send.mockReset();
        mock_tick_handlers.current = null;
        window.localStorage.clear();
        mock_send.mockImplementation(async (request: Record<string, unknown>) => {
            if (request.proposal) {
                return {
                    proposal: {
                        id: request.contract_type === 'CALL' ? 'p-call' : 'p-put',
                        ask_price: 1,
                        payout: request.contract_type === 'CALL' ? 1.9 : 1.9,
                        spot: 100,
                        contract_type: request.contract_type,
                    },
                };
            }
            if (request.buy) {
                return { buy: { contract_id: request.buy === 'p-call' ? 111 : 222, buy_price: 1, payout: 1.9 } };
            }
            return {};
        });
    });

    it('skips the first reference tick, then buys both contracts on the next tick and settles the pair', async () => {
        const snapshots: THedgerSnapshot[] = [];
        const engine = new HedgerEngine(make_settings, { loginid: 'VRTC1', currency: 'USD', is_virtual: true, getBalance: () => 1000 }, { onUpdate: s => snapshots.push(s) });

        await engine.start();
        expect(mock_tick_handlers.current).not.toBeNull();
        const on_tick = mock_tick_handlers.current!.onTick;

        // First tick: reference only. No quote, no purchase.
        on_tick({ symbol: 'R_100', price: 100, epoch: 1000, time: 1000, received_at: Date.now(), received_perf: performance.now() });
        await flush();
        expect(mock_send).not.toHaveBeenCalled();
        expect(engine.isRunning()).toBe(true);

        // Second tick: both quotes, then both purchases in the same tick turn.
        on_tick({ symbol: 'R_100', price: 100.1, epoch: 1001, time: 1001, received_at: Date.now(), received_perf: performance.now() });
        await flush(20);

        const requests = mock_send.mock.calls.map(call => call[0] as Record<string, unknown>);
        const kinds = requests.map(request => (request.proposal ? 'proposal' : request.buy ? 'buy' : 'other'));
        expect(kinds).toEqual(['proposal', 'proposal', 'buy', 'buy']);
        expect(kinds.indexOf('buy')).toBeGreaterThan(-1);
        const buy_requests = requests.filter(request => request.buy);
        expect(buy_requests.map(request => request.buy).sort()).toEqual(['p-call', 'p-put']);

        const last = snapshots[snapshots.length - 1];
        expect(last.stats.paired_trades).toBe(1);
        expect(last.stats.winning_pairs).toBe(0);
        expect(last.stats.losing_pairs).toBe(1);
        expect(last.stats.winning_contracts).toBe(1);
        expect(last.stats.losing_contracts).toBe(1);
        expect(last.stats.session_pnl).toBe(-0.1);
        expect(last.history[0].pnl).toBe(-0.1);
        expect(last.cards.a.profit).toBe(0.9);
        expect(last.cards.b.profit).toBe(-1);
        expect(last.phase).toBe('stopped');
        expect(last.reason).toMatch(/All 1 cycles/);
    });

    it('never buys twice when the same tick epoch is repeated', async () => {
        const engine = new HedgerEngine(make_settings, { loginid: 'VRTC1', currency: 'USD', is_virtual: true, getBalance: () => 1000 }, { onUpdate: () => undefined });
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick({ symbol: 'R_100', price: 100, epoch: 2000, time: 2000, received_at: Date.now(), received_perf: performance.now() });
        on_tick({ symbol: 'R_100', price: 100, epoch: 2000, time: 2000, received_at: Date.now(), received_perf: performance.now() });
        await flush();
        expect(mock_send).not.toHaveBeenCalled();
        on_tick({ symbol: 'R_100', price: 100.2, epoch: 2001, time: 2001, received_at: Date.now(), received_perf: performance.now() });
        on_tick({ symbol: 'R_100', price: 100.2, epoch: 2001, time: 2001, received_at: Date.now(), received_perf: performance.now() });
        await flush(20);
        const buys = mock_send.mock.calls.filter(call => (call[0] as Record<string, unknown>).buy);
        expect(buys).toHaveLength(2);
    });
});
