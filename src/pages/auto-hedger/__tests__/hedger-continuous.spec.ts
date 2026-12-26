const mock_send = jest.fn();
const mock_tick_handlers: { current: null | { onTick: (tick: Record<string, unknown>) => void } } = { current: null };
const mock_outcome: Record<number, 'won' | 'lost'> = { 111: 'lost', 222: 'lost' };
const mock_settlers = new Map<number, (result: unknown) => void>();
const mock_results = new Map<number, unknown>();
let mock_proposal_seq = 0;
let mock_immediate = true;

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
    subscribeToLiveTicks: jest.fn((_symbols: string[], handlers: Record<string, unknown>) => {
        mock_tick_handlers.current = handlers as { onTick: (tick: Record<string, unknown>) => void };
        return jest.fn();
    }),
}));

jest.mock('@/pages/analysis-centre/contract-monitor', () => ({
    waitForContractUpdate: jest.fn(
        (contract_id: number) =>
            new Promise(resolve => {
                const ready = mock_results.get(contract_id);
                if (ready) {
                    mock_results.delete(contract_id);
                    resolve(ready);
                    return;
                }
                mock_settlers.set(contract_id, resolve);
            })
    ),
    normaliseContractUpdate: jest.fn(),
}));

jest.mock('@/pages/trading-tools/trading-api', () => ({
    nextRequestId: jest.fn(() => Math.floor(Math.random() * 100000)),
}));

import { HedgerEngine, THedgerSnapshot } from '../hedger-engine';
import { DEFAULT_SETTINGS, TSettings } from '../hedger-model';

