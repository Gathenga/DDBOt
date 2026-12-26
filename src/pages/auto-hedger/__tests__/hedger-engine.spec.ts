const mock_send = jest.fn();
const mock_tick_handlers: { current: null | { onTick: (tick: Record<string, unknown>) => void } } = { current: null };
const mock_fail_buy = new Set<string>();
const mock_outcome: Record<number, 'won' | 'lost'> = { 111: 'won', 222: 'lost', 333: 'won', 444: 'lost', 555: 'lost' };
let mock_proposal_seq = 0;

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
    waitForContractUpdate: jest.fn((contract_id: number) =>
        Promise.resolve({
            ok: true,
            settled: {
                contract_id,
                is_sold: true,
                status: mock_outcome[contract_id] ?? 'lost',
                profit: mock_outcome[contract_id] === 'won' ? 0.9 : -1,
                payout: mock_outcome[contract_id] === 'won' ? 1.9 : 0,
                buy_price: 1,
                entry_tick: 100.1,
                exit_tick: 100.2,
                raw: { sell_time: 1_700_000_000 },
            },
        })
    ),
    normaliseContractUpdate: jest.fn(),
}));

jest.mock('@/pages/trading-tools/trading-api', () => ({
    nextRequestId: jest.fn(() => Math.floor(Math.random() * 100000)),
}));

import { HedgerEngine, THedgerSnapshot } from '../hedger-engine';
import { buildContractCatalog, DEFAULT_SETTINGS, TSettings } from '../hedger-model';

