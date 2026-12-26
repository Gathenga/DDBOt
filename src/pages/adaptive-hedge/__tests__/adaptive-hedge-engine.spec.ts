const mock_send = jest.fn();
const mock_tick_handlers: { current: null | { onTick: (tick: Record<string, unknown>) => void } } = { current: null };
const mock_outcomes: Record<string, Array<'won' | 'lost'>> = {};
const mock_buy_seq = { value: 0 };
const mock_contracts: Record<number, { type: string; stake: number; payout: number; outcome: 'won' | 'lost'; entry_spot: number }> = {};
const mock_proposal_stake: Record<string, number> = {};
const mock_proposal_spot: Record<string, number> = {};
const mock_fail_types = new Set<string>();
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
    waitForContractUpdate: jest.fn((contract_id: number) => {
        const info = mock_contracts[contract_id];
        if (!info) return Promise.resolve({ ok: false, error: 'unknown contract' });
        const won = info.outcome === 'won';
        return Promise.resolve({
            ok: true,
            settled: {
                contract_id,
                is_sold: true,
                status: info.outcome,
                profit: won ? Math.round((info.payout - info.stake) * 100) / 100 : -info.stake,
                payout: won ? info.payout : 0,
                buy_price: info.stake,
                entry_tick: info.entry_spot,
                exit_tick: 100.2,
                raw: { sell_time: 1_700_000_000 },
            },
        });
    }),
    normaliseContractUpdate: jest.fn(),
}));

jest.mock('@/pages/trading-tools/trading-api', () => ({
    nextRequestId: jest.fn(() => Math.floor(Math.random() * 100000)),
}));

import { AdaptiveHedgeEngine, TAdaptiveSnapshot } from '../adaptive-hedge-engine';
import { buildAdaptiveCatalog, DEFAULT_ADAPTIVE_SETTINGS, TAdaptiveSettings } from '../adaptive-hedge-model';