const flush = async (rounds = 12) => {
    for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const make_settings = (overrides: Partial<TSettings> = {}): TSettings => ({
    ...DEFAULT_SETTINGS,
    symbol: 'R_100',
    contract_a: 'CALL',
    contract_b: 'PUT',
    stake_a: '1',
    stake_b: '1',
    equal_stake: true,
    duration: '5',
    duration_unit: 't',
    execution_mode: 'continuous',
    cycles: '10',
    take_profit: '0',
    stop_loss: '100',
    max_exposure: '20',
    max_daily_loss: '100',
    max_consecutive_losses: '0',
    recovery_mode: 'fixed',
    ...overrides,
});

const account = { loginid: 'VRTC1', currency: 'USD', is_virtual: true, getBalance: () => 1000 };

const tick = (epoch: number, price = 100) => ({
    symbol: 'R_100',
    price,
    epoch,
    time: epoch,
    received_at: Date.now(),
    received_perf: performance.now(),
});

const requests = () => mock_send.mock.calls.map(call => call[0] as Record<string, unknown>);
const proposals = () => requests().filter(request => request.proposal);
const buys = () => requests().filter(request => request.buy);
const type_from_proposal_id = (proposal_id: string): string => proposal_id.replace(/^p-/, '').replace(/-\d+$/, '');
const contract_id_for = (proposal_id: string): number => (type_from_proposal_id(proposal_id) === 'CALL' ? 111 : 222);

const settle = async (contract_id: number, won: boolean) => {
    const result = {
        ok: true,
        settled: {
            contract_id,
            is_sold: true,
            status: won ? 'won' : 'lost',
            profit: won ? 0.9 : -1,
            payout: won ? 1.9 : 0,
            buy_price: 1,
            entry_tick: 100.1,
            exit_tick: 100.2,
            raw: { sell_time: 1_700_000_000 },
        },
    };
    const settler = mock_settlers.get(contract_id);
    if (settler) {
        mock_settlers.delete(contract_id);
        settler(result);
    } else {
        mock_results.set(contract_id, result);
    }
    await flush(20);
};

describe('Auto Hedger continuous loop, pause and history fixes', () => {
    beforeEach(() => {
        mock_send.mockReset();
        mock_tick_handlers.current = null;
        mock_settlers.clear();
        mock_results.clear();
        mock_proposal_seq = 0;
        mock_immediate = true;
        mock_outcome[111] = 'lost';
        mock_outcome[222] = 'lost';
        window.localStorage.clear();
        mock_send.mockImplementation(async (request: Record<string, unknown>) => {
            if (request.proposal) {
                const type = String(request.contract_type);
                return {
                    proposal: {
                        id: `p-${type}-${++mock_proposal_seq}`,
                        ask_price: Number(request.amount),
                        payout: Number(request.amount) * 1.9,
                        spot: 100,
                        contract_type: type,
                    },
                };
            }
            if (request.buy) {
                const contract_id = contract_id_for(String(request.buy));
                if (mock_immediate) {
                    mock_results.set(contract_id, {
                        ok: true,
                        settled: {
                            contract_id,
                            is_sold: true,
                            status: mock_outcome[contract_id],
                            profit: mock_outcome[contract_id] === 'won' ? 0.9 : -1,
                            payout: mock_outcome[contract_id] === 'won' ? 1.9 : 0,
                            buy_price: 1,
                            entry_tick: 100.1,
                            exit_tick: 100.2,
                            raw: { sell_time: 1_700_000_000 },
                        },
                    });
                }
                return { buy: { contract_id, buy_price: 1, payout: 1.9 } };
            }
            return {};
        });
    });

    it('keeps running in continuous mode past three losing cycles and past the old default limit', async () => {
        // DEFAULT_SETTINGS must not cap continuous mode at three losing pairs.
        expect(DEFAULT_SETTINGS.max_consecutive_losses).toBe('0');
        const snapshots: THedgerSnapshot[] = [];
        const engine = new HedgerEngine(make_settings(), account, { onUpdate: s => snapshots.push(s) });
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(1000));
        await flush();

        for (let cycle = 0; cycle < 6; cycle += 1) {
            on_tick(tick(1001 + cycle));
            await flush(20);
            const last = snapshots[snapshots.length - 1];
            expect(last.stats.cycles_completed).toBe(cycle + 1);
            expect(last.phase).toBe('running');
            expect(engine.isRunning()).toBe(true);
        }
        expect(buys()).toHaveLength(12);
        const last = snapshots[snapshots.length - 1];
        expect(last.stats.losing_pairs).toBe(6);
        expect(last.stats.consecutive_losses).toBe(6);
        expect(last.stats.session_pnl).toBe(-12);
        expect(last.history).toHaveLength(6);
    });

    it('stops continuous mode only when a configured consecutive-loss limit is set and reached', async () => {
        const snapshots: THedgerSnapshot[] = [];
        const engine = new HedgerEngine(make_settings({ max_consecutive_losses: '2' }), account, {
            onUpdate: s => snapshots.push(s),
        });
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(2000));
        await flush();
        on_tick(tick(2001));
        await flush(20);
        expect(snapshots[snapshots.length - 1].phase).toBe('running');
        on_tick(tick(2002));
        await flush(20);
        const last = snapshots[snapshots.length - 1];
        expect(last.phase).toBe('stopped');
        expect(last.reason).toMatch(/consecutive losing cycles/);
        expect(buys()).toHaveLength(4);
    });

    it('pause during an open cycle keeps the paused phase, and resume opens the next cycle on a fresh tick', async () => {
        mock_immediate = false;
        mock_outcome[111] = 'won';
        mock_outcome[222] = 'lost';
        const snapshots: THedgerSnapshot[] = [];
        const engine = new HedgerEngine(make_settings({ execution_mode: 'continuous' }), account, {
            onUpdate: s => snapshots.push(s),
        });
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(3000));
        await flush();
        on_tick(tick(3001));
        await flush(20);
        expect(buys()).toHaveLength(2);
        expect(mock_settlers.size).toBe(2);

        engine.pause();
        expect(snapshots[snapshots.length - 1].phase).toBe('paused');
        // A tick while paused must not start another cycle.
        on_tick(tick(3002));
        await flush(10);
        expect(buys()).toHaveLength(2);

        await settle(111, true);
        await settle(222, false);
        expect(snapshots[snapshots.length - 1].phase).toBe('paused');
        expect(snapshots[snapshots.length - 1].stats.cycles_completed).toBe(1);

        engine.resume();
        expect(snapshots[snapshots.length - 1].phase).toBe('running');
        on_tick(tick(3003));
        await flush(20);
        expect(buys()).toHaveLength(4);
        expect(engine.isRunning()).toBe(true);
    });

    it('pause during the purchase stage keeps the paused phase so resume works', async () => {
        mock_immediate = false;
        mock_outcome[111] = 'won';
        mock_outcome[222] = 'lost';
        const snapshots: THedgerSnapshot[] = [];
        const engine = new HedgerEngine(make_settings(), account, { onUpdate: s => snapshots.push(s) });
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(3500));
        await flush();
        on_tick(tick(3501));
        // Pause immediately, while the cycle is still in its quote and purchase steps.
        engine.pause();
        await flush(20);
        expect(snapshots[snapshots.length - 1].phase).toBe('paused');
        await settle(111, true);
        await settle(222, false);
        expect(snapshots[snapshots.length - 1].phase).toBe('paused');
        engine.resume();
        expect(snapshots[snapshots.length - 1].phase).toBe('running');
        on_tick(tick(3502));
        await flush(20);
        expect(buys()).toHaveLength(4);
    });

    it('clear history resets displayed stats and history but keeps open contracts monitored and configuration intact', async () => {
        mock_immediate = false;
        mock_outcome[111] = 'won';
        mock_outcome[222] = 'lost';
        window.localStorage.setItem('davies-auto-hedger-daily-v1', JSON.stringify({ date: 'x', account: 'VRTC1', realized_pnl: 5, paired_trades: 2 }));
        const snapshots: THedgerSnapshot[] = [];
        const settings = make_settings({ execution_mode: 'limited', cycles: '2' });
        const engine = new HedgerEngine(settings, account, { onUpdate: s => snapshots.push(s) });
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(4000));
        await flush();
        on_tick(tick(4001));
        await flush(20);
        expect(buys()).toHaveLength(2);
        expect(mock_settlers.size).toBe(2);

        engine.clearHistory('session');
        let last = snapshots[snapshots.length - 1];
        expect(last.history).toEqual([]);
        expect(last.stats.paired_trades).toBe(0);
        expect(last.stats.session_pnl).toBe(0);
        expect(last.active_contracts).toBe(2);
        expect(last.cards.a.status).toBe('open');
        expect(last.cards.b.status).toBe('open');
        expect(last.cards.a.contract_id).toBe(111);
        expect(last.cards.b.contract_id).toBe(222);
        expect(last.phase).toBe('running');

        // The open contracts still settle and the second limited cycle still runs.
        await settle(111, true);
        await settle(222, false);
        last = snapshots[snapshots.length - 1];
        expect(last.cards.a.status).toBe('won');
        expect(last.cards.b.status).toBe('lost');
        expect(last.history).toHaveLength(1);
        expect(last.stats.paired_trades).toBe(1);
        expect(last.stats.cycles_completed).toBe(1);
        on_tick(tick(4002));
        await flush(20);
        expect(buys()).toHaveLength(4);

        await settle(111, true);
        await settle(222, false);
        last = snapshots[snapshots.length - 1];
        expect(last.phase).toBe('stopped');
        expect(last.reason).toMatch(/All 2 cycles are complete/);

        engine.clearHistory('all');
        last = snapshots[snapshots.length - 1];
        expect(last.history).toEqual([]);
        expect(last.stats.paired_trades).toBe(0);
        expect(last.stats.session_pnl).toBe(0);
        expect(last.stats.daily_pnl).toBe(0);
        expect(last.stats.cycles_completed).toBe(0);
        expect(window.localStorage.getItem('davies-auto-hedger-daily-v1')).toBeNull();
        // Configuration is kept: the same settings still give the same pair.
        expect(last.pair.a.contract_type).toBe('CALL');
        expect(last.pair.b.contract_type).toBe('PUT');
    });

    it('uses the maximum recovery stake as a cap in martingale mode', async () => {
        mock_outcome[111] = 'lost';
        mock_outcome[222] = 'lost';
        const engine = new HedgerEngine(
            make_settings({
                execution_mode: 'limited',
                cycles: '3',
                recovery_mode: 'martingale',
                martingale_multiplier: '3',
                max_martingale_steps: '4',
                max_recovery_stake: '5',
            }),
            account,
            { onUpdate: () => undefined }
        );
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(5000));
        await flush();
        on_tick(tick(5001));
        await flush(20);
        on_tick(tick(5002));
        await flush(20);
        on_tick(tick(5003));
        await flush(20);
        // Base 1 -> step 1: 3 -> step 2: 9 capped to 5.
        expect(proposals().map(request => request.amount)).toEqual([1, 1, 3, 3, 5, 5]);
    });
});