const flush = async (rounds = 8) => {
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
    cycles: '1',
    execution_mode: 'once',
    take_profit: '5',
    stop_loss: '20',
    max_exposure: '20',
    max_daily_loss: '20',
    max_consecutive_losses: '3',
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

const type_from_proposal_id = (proposal_id: string): string => proposal_id.replace(/^p-/, '').replace(/-\d+$/, '');

const buy_id_for = (proposal_id: string): number => {
    const type = type_from_proposal_id(proposal_id);
    if (type === 'CALL' || type === 'HIGHER') return 111;
    if (type === 'PUT' || type === 'LOWER') return 222;
    if (type === 'DIGITOVER' || type === 'TICKHIGH') return 333;
    if (type === 'DIGITUNDER' || type === 'TICKLOW') return 444;
    return 555;
};

const buy_types = () => buys().map(request => type_from_proposal_id(String(request.buy))).sort();

const proposals = () =>
    mock_send.mock.calls.map(call => call[0] as Record<string, unknown>).filter(request => request.proposal);
const buys = () => mock_send.mock.calls.map(call => call[0] as Record<string, unknown>).filter(request => request.buy);

describe('Auto Hedger engine tick flow and paired purchase', () => {
    beforeEach(() => {
        mock_send.mockReset();
        mock_tick_handlers.current = null;
        mock_fail_buy.clear();
        mock_proposal_seq = 0;
        mock_outcome[111] = 'won';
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
                const id = String(request.buy);
                if (mock_fail_buy.has(type_from_proposal_id(id))) return { error: { code: 'BuyFailed', message: 'Buy failed' } };
                const contract_id = buy_id_for(id);
                return { buy: { contract_id, buy_price: 1, payout: 1.9 } };
            }
            return {};
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('skips the first reference tick, then buys both contracts on the next tick and settles a run-once cycle', async () => {
        const snapshots: THedgerSnapshot[] = [];
        const engine = new HedgerEngine(make_settings(), account, { onUpdate: s => snapshots.push(s) });

        await engine.start();
        expect(mock_tick_handlers.current).not.toBeNull();
        const on_tick = mock_tick_handlers.current!.onTick;

        // First tick: reference only. No quote, no purchase.
        on_tick(tick(1000));
        await flush();
        expect(mock_send).not.toHaveBeenCalled();
        expect(engine.isRunning()).toBe(true);

        // Second tick: both quotes, then both purchases in the same tick turn.
        on_tick(tick(1001, 100.1));
        await flush(20);

        const requests = mock_send.mock.calls.map(call => call[0] as Record<string, unknown>);
        const kinds = requests.map(request => (request.proposal ? 'proposal' : request.buy ? 'buy' : 'other'));
        expect(kinds).toEqual(['proposal', 'proposal', 'buy', 'buy']);
        const buy_requests = requests.filter(request => request.buy);
        expect(buy_requests.map(request => request.buy).sort()).toHaveLength(2);
        expect(buy_types()).toEqual(['CALL', 'PUT']);

        const last = snapshots[snapshots.length - 1];
        expect(last.stats.paired_trades).toBe(1);
        expect(last.stats.winning_pairs).toBe(0);
        expect(last.stats.losing_pairs).toBe(1);
        expect(last.stats.winning_contracts).toBe(1);
        expect(last.stats.losing_contracts).toBe(1);
        expect(last.stats.session_pnl).toBe(-0.1);
        expect(last.stats.cycles_completed).toBe(1);
        expect(last.stats.cycles_total).toBe(1);
        expect(last.stats.cycles_remaining).toBe(0);
        expect(last.history[0].pnl).toBe(-0.1);
        expect(last.cards.a.profit).toBe(0.9);
        expect(last.cards.b.profit).toBe(-1);
        expect(last.cards.a.executed_at).toBeGreaterThan(0);
        expect(last.cards.a.settled_at).toBe(1700000000000);
        expect(last.phase).toBe('stopped');
        expect(last.reason).toMatch(/complete/);
    });

    it('never buys twice when the same tick epoch is repeated', async () => {
        const engine = new HedgerEngine(make_settings(), account, { onUpdate: () => undefined });
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(2000));
        on_tick(tick(2000));
        await flush();
        expect(mock_send).not.toHaveBeenCalled();
        on_tick(tick(2001, 100.2));
        on_tick(tick(2001, 100.2));
        await flush(20);
        expect(buys()).toHaveLength(2);
    });

    it('stops after the configured cycles in limited mode', async () => {
        const snapshots: THedgerSnapshot[] = [];
        const engine = new HedgerEngine(make_settings({ execution_mode: 'limited', cycles: '2' }), account, {
            onUpdate: s => snapshots.push(s),
        });
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(3000));
        on_tick(tick(3001));
        await flush(20);
        expect(buys()).toHaveLength(2);
        expect(engine.isRunning()).toBe(true);
        on_tick(tick(3002));
        await flush(20);
        expect(buys()).toHaveLength(4);
        on_tick(tick(3003));
        await flush(10);
        expect(buys()).toHaveLength(4);
        expect(engine.isRunning()).toBe(false);
        const last = snapshots[snapshots.length - 1];
        expect(last.reason).toMatch(/All 2 cycles are complete/);
    });

    it('keeps running in continuous mode until stopped', async () => {
        const snapshots: THedgerSnapshot[] = [];
        const engine = new HedgerEngine(make_settings({ execution_mode: 'continuous', cycles: '1' }), account, {
            onUpdate: s => snapshots.push(s),
        });
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(4000));
        on_tick(tick(4001));
        await flush(20);
        let last = snapshots[snapshots.length - 1];
        expect(last.phase).toBe('running');
        expect(last.stats.cycles_total).toBe(0);
        expect(last.stats.cycles_remaining).toBeNull();
        expect(last.stats.cycles_completed).toBe(1);
        expect(buys()).toHaveLength(2);

        engine.stop();
        last = snapshots[snapshots.length - 1];
        expect(last.phase).toBe('stopped');
        on_tick(tick(4002));
        await flush(10);
        expect(buys()).toHaveLength(2);
    });

    it('sends the prediction digit as the barrier for digit contracts', async () => {
        const catalog = buildContractCatalog([{ contract_type: 'DIGITOVER' }, { contract_type: 'DIGITUNDER' }]);
        const settings = make_settings({
            contract_a: 'DIGITOVER',
            contract_b: 'DIGITUNDER',
            prediction_a: '3',
            prediction_b: '4',
        });
        const engine = new HedgerEngine(settings, account, { onUpdate: () => undefined }, catalog);
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(5000));
        on_tick(tick(5001));
        await flush(20);
        const requests = proposals();
        expect(requests).toHaveLength(2);
        const over = requests.find(request => request.contract_type === 'DIGITOVER')!;
        const under = requests.find(request => request.contract_type === 'DIGITUNDER')!;
        expect(over.barrier).toBe('3');
        expect(under.barrier).toBe('4');
        expect(buy_types()).toEqual(['DIGITOVER', 'DIGITUNDER']);
    });

    it('sends HIGHER/LOWER with barriers for Higher/Lower and supports independent durations with the same end time', async () => {
        const catalog = buildContractCatalog([
            { contract_type: 'HIGHER', contract_category: 'higherlower' },
            { contract_type: 'LOWER', contract_category: 'higherlower' },
        ]);
        const settings = make_settings({
            contract_a: 'HIGHER',
            contract_b: 'LOWER',
            barrier_a: '+0.10',
            barrier_b: '-0.10',
            same_duration: false,
            duration: '1',
            duration_unit: 'm',
            duration_b: '60',
            duration_unit_b: 's',
        });
        const engine = new HedgerEngine(settings, account, { onUpdate: () => undefined }, catalog);
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(6000));
        on_tick(tick(6001));
        await flush(20);
        const requests = proposals();
        const higher = requests.find(request => request.contract_type === 'HIGHER')!;
        const lower = requests.find(request => request.contract_type === 'LOWER')!;
        expect(higher.contract_type).toBe('HIGHER');
        expect(higher.barrier).toBe('+0.10');
        expect(lower.barrier).toBe('-0.10');
        expect(higher.duration).toBe(1);
        expect(higher.duration_unit).toBe('m');
        expect(lower.duration).toBe(60);
        expect(lower.duration_unit).toBe('s');
        expect(requests.some(request => request.contract_type === 'CALL' || request.contract_type === 'PUT')).toBe(false);
    });

    it('upgrades old CALL/PUT non-ATM settings to HIGHER/LOWER with a barrier', async () => {
        const catalog = buildContractCatalog([
            { contract_type: 'CALL', barrier_category: 'euro_non_atm' },
            { contract_type: 'PUT', barrier_category: 'euro_non_atm' },
        ]);
        const settings = make_settings({
            contract_a: 'CALL|euro_non_atm',
            contract_b: 'PUT|euro_non_atm',
            barrier_a: '+0.15',
            barrier_b: '-0.15',
        });
        const engine = new HedgerEngine(settings, account, { onUpdate: () => undefined }, catalog);
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(6500));
        on_tick(tick(6501));
        await flush(20);
        const requests = proposals();
        const higher = requests.find(request => request.contract_type === 'HIGHER')!;
        const lower = requests.find(request => request.contract_type === 'LOWER')!;
        expect(higher.barrier).toBe('+0.15');
        expect(lower.barrier).toBe('-0.15');
        expect(requests.some(request => request.contract_type === 'CALL' || request.contract_type === 'PUT')).toBe(false);
    });

    it('sends the selected tick for High/Low Tick contracts', async () => {
        const catalog = buildContractCatalog([
            { contract_type: 'TICKHIGH', contract_category: 'highlowticks' },
            { contract_type: 'TICKLOW', contract_category: 'highlowticks' },
        ]);
        const settings = make_settings({
            contract_a: 'TICKHIGH',
            contract_b: 'TICKLOW',
            prediction_a: '3',
            prediction_b: '7',
        });
        const engine = new HedgerEngine(settings, account, { onUpdate: () => undefined }, catalog);
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(6800));
        on_tick(tick(6801));
        await flush(20);
        const requests = proposals();
        const high = requests.find(request => request.contract_type === 'TICKHIGH')!;
        const low = requests.find(request => request.contract_type === 'TICKLOW')!;
        expect(high.selected_tick).toBe(3);
        expect(low.selected_tick).toBe(7);
        expect(high.barrier).toBeUndefined();
        expect(low.barrier).toBeUndefined();
    });

    it('stops when the maximum consecutive losing cycles is reached', async () => {
        mock_outcome[111] = 'lost';
        mock_outcome[222] = 'lost';
        const snapshots: THedgerSnapshot[] = [];
        const engine = new HedgerEngine(
            make_settings({ execution_mode: 'continuous', max_consecutive_losses: '1' }),
            account,
            { onUpdate: s => snapshots.push(s) }
        );
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(7000));
        on_tick(tick(7001));
        await flush(20);
        const last = snapshots[snapshots.length - 1];
        expect(last.phase).toBe('stopped');
        expect(last.reason).toMatch(/consecutive losing cycles/);
        expect(buys()).toHaveLength(2);
    });

    it('uses recovered stakes for the next cycle in martingale mode', async () => {
        mock_outcome[111] = 'lost';
        mock_outcome[222] = 'lost';
        const engine = new HedgerEngine(
            make_settings({
                execution_mode: 'limited',
                cycles: '2',
                recovery_mode: 'martingale',
                martingale_multiplier: '2',
                max_martingale_steps: '3',
            }),
            account,
            { onUpdate: () => undefined }
        );
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(8000));
        on_tick(tick(8001));
        await flush(20);
        on_tick(tick(8002));
        await flush(20);
        expect(proposals().map(request => request.amount)).toEqual([1, 1, 2, 2]);
        expect(buys()).toHaveLength(4);
    });

    it('waits for the configured cycle delay before the next cycle', async () => {
        let mock_now = 1_700_000_000_000;
        jest.spyOn(Date, 'now').mockImplementation(() => mock_now);
        const engine = new HedgerEngine(
            make_settings({ execution_mode: 'limited', cycles: '2', cycle_delay_ms: '5000' }),
            account,
            { onUpdate: () => undefined }
        );
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(9000));
        on_tick(tick(9001));
        await flush(20);
        expect(buys()).toHaveLength(2);
        // Delay is still active: a new tick does not start the next cycle.
        on_tick(tick(9002));
        await flush(10);
        expect(buys()).toHaveLength(2);
        mock_now += 6000;
        on_tick(tick(9003));
        await flush(20);
        expect(buys()).toHaveLength(4);
    });

    it('stops safely when only one side is bought and the policy is stop', async () => {
        mock_fail_buy.add('PUT');
        const snapshots: THedgerSnapshot[] = [];
        const engine = new HedgerEngine(make_settings({ unmatched_policy: 'stop', cycles: '2' }), account, {
            onUpdate: s => snapshots.push(s),
        });
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(10000));
        on_tick(tick(10001));
        await flush(20);
        const last = snapshots[snapshots.length - 1];
        expect(buys()).toHaveLength(2); // both buy requests are sent; the second is rejected by Deriv
        expect(last.cards.b.status).toBe('unfilled');
        expect(last.stats.paired_trades).toBe(0);
        expect(last.phase).toBe('stopped');
        expect(last.reason).toMatch(/Only one side/);
    });
});