const flush = async (rounds = 12) => {
    for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const catalog = buildAdaptiveCatalog([
    { contract_type: 'CALL', contract_category: 'callput', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'PUT', contract_category: 'callput', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'DIGITEVEN', contract_category: 'digits', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'DIGITODD', contract_category: 'digits', min_duration: '1t', max_duration: '10t' },
]);

const make_settings = (overrides: Partial<TAdaptiveSettings> = {}): TAdaptiveSettings => ({
    ...DEFAULT_ADAPTIVE_SETTINGS,
    symbol: 'R_100',
    contract_a: 'CALL',
    contract_b: 'PUT',
    stake_a: '1',
    stake_b: '1',
    duration: '5',
    duration_unit: 't',
    mode: 'winner_follow',
    follow_trades: '3',
    switch_after_losses: '2',
    ambiguity_rule: 'repeat_discovery',
    martingale_enabled: true,
    multiplier: '2',
    max_steps: '3',
    max_stake: '10',
    reset_after_win: true,
    recovery_after_loss: true,
    take_profit: '0',
    stop_loss: '20',
    max_exposure: '20',
    max_trades: '50',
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
const requests = () => mock_send.mock.calls.map(call => call[0] as Record<string, unknown>);
const proposals = () => requests().filter(request => request.proposal);
const buys = () => requests().filter(request => request.buy);
const buy_types = () => buys().map(request => type_from_proposal_id(String(request.buy)));

describe('Adaptive Hedge AI engine', () => {
    beforeEach(() => {
        mock_send.mockReset();
        mock_tick_handlers.current = null;
        mock_buy_seq.value = 0;
        mock_proposal_seq = 0;
        mock_fail_types.clear();
        Object.keys(mock_outcomes).forEach(key => delete mock_outcomes[key]);
        Object.keys(mock_contracts).forEach(key => delete mock_contracts[Number(key)]);
        Object.keys(mock_proposal_stake).forEach(key => delete mock_proposal_stake[key]);
        Object.keys(mock_proposal_spot).forEach(key => delete mock_proposal_spot[key]);
        window.localStorage.clear();
        mock_send.mockImplementation(async (request: Record<string, unknown>) => {
            if (request.proposal) {
                const type = String(request.contract_type);
                const id = `p-${type}-${++mock_proposal_seq}`;
                mock_proposal_stake[id] = Number(request.amount);
                mock_proposal_spot[id] = 100 + mock_proposal_seq / 100;
                return {
                    proposal: {
                        id,
                        ask_price: Number(request.amount),
                        payout: Number(request.amount) * 1.9,
                        spot: mock_proposal_spot[id],
                        contract_type: type,
                    },
                };
            }
            if (request.buy) {
                const type = type_from_proposal_id(String(request.buy));
                if (mock_fail_types.has(type)) return { error: { code: 'BuyFailed', message: 'Buy failed' } };
                const queue = mock_outcomes[type] ?? [];
                const outcome = queue.length ? (queue.shift() as 'won' | 'lost') : 'lost';
                const contract_id = 5000 + ++mock_buy_seq.value;
                const stake = mock_proposal_stake[String(request.buy)] ?? 1;
                mock_contracts[contract_id] = {
                    type,
                    stake,
                    payout: Math.round(stake * 1.9 * 100) / 100,
                    outcome,
                    entry_spot: mock_proposal_spot[String(request.buy)] ?? 100,
                };
                return { buy: { contract_id, buy_price: stake, payout: stake * 1.9 } };
            }
            return {};
        });
    });

    const start = async (settings: TAdaptiveSettings, snapshots?: TAdaptiveSnapshot[]) => {
        const engine = new AdaptiveHedgeEngine(settings, account, {
            onUpdate: snapshot => snapshots?.push(snapshot),
        }, catalog);
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        on_tick(tick(1000, 99.7));
        await flush();
        return { engine, on_tick };
    };

    it('runs discovery only in Mode A and stops after naming the winning side', async () => {
        mock_outcomes.CALL = ['won'];
        mock_outcomes.PUT = ['lost'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { engine, on_tick } = await start(make_settings({ mode: 'discovery' }), snapshots);
        expect(mock_send).not.toHaveBeenCalled();

        on_tick(tick(1001, 100.1));
        await flush(20);

        expect(buy_types()).toEqual(['CALL', 'PUT']);
        const last = snapshots[snapshots.length - 1];
        expect(last.phase).toBe('stopped');
        expect(last.reason).toMatch(/Discovery complete/);
        expect(last.stats.winner).toBe('A');
        expect(last.stats.discovery_cycles).toBe(1);
        expect(last.stats.discovery_pnl).toBe(-0.1);
        expect(last.stats.total_pnl).toBe(-0.1);
        expect(last.stats.contract_a_cost).toBe(1);
        expect(last.stats.contract_b_cost).toBe(1);
        expect(last.stats.contract_a_net).toBe(0.9);
        expect(last.stats.contract_b_net).toBe(-1);
        const a_card = last.cards.find(card => card.side === 'A')!;
        const b_card = last.cards.find(card => card.side === 'B')!;
        expect(a_card.purchased_at).toBeGreaterThan(0);
        expect(b_card.purchased_at).toBeGreaterThan(0);
        expect(a_card.entry_spot).not.toBe(b_card.entry_spot);
        expect(a_card.status).toBe('won');
        expect(b_card.status).toBe('lost');
        expect(engine.isRunning()).toBe(false);

        // A later tick must not buy anything in discovery-only mode.
        on_tick(tick(1002, 100.2));
        await flush(10);
        expect(buys()).toHaveLength(2);
    });

    it('follows only the winning side and raises the stake from real settled losses', async () => {
        mock_outcomes.CALL = ['won', 'lost', 'lost'];
        mock_outcomes.PUT = ['lost'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { engine, on_tick } = await start(make_settings({ mode: 'winner_follow' }), snapshots);

        // Rising ticks: the dual probe on tick 1001, then the win filter passes on tick 1002.
        on_tick(tick(1001, 99.8));
        await flush(20);
        let last = snapshots[snapshots.length - 1];
        expect(last.stats.winner).toBe('A');
        expect(last.stats.active_direction).toBe('A');
        expect(last.stats.paused_direction).toBe('B');
        expect(buy_types()).toEqual(['CALL', 'PUT']);

        on_tick(tick(1002, 99.9));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(last.stats.follow_trades).toBe(1);
        expect(last.stats.recovery_step).toBe(1);
        expect(buy_types()).toEqual(['CALL', 'PUT', 'CALL']);
        expect(proposals().map(request => request.amount)).toEqual([1, 1, 1]);

        // After the loss the win filter needs two confirming ticks before the next buy.
        on_tick(tick(1003, 100.0));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(last.stats.follow_trades).toBe(1);
        expect(buys()).toHaveLength(3);
        expect(last.status_text).toMatch(/Confirmation 1 of 2/);

        on_tick(tick(1004, 100.1));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(last.stats.follow_trades).toBe(2);
        expect(last.stats.recovery_step).toBe(2);
        expect(last.stats.consecutive_follow_losses).toBe(2);
        expect(last.stats.recovery_active).toBe(true);
        // Contract B (left side) was never bought again, and the next stake comes from the settled loss.
        expect(buy_types()).toEqual(['CALL', 'PUT', 'CALL', 'CALL']);
        expect(proposals().map(request => request.amount)).toEqual([1, 1, 1, 2]);
        expect(last.stats.recovery_spend).toBe(2);
        expect(last.stats.follow_pnl).toBe(-3);
        expect(last.stats.total_pnl).toBe(-3.1);
        expect(engine.isRunning()).toBe(true);
    });

    it('resets the follower stake after a real winning trade', async () => {
        mock_outcomes.CALL = ['won', 'lost', 'won'];
        mock_outcomes.PUT = ['lost'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { on_tick } = await start(make_settings({ mode: 'winner_follow' }), snapshots);
        on_tick(tick(1001, 99.8));
        await flush(20);
        on_tick(tick(1002, 99.9));
        await flush(20);
        on_tick(tick(1003, 100.0));
        await flush(20);
        on_tick(tick(1004, 100.1));
        await flush(20);
        const last = snapshots[snapshots.length - 1];
        expect(last.stats.recovery_step).toBe(0);
        expect(last.stats.recovery_active).toBe(false);
        expect(proposals().map(request => request.amount)).toEqual([1, 1, 1, 2]);
    });

    it('runs a new paired probe after the configured win-only buys and switches to the new winner', async () => {
        mock_outcomes.CALL = ['won', 'won', 'lost'];
        mock_outcomes.PUT = ['lost', 'won', 'won'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { on_tick } = await start(
            make_settings({ mode: 'rehedge', follow_trades: '1' }),
            snapshots
        );

        on_tick(tick(1001, 99.8));
        await flush(20);
        expect(snapshots[snapshots.length - 1].stats.winner).toBe('A');

        on_tick(tick(1002, 99.9));
        await flush(20);
        let last = snapshots[snapshots.length - 1];
        expect(last.stats.reassessment_pending).toBe(true);
        expect(last.phase).toBe('reassessing');

        on_tick(tick(1003, 99.8));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(last.stats.winner).toBe('B');
        expect(last.stats.active_direction).toBe('B');
        expect(last.stats.paused_direction).toBe('A');
        expect(last.stats.discovery_cycles).toBe(2);

        // Falling ticks let the win filter pass for the PUT winner.
        on_tick(tick(1004, 99.7));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(buy_types()).toEqual(['CALL', 'PUT', 'CALL', 'CALL', 'PUT', 'PUT']);
        expect(last.stats.follow_trades).toBe(2);
        expect(last.stats.discovery_pnl).toBe(-0.2);
        expect(last.stats.follow_pnl).toBe(1.8);
        expect(last.stats.total_pnl).toBe(1.6);
        expect(last.stats.reassessment_pending).toBe(true);
    });

    it('rotates to the new winner after the configured losses on the active side', async () => {
        mock_outcomes.CALL = ['won', 'lost', 'lost', 'lost', 'won'];
        mock_outcomes.PUT = ['lost', 'won', 'won'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { on_tick } = await start(
            make_settings({ mode: 'switching', switch_after_losses: '2' }),
            snapshots
        );
        on_tick(tick(1001, 99.8));
        await flush(20);
        on_tick(tick(1002, 99.9));
        await flush(20);
        // One confirming tick after the first loss, then the second loss on the next tick.
        on_tick(tick(1003, 100.0));
        await flush(20);
        on_tick(tick(1004, 100.1));
        await flush(20);
        let last = snapshots[snapshots.length - 1];
        expect(last.phase).toBe('reassessing');
        expect(last.stats.reassessment_pending).toBe(true);
        expect(last.stats.consecutive_follow_losses).toBe(2);

        on_tick(tick(1005, 100.0));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(last.stats.winner).toBe('B');

        on_tick(tick(1006, 99.9));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(buy_types()).toEqual(['CALL', 'PUT', 'CALL', 'CALL', 'CALL', 'PUT', 'PUT']);
        expect(last.stats.active_direction).toBe('B');
    });

    it('win filter blocks a buy when ticks do not favour the winning side, and allows it when they do', async () => {
        mock_outcomes.CALL = ['won', 'won'];
        mock_outcomes.PUT = ['lost'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { on_tick } = await start(make_settings({ mode: 'winner_follow', win_filter: true }), snapshots);
        on_tick(tick(1001, 100.1));
        await flush(20);
        expect(snapshots[snapshots.length - 1].stats.winner).toBe('A');

        on_tick(tick(1002, 100.0));
        await flush(20);
        let last = snapshots[snapshots.length - 1];
        expect(buys()).toHaveLength(2);
        expect(last.stats.follow_trades).toBe(0);
        expect(last.status_text).toMatch(/Win filter waiting/);

        on_tick(tick(1003, 100.1));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(buys()).toHaveLength(2);
        expect(last.status_text).toMatch(/Win filter waiting/);

        // Three rising ticks in a row: the filter passes and one CALL buy is sent.
        on_tick(tick(1004, 100.2));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(buys()).toHaveLength(3);
        expect(buy_types()).toEqual(['CALL', 'PUT', 'CALL']);
        expect(last.stats.follow_trades).toBe(1);
    });

    it('buys with no win filter when the filter is off', async () => {
        mock_outcomes.CALL = ['won', 'won'];
        mock_outcomes.PUT = ['lost'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { on_tick } = await start(make_settings({ mode: 'winner_follow', win_filter: false }), snapshots);
        on_tick(tick(1001));
        await flush(20);
        on_tick(tick(1002));
        await flush(20);
        const last = snapshots[snapshots.length - 1];
        expect(buy_types()).toEqual(['CALL', 'PUT', 'CALL']);
        expect(last.stats.follow_trades).toBe(1);
    });

    it('clearHistory resets trades and execution and the next tick starts a new dual probe', async () => {
        mock_outcomes.CALL = ['won', 'won', 'won'];
        mock_outcomes.PUT = ['lost', 'lost'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { engine, on_tick } = await start(make_settings({ mode: 'winner_follow' }), snapshots);
        on_tick(tick(1001, 99.8));
        await flush(20);
        on_tick(tick(1002, 99.9));
        await flush(20);
        expect(snapshots[snapshots.length - 1].stats.follow_trades).toBe(1);
        expect(buys()).toHaveLength(3);

        engine.clearHistory('all');
        let last = snapshots[snapshots.length - 1];
        expect(last.phase).toBe('discovering');
        expect(last.stats.total_trades).toBe(0);
        expect(last.stats.total_pnl).toBe(0);
        expect(last.stats.winner).toBeNull();
        expect(last.stats.active_direction).toBeNull();
        expect(last.cards).toHaveLength(0);
        expect(last.log[0].text).toMatch(/history cleared/i);
        expect(engine.isRunning()).toBe(true);

        // The next tick runs the dual probe again, not a win-only buy.
        on_tick(tick(1003, 100.0));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(buy_types()).toEqual(['CALL', 'PUT', 'CALL', 'CALL', 'PUT']);
        expect(last.stats.winner).toBe('A');
        expect(last.stats.total_trades).toBe(2);
        expect(last.stats.follow_trades).toBe(0);
    });

    it('repeats discovery when the paired result is unclear and stops safely after three attempts', async () => {
        mock_outcomes.CALL = ['won', 'won', 'won'];
        mock_outcomes.PUT = ['won', 'won', 'won'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { on_tick } = await start(
            make_settings({ mode: 'winner_follow', ambiguity_rule: 'repeat_discovery' }),
            snapshots
        );
        on_tick(tick(1001));
        await flush(20);
        expect(snapshots[snapshots.length - 1].stats.winner).toBeNull();
        expect(snapshots[snapshots.length - 1].stats.reassessment_pending).toBe(true);

        on_tick(tick(1002));
        await flush(20);
        on_tick(tick(1003));
        await flush(20);

        const last = snapshots[snapshots.length - 1];
        expect(buys()).toHaveLength(6);
        expect(last.phase).toBe('stopped');
        expect(last.reason).toMatch(/No winning side was found after 3 attempts/);
        expect(last.stats.winner).toBeNull();
        expect(last.stats.discovery_cycles).toBe(3);
    });

    it('applies the configured follow rule when both contracts win', async () => {
        mock_outcomes.CALL = ['won', 'won'];
        mock_outcomes.PUT = ['won'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { on_tick } = await start(
            make_settings({ mode: 'winner_follow', ambiguity_rule: 'follow_b' }),
            snapshots
        );
        on_tick(tick(1001, 99.6));
        await flush(20);
        let last = snapshots[snapshots.length - 1];
        expect(last.stats.winner).toBe('B');
        expect(last.phase).toBe('following');

        // Falling ticks let the win filter pass for the PUT winner.
        on_tick(tick(1002, 99.5));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(buy_types()).toEqual(['CALL', 'PUT', 'PUT']);
        expect(last.stats.follow_trades).toBe(1);
    });

    it('respects stop loss and does not open another trade after stopping', async () => {
        mock_outcomes.CALL = ['won', 'lost'];
        mock_outcomes.PUT = ['lost'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { engine, on_tick } = await start(
            make_settings({ mode: 'winner_follow', stop_loss: '0.5', max_steps: '3' }),
            snapshots
        );
        on_tick(tick(1001, 99.8));
        await flush(20);
        on_tick(tick(1002, 99.9));
        await flush(20);
        const last = snapshots[snapshots.length - 1];
        expect(last.phase).toBe('stopped');
        expect(last.reason).toMatch(/Stop loss reached/);
        expect(engine.isRunning()).toBe(false);
        on_tick(tick(1003, 100.0));
        await flush(10);
        expect(buys()).toHaveLength(3);
    });

    it('stops safely at the maximum recovery step', async () => {
        mock_outcomes.CALL = ['won', 'lost', 'lost'];
        mock_outcomes.PUT = ['lost'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { on_tick } = await start(
            make_settings({ mode: 'winner_follow', max_steps: '1' }),
            snapshots
        );
        on_tick(tick(1001, 99.8));
        await flush(20);
        on_tick(tick(1002, 99.9));
        await flush(20);
        expect(snapshots[snapshots.length - 1].stats.recovery_step).toBe(1);
        // One confirming tick, then the next rising tick sends the recovery buy.
        on_tick(tick(1003, 100.0));
        await flush(20);
        expect(buys()).toHaveLength(3);
        on_tick(tick(1004, 100.1));
        await flush(20);
        const last = snapshots[snapshots.length - 1];
        expect(last.phase).toBe('stopped');
        expect(last.reason).toMatch(/Maximum recovery steps reached/);
    });

    it('stops opening trades on manual stop and on emergency halt', async () => {
        mock_outcomes.CALL = ['won', 'won'];
        mock_outcomes.PUT = ['lost'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { engine, on_tick } = await start(make_settings({ mode: 'winner_follow' }), snapshots);
        on_tick(tick(1001));
        await flush(20);
        engine.stop();
        expect(snapshots[snapshots.length - 1].phase).toBe('stopped');
        on_tick(tick(1002));
        await flush(10);
        expect(buys()).toHaveLength(2);

        const second = await start(make_settings({ mode: 'winner_follow' }), []);
        second.on_tick(tick(2001));
        await flush(20);
        second.engine.emergencyHalt();
        expect(second.engine.isRunning()).toBe(false);
        const before = buys().length;
        second.on_tick(tick(2002));
        await flush(10);
        expect(buys().length).toBe(before);
    });

    it('does not pick a winner when the losing side is the only one that settles won', async () => {
        mock_outcomes.CALL = ['lost'];
        mock_outcomes.DIGITEVEN = ['lost'];
        mock_outcomes.DIGITODD = ['won'];
        const snapshots: TAdaptiveSnapshot[] = [];
        const { on_tick } = await start(
            make_settings({ mode: 'winner_follow', contract_a: 'DIGITEVEN', contract_b: 'DIGITODD' }),
            snapshots
        );
        on_tick(tick(1001));
        await flush(20);
        let last = snapshots[snapshots.length - 1];
        expect(last.stats.winner).toBe('B');
        on_tick(tick(1002));
        await flush(20);
        last = snapshots[snapshots.length - 1];
        expect(buy_types()).toEqual(['DIGITEVEN', 'DIGITODD', 'DIGITODD']);
    });

    it('records discovery costs and payouts even when only one side is filled', async () => {
        mock_outcomes.CALL = ['won'];
        mock_outcomes.PUT = ['lost'];
        mock_fail_types.add('PUT');
        const snapshots: TAdaptiveSnapshot[] = [];
        const { on_tick } = await start(
            make_settings({ mode: 'discovery', ambiguity_rule: 'follow_a' }),
            snapshots
        );
        on_tick(tick(1001));
        await flush(20);
        const last = snapshots[snapshots.length - 1];
        expect(buy_types()).toEqual(['CALL', 'PUT']);
        expect(last.stats.contract_a_cost).toBe(1);
        expect(last.stats.contract_b_cost).toBe(0);
        expect(last.stats.winner).toBe('A');
        expect(last.phase).toBe('stopped');
    });
});
