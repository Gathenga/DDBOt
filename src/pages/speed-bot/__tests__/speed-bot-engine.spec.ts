const mock_send = jest.fn();
const mock_tick_handlers: { current: null | { onTick: (tick: Record<string, unknown>) => void } } = { current: null };
const mock_fail_buy = new Set<string>();
const mock_proposal_types = new Map<string, string>();
const mock_proposal_amounts = new Map<string, number>();
const mock_settlers = new Map<number, (result: unknown) => void>();
const mock_results = new Map<number, unknown>();
let mock_proposal_seq = 0;

jest.mock('@/external/bot-skeleton', () => ({
    api_base: {
        api: {
            send: (...args: unknown[]) => mock_send(...args),
            connection: { readyState: 1 },
        },
        account_info: { balance: 1000 },
        active_symbols: [{ symbol: '1HZ100V', pip: 0.01 }],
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

import { SpeedBotEngine } from '../speed-bot-engine';
import { buildSpeedCatalog, DEFAULT_SPEED_SETTINGS, type TSpeedSettings } from '../speed-bot-model';

const flush = async (rounds = 12) => {
    for (let i = 0; i < rounds; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const catalog = buildSpeedCatalog([
    { contract_type: 'DIGITOVER', contract_category: 'digits', contract_display: 'Digit Over', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'DIGITUNDER', contract_category: 'digits', contract_display: 'Digit Under', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'CALL', contract_category: 'callput', contract_display: 'Rise', barrier_category: 'euro_atm', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'PUT', contract_category: 'callput', contract_display: 'Fall', barrier_category: 'euro_atm', min_duration: '1t', max_duration: '10t' },
]);

const make_settings = (overrides: Partial<TSpeedSettings> = {}): TSpeedSettings => ({
    ...DEFAULT_SPEED_SETTINGS,
    symbol: '1HZ100V',
    strategy: 'recovery',
    contract_a: 'DIGITOVER',
    prediction_a: '2',
    contract_b: 'DIGITUNDER',
    prediction_b: '8',
    initial_stake: '1',
    recovery_stake: '1',
    recovery_multiplier: '2',
    max_recovery_steps: '3',
    max_concurrent: '3',
    duration: '5',
    duration_unit: 't',
    take_profit: '0',
    stop_loss: '0',
    daily_take_profit: '0',
    daily_stop_loss: '0',
    max_consecutive_losses: '0',
    max_trades: '0',
    max_total_exposure: '100',
    max_recovery_stake: '50',
    ...overrides,
});

const account = { loginid: 'VRTC1', currency: 'USD', is_virtual: true, getBalance: () => 1000 };

let tick_epoch = 5000;
const tick = (price = 100) => {
    tick_epoch += 1;
    return {
        symbol: '1HZ100V',
        price,
        epoch: tick_epoch,
        time: tick_epoch,
        received_at: Date.now(),
        received_perf: performance.now(),
    };
};

const requests = () => mock_send.mock.calls.map(call => call[0] as Record<string, unknown>);
const proposals = () => requests().filter(request => request.proposal);
const buys = () => requests().filter(request => request.buy);
const contract_id_for_proposal = (proposal_id: string): number => 2000 + Number(proposal_id.split('-')[2]);
const buy_contract_ids = () => buys().map(request => contract_id_for_proposal(String(request.buy)));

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

const start_engine = async (overrides: Partial<TSpeedSettings> = {}) => {
    const snapshots: Array<Record<string, unknown>> = [];
    const results: Array<Record<string, unknown>> = [];
    const take_profits: Array<{ profit: number; target: number; currency: string }> = [];
    const engine = new SpeedBotEngine(
        make_settings(overrides),
        account,
        {
            onUpdate: snapshot => {
                snapshots.push(snapshot as unknown as Record<string, unknown>);
            },
            onResult: notice => results.push(notice as unknown as Record<string, unknown>),
            onTakeProfit: info => take_profits.push(info),
        },
        catalog
    );
    await engine.start();
    return { engine, snapshots, results, take_profits, on_tick: mock_tick_handlers.current!.onTick };
};

/** Fastest real mode (1 Tick) needs one skipped tick before the next evaluation. */
const eval_tick = (on_tick: (tick: Record<string, unknown>) => void) => {
    on_tick(tick());
    on_tick(tick());
};

const latest = (snapshots: Array<Record<string, unknown>>) =>
    snapshots[snapshots.length - 1] as unknown as {
        phase: string;
        reason: string | null;
        status_text: string;
        stats: Record<string, number>;
        ticks: Record<string, number>;
        cards: Array<Record<string, unknown>>;
        feed: Array<{ tone: string; text: string }>;
        recovery_status: string;
    };

describe('Speed Bot engine: real tick-driven purchases and settlement', () => {
    beforeEach(() => {
        mock_send.mockReset();
        mock_tick_handlers.current = null;
        mock_fail_buy.clear();
        mock_proposal_types.clear();
        mock_proposal_amounts.clear();
        mock_settlers.clear();
        mock_results.clear();
        mock_proposal_seq = 0;
        window.localStorage.clear();
        mock_send.mockImplementation(async (request: Record<string, unknown>) => {
            if (request.proposal) {
                const type = String(request.contract_type);
                const seq = ++mock_proposal_seq;
                const id = `p-${type}-${seq}`;
                mock_proposal_types.set(id, type);
                mock_proposal_amounts.set(id, Number(request.amount));
                return {
                    proposal: {
                        id,
                        ask_price: Number(request.amount),
                        payout: Number(request.amount) * 1.9,
                        spot: 100,
                        contract_type: type,
                    },
                };
            }
            if (request.buy) {
                const id = String(request.buy);
                const type = mock_proposal_types.get(id) ?? '';
                if (mock_fail_buy.has(type)) return { error: { code: 'BuyFailed', message: 'Buy failed' } };
                const amount = mock_proposal_amounts.get(id) ?? 1;
                return { buy: { contract_id: contract_id_for_proposal(id), buy_price: amount, payout: Number((amount * 1.9).toFixed(2)) } };
            }
            return {};
        });
    });

    it('runs OVER 2 before a loss, then UNDER 8 with growing Martingale stake (1, 2, 4), and resets after a win', async () => {
        const { on_tick, snapshots, results, engine } = await start_engine();

        eval_tick(on_tick);
        await flush(20);
        expect(proposals()).toHaveLength(1);
        expect(proposals()[0]).toMatchObject({ contract_type: 'DIGITOVER', barrier: '2', amount: 1 });
        await settle(buy_contract_ids()[0], false);
        expect(latest(snapshots).stats.recovery_step).toBe(1);

        eval_tick(on_tick);
        await flush(20);
        expect(proposals()).toHaveLength(2);
        expect(proposals()[1]).toMatchObject({ contract_type: 'DIGITUNDER', barrier: '8', amount: 2 });
        await settle(buy_contract_ids()[1], false);
        expect(latest(snapshots).stats.recovery_step).toBe(2);

        eval_tick(on_tick);
        await flush(20);
        expect(proposals()).toHaveLength(3);
        expect(proposals()[2]).toMatchObject({ contract_type: 'DIGITUNDER', barrier: '8', amount: 4 });
        await settle(buy_contract_ids()[2], true);

        eval_tick(on_tick);
        await flush(20);
        expect(proposals()).toHaveLength(4);
        expect(proposals()[3]).toMatchObject({ contract_type: 'DIGITOVER', barrier: '2', amount: 1 });

        const last = latest(snapshots);
        expect(last.stats.total_trades).toBe(4);
        expect(last.stats.winning_trades).toBe(1);
        expect(last.stats.losing_trades).toBe(2);
        expect(last.stats.recovery_step).toBe(0);
        expect(last.stats.consecutive_losses).toBe(0);
        expect(last.stats.current_streak).toBe(1);
        expect(results.map(result => result.profit)).toEqual([-1, -1, 0.9]);
        expect(results[2].recovery_active).toBe(false);
        expect(engine.isRunning()).toBe(true);
    });

    it('raises the stake from settled losses only: 1, 2, 4, 8, then resets to 1 after a win in independent mode', async () => {
        const { on_tick, snapshots, engine } = await start_engine({
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: true,
            recovery_multiplier: '2',
            max_recovery_steps: '4',
            max_recovery_stake: '50',
            max_concurrent: '4',
        });
        const stages = [1, 2, 4, 8];
        for (let index = 0; index < stages.length; index += 1) {
            eval_tick(on_tick);
            await flush(20);
            expect(proposals()[index]).toMatchObject({ contract_type: 'CALL', amount: stages[index] });
            expect(buys()[index]).toMatchObject({ price: stages[index] });
            const won = index === stages.length - 1;
            await settle(buy_contract_ids()[index], won);
            const martingale = (latest(snapshots) as unknown as { martingale: Record<string, unknown> }).martingale;
            if (won) {
                expect(martingale).toMatchObject({ step: 0, current_stake: 1, next_recovery_stake: 2, consecutive_losses: 0, last_result: 'win' });
            } else {
                expect(martingale).toMatchObject({
                    step: index + 1,
                    current_stake: stages[index] * 2,
                    next_recovery_stake: stages[index] * 4,
                    multiplier: 2,
                    consecutive_losses: index + 1,
                    last_result: 'loss',
                });
            }
        }
        eval_tick(on_tick);
        await flush(20);
        expect(proposals()[4]).toMatchObject({ contract_type: 'CALL', amount: 1 });
        expect(engine.isRunning()).toBe(true);
    });

    it('keeps the stake fixed when Martingale is disabled', async () => {
        const { on_tick, snapshots } = await start_engine({
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: false,
            recovery_multiplier: '2',
            max_concurrent: '3',
        });
        eval_tick(on_tick);
        await flush(20);
        expect(proposals()[0]).toMatchObject({ amount: 1 });
        await settle(buy_contract_ids()[0], false);
        eval_tick(on_tick);
        await flush(20);
        expect(proposals()[1]).toMatchObject({ amount: 1 });
        await settle(buy_contract_ids()[1], false);
        const martingale = (latest(snapshots) as unknown as { martingale: Record<string, unknown> }).martingale;
        expect(martingale).toMatchObject({ enabled: false, active: false, step: 0, current_stake: 1, multiplier: 1 });
    });

    it('does not raise the Martingale stake on a failed proposal or failed purchase', async () => {
        const { on_tick, snapshots } = await start_engine({
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: true,
            recovery_multiplier: '2',
            max_concurrent: '3',
        });
        const base_impl = mock_send.getMockImplementation()!;
        mock_send.mockImplementationOnce(async () => ({ error: { code: 'RateLimit', message: 'Too many requests' } }));
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(0);
        expect(latest(snapshots).stats.recovery_step).toBe(0);
        expect(latest(snapshots).stats.consecutive_losses).toBe(0);

        mock_send.mockImplementation(base_impl);
        mock_fail_buy.add('CALL');
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        expect(latest(snapshots).stats.recovery_step).toBe(0);
        expect(latest(snapshots).stats.consecutive_losses).toBe(0);

        mock_fail_buy.clear();
        eval_tick(on_tick);
        await flush(20);
        expect(proposals().slice(-1)[0]).toMatchObject({ amount: 1 });
    });

    it('serializes every-tick Martingale trading: waits for settlement before the next stake is calculated', async () => {
        const { on_tick, snapshots } = await start_engine({
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: true,
            recovery_multiplier: '2',
            max_concurrent: '5',
        });
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        eval_tick(on_tick);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        expect(latest(snapshots).ticks.skipped_recovery).toBe(2);
        expect(latest(snapshots).feed.some(item => /waits for 1 open contract to settle/.test(item.text))).toBe(true);

        await settle(buy_contract_ids()[0], false);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(2);
        expect(proposals()[1]).toMatchObject({ amount: 2 });
    });

    it('stops recovery before a stake would exceed the maximum recovery stake', async () => {
        const { on_tick, snapshots, engine } = await start_engine({
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: true,
            recovery_multiplier: '2',
            max_recovery_steps: '5',
            max_recovery_stake: '3',
            max_concurrent: '2',
        });
        eval_tick(on_tick);
        await flush(20);
        await settle(buy_contract_ids()[0], false);
        eval_tick(on_tick);
        await flush(20);
        expect(proposals()[1]).toMatchObject({ amount: 2 });
        await settle(buy_contract_ids()[1], false);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(2);
        expect(latest(snapshots).phase).toBe('stopped');
        expect(latest(snapshots).reason).toMatch(/Maximum recovery stake|maximum recovery stake/);
        expect(engine.isRunning()).toBe(false);
    });

    it('1 Tick mode skips exactly one tick, then evaluates the next tick, blocks duplicates and measures timings', async () => {
        const { on_tick, snapshots } = await start_engine({
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: false,
            speed_mode: '1',
            max_concurrent: '6',
        });
        const first = tick();
        on_tick(first);
        on_tick(first);
        on_tick(first);
        await flush(12);
        expect(proposals()).toHaveLength(0);
        expect(latest(snapshots).ticks).toMatchObject({
            received: 1,
            skipped_speed: 1,
            evaluated: 0,
            last_evaluated_tick: 0,
            duplicates_ignored: 2,
        });

        // Tick 2 is the next eligible tick. The trade starts on this tick.
        on_tick(tick());
        await flush(20);
        expect(buys()).toHaveLength(1);
        expect(proposals().map(item => item.contract_type)).toEqual(['CALL']);
        let state = latest(snapshots) as unknown as {
            ticks: Record<string, number>;
            telemetry: Record<string, number | null>;
        };
        expect(state.ticks).toMatchObject({ received: 2, skipped_speed: 1, evaluated: 1, bought: 1, last_evaluated_tick: 2 });
        expect(typeof state.telemetry.internal_ms).toBe('number');
        expect(typeof state.telemetry.proposal_ms).toBe('number');
        expect(typeof state.telemetry.buy_ack_ms).toBe('number');
        expect(typeof state.telemetry.total_ms).toBe('number');

        // Tick 3 is skipped again; tick 4 is evaluated and buys the second trade.
        on_tick(tick());
        await flush(12);
        expect(buys()).toHaveLength(1);
        on_tick(tick());
        await flush(20);
        expect(buys()).toHaveLength(2);
        state = latest(snapshots) as unknown as typeof state;
        expect(state.ticks).toMatchObject({ received: 4, skipped_speed: 2, evaluated: 2, bought: 2, last_evaluated_tick: 4 });
    });

    it('2 Ticks mode skips exactly two ticks, then evaluates the third tick', async () => {
        const { on_tick, snapshots } = await start_engine({
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: false,
            speed_mode: '2',
            max_concurrent: '6',
        });
        on_tick(tick());
        on_tick(tick());
        await flush(12);
        expect(proposals()).toHaveLength(0);
        expect(latest(snapshots).ticks).toMatchObject({ received: 2, skipped_speed: 2, evaluated: 0 });

        on_tick(tick());
        await flush(20);
        expect(buys()).toHaveLength(1);
        expect(latest(snapshots).ticks).toMatchObject({
            received: 3,
            skipped_speed: 2,
            evaluated: 1,
            bought: 1,
            last_evaluated_tick: 3,
        });

        on_tick(tick());
        on_tick(tick());
        await flush(12);
        expect(buys()).toHaveLength(1);
        on_tick(tick());
        await flush(20);
        expect(buys()).toHaveLength(2);
        expect(latest(snapshots).ticks).toMatchObject({
            received: 6,
            skipped_speed: 4,
            evaluated: 2,
            bought: 2,
            last_evaluated_tick: 6,
        });
    });

    it('3 Ticks mode skips exactly three ticks, then evaluates the fourth tick', async () => {
        const { on_tick, snapshots } = await start_engine({
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: false,
            speed_mode: '3',
            max_concurrent: '6',
        });
        on_tick(tick());
        on_tick(tick());
        on_tick(tick());
        await flush(12);
        expect(proposals()).toHaveLength(0);
        expect(latest(snapshots).ticks).toMatchObject({ received: 3, skipped_speed: 3, evaluated: 0 });

        on_tick(tick());
        await flush(20);
        expect(buys()).toHaveLength(1);
        expect(latest(snapshots).ticks).toMatchObject({
            received: 4,
            skipped_speed: 3,
            evaluated: 1,
            bought: 1,
            last_evaluated_tick: 4,
        });

        on_tick(tick());
        on_tick(tick());
        on_tick(tick());
        await flush(12);
        expect(buys()).toHaveLength(1);
        on_tick(tick());
        await flush(20);
        expect(buys()).toHaveLength(2);
        expect(latest(snapshots).ticks).toMatchObject({
            received: 8,
            skipped_speed: 6,
            evaluated: 2,
            bought: 2,
            last_evaluated_tick: 8,
        });
    });

    it('switching execution speed while running applies from the next tick without a restart', async () => {
        const { on_tick, snapshots, engine } = await start_engine({
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: false,
            speed_mode: '3',
            max_concurrent: '6',
        });
        on_tick(tick());
        on_tick(tick());
        await flush(12);
        expect(proposals()).toHaveLength(0);

        // Switch to the fastest mode. The next tick starts a 1 Tick cycle.
        engine.setExecutionSpeed('1');
        on_tick(tick());
        await flush(12);
        expect(proposals()).toHaveLength(0);
        on_tick(tick());
        await flush(20);
        expect(buys()).toHaveLength(1);
        expect(latest(snapshots).ticks).toMatchObject({
            received: 4,
            skipped_speed: 3,
            evaluated: 1,
            bought: 1,
            last_evaluated_tick: 4,
        });

        // Switch to 3 Ticks while running. Three ticks are skipped again.
        engine.setExecutionSpeed('3');
        on_tick(tick());
        on_tick(tick());
        on_tick(tick());
        await flush(12);
        expect(buys()).toHaveLength(1);
        on_tick(tick());
        await flush(20);
        expect(buys()).toHaveLength(2);
        const state = latest(snapshots);
        expect(state.ticks).toMatchObject({
            received: 8,
            skipped_speed: 6,
            evaluated: 2,
            bought: 2,
            last_evaluated_tick: 8,
        });
        expect(state.feed.some(item => /Execution speed changed to 3 Tick/.test(item.text))).toBe(true);
    });

    it('reports skipped opportunities when the concurrency limit is full and buys again when a slot is free', async () => {
        const { on_tick, snapshots } = await start_engine({ strategy: 'independent', contract_a: 'CALL', martingale_enabled: false, max_concurrent: '1' });
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        const first_id = buy_contract_ids()[0];

        eval_tick(on_tick);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        expect(latest(snapshots).ticks.skipped_overload).toBe(2);
        expect(latest(snapshots).feed.some(item => /concurrency limit is full/.test(item.text))).toBe(true);

        await settle(first_id, false);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(2);
        expect(latest(snapshots).stats.recovery_step).toBe(0);
        expect(latest(snapshots).stats.total_trades).toBe(2);
    });

    it('buys both directions together and applies recovery to both legs after a combined loss', async () => {
        const { on_tick, snapshots } = await start_engine({
            strategy: 'both',
            both_relation: 'together',
            contract_a: 'DIGITOVER',
            prediction_a: '2',
            contract_b: 'DIGITUNDER',
            prediction_b: '8',
            max_concurrent: '4',
        });
        eval_tick(on_tick);
        await flush(24);
        expect(proposals().map(item => [item.contract_type, item.barrier, item.amount])).toEqual([
            ['DIGITOVER', '2', 1],
            ['DIGITUNDER', '8', 1],
        ]);
        expect(buys()).toHaveLength(2);
        const [first_id, second_id] = buy_contract_ids();
        await settle(first_id, true);
        await settle(second_id, false);
        expect(latest(snapshots).stats.recovery_step).toBe(1);
        expect(latest(snapshots).stats.consecutive_losses).toBe(1);

        eval_tick(on_tick);
        await flush(24);
        expect(proposals().slice(2).map(item => [item.contract_type, item.amount])).toEqual([
            ['DIGITOVER', 2],
            ['DIGITUNDER', 2],
        ]);
    });

    it('handles a partial fill honestly: one contract is monitored and the feed reports it is not a hedge', async () => {
        mock_fail_buy.add('DIGITUNDER');
        const { on_tick, snapshots } = await start_engine({
            strategy: 'both',
            both_relation: 'together',
            max_concurrent: '4',
        });
        eval_tick(on_tick);
        await flush(24);
        expect(proposals()).toHaveLength(2);
        expect(buys()).toHaveLength(2);
        const last = latest(snapshots);
        expect(last.stats.total_trades).toBe(1);
        expect(last.cards).toHaveLength(1);
        expect(last.cards[0].contract_type).toBe('DIGITOVER');
        expect(last.feed.some(item => /Partial execution/.test(item.text))).toBe(true);
        expect(last.feed.some(item => /not a hedged pair/.test(item.text))).toBe(true);
    });

    it('stops at the maximum recovery step and opens no more trades', async () => {
        const { on_tick, snapshots, engine } = await start_engine({ max_recovery_steps: '1', stop_after_max_steps: true });
        eval_tick(on_tick);
        await flush(20);
        await settle(buy_contract_ids()[0], false); // step 1
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(2);
        await settle(buy_contract_ids()[1], false); // step 2 > max 1 -> stop
        expect(latest(snapshots).phase).toBe('stopped');
        expect(latest(snapshots).reason).toMatch(/Maximum recovery steps/);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(2);
        expect(engine.isRunning()).toBe(false);
    });

    it('stops new trades at the session stop loss but keeps an open contract monitored to settlement', async () => {
        const { on_tick, snapshots, engine } = await start_engine({ stop_loss: '1', max_concurrent: '2' });
        eval_tick(on_tick);
        await flush(20);
        await settle(buy_contract_ids()[0], false);
        expect(latest(snapshots).phase).toBe('stopped');
        expect(latest(snapshots).reason).toMatch(/Session stop loss/);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        expect(engine.isRunning()).toBe(false);
    });

    it('stops at the session take profit with the exact status and fires one celebration with the real profit', async () => {
        const { on_tick, snapshots, engine, take_profits } = await start_engine({
            take_profit: '0.9',
            strategy: 'independent',
            contract_a: 'CALL',
        });
        eval_tick(on_tick);
        await flush(20);
        await settle(buy_contract_ids()[0], true);
        const state = latest(snapshots);
        expect(state.phase).toBe('stopped');
        expect(state.status_text).toBe('STOPPED – TAKE PROFIT REACHED');
        expect(state.reason).toMatch(/Session take profit reached/);
        expect(state.stats.session_pnl).toBe(0.9);
        expect(take_profits).toEqual([{ profit: 0.9, target: 0.9, currency: 'USD' }]);
        expect(engine.isRunning()).toBe(false);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        expect(take_profits).toHaveLength(1);
    });

    it('take profit stops new trades at once but waits for open contracts to settle before the final celebration', async () => {
        const { on_tick, snapshots, engine, take_profits } = await start_engine({
            take_profit: '0.9',
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: false,
            max_concurrent: '2',
        });
        eval_tick(on_tick);
        await flush(20);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(2);
        const [first, second] = buy_contract_ids();

        await settle(first, true);
        // Target is reached. The second contract is still open and stays monitored.
        expect(latest(snapshots).phase).toBe('stopping');
        expect(take_profits).toHaveLength(0);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(2);

        await settle(second, true);
        const state = latest(snapshots);
        expect(state.phase).toBe('stopped');
        expect(state.status_text).toBe('STOPPED – TAKE PROFIT REACHED');
        expect(state.stats.session_pnl).toBe(1.8);
        expect(take_profits).toEqual([{ profit: 1.8, target: 0.9, currency: 'USD' }]);
        expect(engine.isRunning()).toBe(false);
    });

    it('STOP keeps an open contract monitored, then finishes after settlement with no new purchase', async () => {
        const { on_tick, snapshots, engine } = await start_engine({ strategy: 'independent', contract_a: 'CALL' });
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        engine.stop();
        expect(latest(snapshots).phase).toBe('stopping');
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        await settle(buy_contract_ids()[0], true);
        expect(latest(snapshots).phase).toBe('stopped');
        expect(latest(snapshots).cards[0].status).toBe('won');
        expect(latest(snapshots).stats.session_pnl).toBe(0.9);
    });

    it('EMERGENCY HALT blocks purchases but still records the real settlement of open contracts', async () => {
        const { on_tick, snapshots, engine } = await start_engine({ strategy: 'independent', contract_a: 'CALL' });
        eval_tick(on_tick);
        await flush(20);
        engine.emergencyHalt();
        expect(latest(snapshots).phase).toBe('stopped');
        expect(latest(snapshots).reason).toMatch(/Emergency halt/);
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        await settle(buy_contract_ids()[0], true);
        expect(latest(snapshots).cards[0].status).toBe('won');
        expect(latest(snapshots).stats.session_pnl).toBe(0.9);
    });

    it('CLEAR HISTORY resets displayed statistics but keeps an open contract card monitored', async () => {
        const { on_tick, snapshots, engine } = await start_engine({ strategy: 'independent', contract_a: 'CALL' });
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        const contract_id = buy_contract_ids()[0];

        engine.clearHistory('session');
        let state = latest(snapshots) as unknown as { cards: Array<Record<string, unknown>>; active_contracts: number; stats: Record<string, number>; feed: Array<{ text: string }> };
        expect(state.cards).toHaveLength(1);
        expect(state.cards[0].status).toBe('open');
        expect(state.cards[0].contract_id).toBe(contract_id);
        expect(state.stats.total_trades).toBe(0);
        expect(state.stats.session_pnl).toBe(0);
        expect(state.active_contracts).toBe(1);
        expect(state.feed[0].text).toMatch(/cleared/i);
        expect(state.feed[0].text).toMatch(/not deleted/);

        await settle(contract_id, true);
        state = latest(snapshots) as unknown as typeof state;
        expect(state.cards).toHaveLength(1);
        expect(state.cards[0].status).toBe('won');
        expect(state.stats.settled_trades).toBe(1);
        expect(state.stats.session_pnl).toBe(0.9);
        expect(state.active_contracts).toBe(0);
    });

    it('a new session keeps an open contract from a previous session monitored and counts its settlement', async () => {
        const { on_tick, snapshots, engine } = await start_engine({
            strategy: 'independent',
            contract_a: 'CALL',
            martingale_enabled: false,
            max_concurrent: '1',
        });
        eval_tick(on_tick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        const contract_id = buy_contract_ids()[0];
        engine.emergencyHalt();
        expect(latest(snapshots).phase).toBe('stopped');

        await engine.start();
        let state = latest(snapshots) as unknown as { cards: Array<Record<string, unknown>>; active_contracts: number };
        expect(state.cards).toHaveLength(1);
        expect(state.cards[0].status).toBe('open');
        expect(state.active_contracts).toBe(1);

        // The single concurrency slot is still used by the open contract.
        eval_tick(mock_tick_handlers.current!.onTick);
        await flush(20);
        expect(buys()).toHaveLength(1);
        expect(latest(snapshots).ticks.skipped_overload).toBe(1);

        await settle(contract_id, true);
        state = latest(snapshots) as unknown as { cards: Array<Record<string, unknown>>; active_contracts: number };
        expect(state.cards[0].status).toBe('won');
        expect(latest(snapshots).stats.settled_trades).toBe(1);
        expect(latest(snapshots).stats.session_pnl).toBe(0.9);
        expect(state.active_contracts).toBe(0);
    });

    it('CLEAR RECENT TRANSACTIONS removes completed cards and stats, keeps open contracts and the Martingale step, and leaves the bot running', async () => {
        const { on_tick, snapshots, engine } = await start_engine({ strategy: 'recovery', max_concurrent: '3' });
        eval_tick(on_tick);
        await flush(20);
        await settle(buy_contract_ids()[0], false);
        expect(latest(snapshots).stats.recovery_step).toBe(1);

        eval_tick(on_tick);
        await flush(20);
        expect(proposals()[1]).toMatchObject({ contract_type: 'DIGITUNDER', amount: 2 });
        const open_id = buy_contract_ids()[1];

        engine.clearRecentTransactions();
        let state = latest(snapshots) as unknown as {
            phase: string;
            cards: Array<Record<string, unknown>>;
            active_contracts: number;
            stats: Record<string, number>;
            feed: Array<{ text: string }>;
            martingale: Record<string, unknown>;
        };
        expect(state.phase).toBe('running');
        expect(engine.isRunning()).toBe(true);
        expect(state.cards).toHaveLength(1);
        expect(state.cards[0]).toMatchObject({ status: 'open', contract_id: open_id, stake: 2 });
        expect(state.active_contracts).toBe(1);
        expect(state.stats.total_trades).toBe(0);
        expect(state.stats.session_pnl).toBe(0);
        expect(state.stats.recovery_step).toBe(1);
        expect(state.stats.consecutive_losses).toBe(1);
        expect(state.martingale).toMatchObject({ step: 1, current_stake: 2, next_recovery_stake: 4 });
        expect(state.feed[0].text).toMatch(/Recent transactions cleared/);
        expect(state.feed[0].text).toMatch(/not deleted/);
        expect(window.localStorage.getItem('davies-speed-bot-recent-v1')).toBeNull();

        await settle(open_id, true);
        state = latest(snapshots) as unknown as typeof state;
        expect(state.cards).toHaveLength(1);
        expect(state.cards[0]).toMatchObject({ status: 'won', contract_id: open_id });
        expect(state.stats.recovery_step).toBe(0);
        const stored = JSON.parse(window.localStorage.getItem('davies-speed-bot-recent-v1') || '{}') as {
            trades?: Array<{ contract_id: number }>;
        };
        expect(stored.trades?.map(trade => trade.contract_id)).toEqual([open_id]);

        eval_tick(on_tick);
        await flush(20);
        expect(proposals()[2]).toMatchObject({ contract_type: 'DIGITOVER', amount: 1 });
    });

    it('stores recent transactions locally and reloads them into a new engine until they are cleared', async () => {
        const { on_tick } = await start_engine({ strategy: 'independent', contract_a: 'CALL', martingale_enabled: false });
        eval_tick(on_tick);
        await flush(20);
        const contract_id = buy_contract_ids()[0];
        await settle(contract_id, false);

        const snapshots: Array<Record<string, unknown>> = [];
        const engine = new SpeedBotEngine(
            make_settings({ strategy: 'independent', contract_a: 'CALL', martingale_enabled: false }),
            account,
            { onUpdate: snapshot => snapshots.push(snapshot as unknown as Record<string, unknown>) },
            catalog
        );
        await engine.start();
        let state = latest(snapshots);
        expect(state.cards.some(card => card.contract_id === contract_id && card.status === 'lost')).toBe(true);

        engine.clearRecentTransactions();
        state = latest(snapshots);
        expect(state.cards).toHaveLength(0);
        expect(window.localStorage.getItem('davies-speed-bot-recent-v1')).toBeNull();
        engine.dispose();
    });

    it('sends HIGHER/LOWER barriers and selected_tick for tick contracts', async () => {
        const barrier_catalog = buildSpeedCatalog([
            { contract_type: 'CALL', contract_category: 'callput', barrier_category: 'euro_non_atm', contract_display: 'Higher', min_duration: '5t', max_duration: '10t' },
            { contract_type: 'TICKHIGH', contract_category: 'highlowticks', contract_display: 'High Tick', min_duration: '1t', max_duration: '5t' },
        ]);
        const snapshots: Array<Record<string, unknown>> = [];
        const engine = new SpeedBotEngine(
            make_settings({ strategy: 'independent', contract_a: 'HIGHER', barrier_a: '+0.10', contract_b: 'TICKHIGH', prediction_b: '4', max_concurrent: '4' }),
            account,
            { onUpdate: snapshot => snapshots.push(snapshot as unknown as Record<string, unknown>) },
            barrier_catalog
        );
        await engine.start();
        const on_tick = mock_tick_handlers.current!.onTick;
        eval_tick(on_tick);
        await flush(20);
        expect(proposals()[0]).toMatchObject({ contract_type: 'HIGHER', barrier: '+0.10', duration: 5, duration_unit: 't' });

        // Select the tick contract by making a new engine with the same catalog.
        const tick_engine = new SpeedBotEngine(
            make_settings({ strategy: 'independent', contract_a: 'TICKHIGH', prediction_a: '4', duration: '3', max_concurrent: '4' }),
            account,
            { onUpdate: () => undefined },
            barrier_catalog
        );
        await tick_engine.start();
        eval_tick(mock_tick_handlers.current!.onTick);
        await flush(20);
        expect(proposals()[1]).toMatchObject({ contract_type: 'TICKHIGH', selected_tick: 4, duration: 3, duration_unit: 't' });
    });
});
