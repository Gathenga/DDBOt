import { api_base } from '@/external/bot-skeleton';
import { FakeDerivServer, sleep, waitFor } from '../../pages/analysis-centre/__fixtures__/fake-deriv-server';
import {
    NexusExecutionEngine,
    extractDigit,
    SIGNAL_TTL_MS,
    summariseLatency,
    type TNexusEngineDeps,
    type TNexusExecutionConfig,
    type TNexusStrategyInput,
} from '../nexus-execution';

jest.mock('@/external/bot-skeleton', () => ({
    api_base: { api: null, account_info: { currency: 'USD' }, active_symbols: [], pip_sizes: {} },
}));

jest.mock('@/components/trade-celebration', () => ({
    notifyContractSettled: jest.fn(),
}));

const mock_api_base = api_base as unknown as { api: unknown; account_info: { currency: string } };

const strategy = (overrides: Partial<TNexusStrategyInput> = {}): TNexusStrategyInput => ({
    id: 'str_nexusa_1',
    name: 'Nexus Even test',
    market: 'R_100',
    contract_type: 'DIGITEVEN',
    entry_conditions: { kind: 'every_tick' },
    exit_conditions: { duration_ticks: 1 },
    barrier: null,
    stake_config: { initial_stake: 1, max_stake: 4 },
    recovery_rules: { enabled: false, multiplier: 2, max_steps: 0 },
    risk_limits: {},
    status: 'approved',
    version: '1.0.0',
    ...overrides,
});

const config = (overrides: Partial<TNexusExecutionConfig> = {}): TNexusExecutionConfig => ({
    strategy: strategy(),
    account: { loginid: 'VRTC1', currency: 'USD', balance: 1000, is_demo: true, real_authorized: false },
    symbol: 'R_100',
    contract_type: 'DIGITEVEN',
    pip_size: 0.01,
    initial_stake: 1,
    max_stake: 4,
    take_profit: 1000,
    stop_loss: 1000,
    max_consecutive_losses: 20,
    max_trades: 20,
    max_open_contracts: 1,
    max_daily_loss: 1000,
    execution_mode: 'standard',
    allow_recovery: false,
    today_pnl: 0,
    ...overrides,
});

let fake: FakeDerivServer | null = null;
let engine: NexusExecutionEngine | null = null;
let deps: {
    authorizeTrade: jest.Mock;
    recordTrade: jest.Mock;
    recordRiskEvent: jest.Mock;
};

const setup = (server_options: ConstructorParameters<typeof FakeDerivServer>[0] = {}) => {
    fake = new FakeDerivServer({ proposal_latency_ms: 4, buy_latency_ms: 6, ...server_options });
    mock_api_base.api = fake.api;
    deps = {
        authorizeTrade: jest.fn(async () => ({ authorized: true, checks: [{ code: 'DERIV_AUTH', ok: true, message: 'verified' }] })),
        recordTrade: jest.fn(async () => ({ trade: {}, idempotent: false })),
        recordRiskEvent: jest.fn(async () => ({ recorded: true })),
    };
    engine = new NexusExecutionEngine({
        authorizeTrade: deps.authorizeTrade as unknown as TNexusEngineDeps['authorizeTrade'],
        recordTrade: deps.recordTrade as unknown as TNexusEngineDeps['recordTrade'],
        recordRiskEvent: deps.recordRiskEvent as unknown as TNexusEngineDeps['recordRiskEvent'],
    });
    return { fake, engine, deps };
};

afterEach(async () => {
    if (engine) {
        engine.stop('test cleanup');
        for (let index = 0; index < 80; index += 1) {
            const status = engine.getSnapshot().status;
            if (status === 'idle' || status === 'stopped' || status === 'error') break;
            fake?.settleAll('lost');
            await sleep(8);
        }
        engine.reset();
        engine = null;
    }
    fake?.settleAll('lost');
    await sleep(10);
    mock_api_base.api = null;
    fake = null;
});

describe('NEXUS execution engine safety and modes', () => {
    it('validates strategy approval, real authorization and market/contract consistency before start', () => {
        const { engine: en } = setup();
        expect(en.start(config({ strategy: strategy({ status: 'candidate' }) })).ok).toBe(false);
        expect(en.start(config({ account: { loginid: 'CR1', currency: 'USD', balance: 100, is_demo: false, real_authorized: false } })).ok).toBe(false);
        expect(en.start(config({ symbol: 'R_75' })).ok).toBe(false);
        expect(en.start(config({ initial_stake: 5, max_stake: 4 })).ok).toBe(false);
        const started = en.start(config());
        expect(started.ok).toBe(true);
        en.stop();
        expect(en.getSnapshot().status).toBe('stopped');
    });

    it('keeps utility helpers exact for pip-based last digits and latency percentiles', () => {
        expect(extractDigit(100.07, 0.01)).toBe(7);
        expect(extractDigit(1234.5, 0.01)).toBe(0);
        const summary = summariseLatency([10, 20, 30, 40, 50]);
        expect(summary).toEqual({ samples: 5, average_ms: 30, median_ms: 30, p95_ms: 48 });
        expect(summariseLatency([])).toEqual({ samples: 0, average_ms: null, median_ms: null, p95_ms: null });
    });

    it('STANDARD waits for settlement before the next purchase and records real settlement P/L', async () => {
        const { fake: server, engine: en, deps: d } = setup();
        expect(en.start(config({ execution_mode: 'standard', max_open_contracts: 3 })).ok).toBe(true);

        server.emitTick(1);
        await waitFor(() => en.getSnapshot().open_contracts.length === 1, 1500, 'first contract open');
        expect(server.buy_requests).toBe(1);
        expect(d.authorizeTrade).toHaveBeenCalledWith(
            expect.objectContaining({ account_id: 'VRTC1', currency: 'USD', symbol: 'R_100', contract_type: 'DIGITEVEN', stake: 1, execution_mode: 'standard' }),
            'VRTC1'
        );

        server.emitTick(2);
        server.emitTick(3);
        await sleep(50);
        expect(server.buy_requests).toBe(1);
        expect(en.getSnapshot().missed_ticks).toBeGreaterThanOrEqual(1);

        server.settle(5001, 'won');
        await waitFor(() => en.getSnapshot().wins === 1 && en.getSnapshot().open_contracts.length === 0, 1500, 'first settlement');
        expect(en.getSnapshot().realized_pnl).toBeCloseTo(0.95, 2);
        expect(en.getSnapshot().balance).toBeCloseTo(1000.95, 2);

        server.emitTick(4);
        await waitFor(() => en.getSnapshot().open_contracts.length === 1 && server.contracts.has(5002), 1500, 'second contract open');
        server.settle(5002, 'lost');
        await waitFor(() => en.getSnapshot().losses === 1 && en.getSnapshot().open_contracts.length === 0, 1500, 'second settlement');
        expect(en.getSnapshot().realized_pnl).toBeCloseTo(-0.05, 2);
        expect(en.getSnapshot().trades).toBe(2);

        const snapshot = en.getSnapshot();
        expect(snapshot.telemetry_log).toHaveLength(2);
        expect(snapshot.latency_summary.signal_to_purchase_ms.samples).toBeGreaterThanOrEqual(2);
        expect(snapshot.latency_summary.total_execution_ms.average_ms).not.toBeNull();
        expect(snapshot.latency_summary.total_execution_ms.p95_ms).not.toBeNull();
        const row = snapshot.telemetry_log.find(item => item.contract_id === 5001);
        expect(row).toMatchObject({ outcome: 'settled', tick_epoch: 1, stake: 1 });
        expect(row?.contract_settled_at).not.toBeNull();
        expect(row?.proposal_response_ms).toBeGreaterThanOrEqual(0);
        expect(row?.buy_ack_ms).toBeGreaterThanOrEqual(0);
        expect(d.recordTrade).toHaveBeenCalledWith(expect.objectContaining({ contract_id: 5001, status: 'open', stake: 1, currency: 'USD' }), 'VRTC1');
        expect(d.recordTrade).toHaveBeenCalledWith(expect.objectContaining({ contract_id: 5001, status: 'settled', profit: 0.95, payout: 1.95 }), 'VRTC1');

        en.stop();
        await waitFor(() => en.getSnapshot().status === 'stopped', 800, 'stopped');
    });

    it('FAST skips exactly one tick after an eligible purchase tick', async () => {
        const { fake: server, engine: en } = setup();
        expect(en.start(config({ execution_mode: 'fast', max_open_contracts: 3 })).ok).toBe(true);

        server.emitTick(10);
        await waitFor(() => en.getSnapshot().open_contracts.length === 1, 1500, 'first fast contract');
        server.settle(5001, 'won');
        await waitFor(() => en.getSnapshot().wins === 1 && en.getSnapshot().open_contracts.length === 0, 1200, 'first fast settlement');

        server.emitTick(11);
        await sleep(60);
        expect(server.buy_requests).toBe(1);
        expect(en.getSnapshot().skipped_ticks).toBe(1);

        server.emitTick(12);
        await waitFor(() => server.contracts.has(5002), 1500, 'second fast contract');
        server.settle(5002, 'lost');
        await waitFor(() => en.getSnapshot().losses === 1, 1200, 'second fast settlement');

        expect(en.getSnapshot().trades).toBe(2);
        const log = en.getSnapshot().telemetry_log;
        expect(log.map(item => item.tick_epoch)).toEqual([12, 10]);

        en.stop();
        await waitFor(() => en.getSnapshot().status === 'stopped', 800, 'stopped');
    });

    it('SUPER processes every eligible tick concurrently up to the limit and settles contracts independently', async () => {
        const { fake: server, engine: en } = setup({ buy_latency_ms: 18 });
        expect(en.start(config({ execution_mode: 'super', max_open_contracts: 2, max_trades: 20 })).ok).toBe(true);

        server.emitTick(1);
        await sleep(4);
        server.emitTick(2);
        await sleep(4);
        server.emitTick(3);
        await waitFor(() => en.getSnapshot().open_contracts.length === 2, 2500, 'two concurrent contracts');
        await waitFor(() => en.getSnapshot().skipped_ticks >= 1, 1000, 'concurrency skip recorded');
        expect(server.buy_requests).toBe(2);
        expect(en.getSnapshot().open_contracts.map(item => item.contract_id).sort()).toEqual([5001, 5002]);

        // Settle out of order. Each contract is tracked by its own contract id.
        server.settle(5002, 'lost');
        server.settle(5001, 'won');
        await waitFor(() => en.getSnapshot().open_contracts.length === 0 && en.getSnapshot().wins === 1 && en.getSnapshot().losses === 1, 2000, 'independent settlements');
        expect(en.getSnapshot().realized_pnl).toBeCloseTo(-0.05, 2);

        // A duplicate tick event never creates another purchase.
        server.emitTick(3);
        await waitFor(() => en.getSnapshot().duplicate_ticks_blocked >= 1, 800, 'duplicate block');
        expect(server.buy_requests).toBe(2);

        // A new eligible tick buys again while another contract can be open.
        server.emitTick(4);
        await waitFor(() => en.getSnapshot().open_contracts.length === 1, 1500, 'third contract');
        server.emitTick(4);
        await sleep(40);
        expect(server.buy_requests).toBe(3);
        expect(new Set(server.contracts.keys()).size).toBe(3);
        expect(en.getSnapshot().trades).toBe(3);

        en.stop();
        server.settleAll('lost');
        await waitFor(() => en.getSnapshot().status === 'stopped', 1500, 'stopped after open settles');
    });

    it('does not buy when the backend denies authorization and records the risk event', async () => {
        const { fake: server, engine: en, deps: d } = setup();
        d.authorizeTrade.mockResolvedValue({ authorized: false, error: 'Maximum daily loss reached.', code: 'MAX_DAILY_LOSS' });
        expect(en.start(config()).ok).toBe(true);
        server.emitTick(1);
        await waitFor(() => en.getSnapshot().rejected_purchases === 1, 1800, 'rejection recorded');
        expect(server.buy_requests).toBe(0);
        expect(en.getSnapshot().last_error).toContain('Maximum daily loss');
        expect(d.recordRiskEvent).toHaveBeenCalledWith('purchase_rejected', expect.objectContaining({ code: 'MAX_DAILY_LOSS' }), 'VRTC1');
        const row = en.getSnapshot().telemetry_log[0];
        expect(row.outcome).toBe('rejected');
        expect(row.reject_reason).toBe('MAX_DAILY_LOSS');
        expect(server.contracts.size).toBe(0);
    });

    it('rejects a stale signal instead of buying after the authorization delay', async () => {
        const { fake: server, engine: en, deps: d } = setup();
        d.authorizeTrade.mockImplementation(async () => {
            await sleep(SIGNAL_TTL_MS + 120);
            return { authorized: true, checks: [] };
        });
        expect(en.start(config()).ok).toBe(true);
        server.emitTick(1);
        await waitFor(() => en.getSnapshot().rejected_purchases === 1, 2500, 'stale rejection');
        expect(server.buy_requests).toBe(0);
        expect(en.getSnapshot().stale_signals).toBe(1);
        expect(en.getSnapshot().last_error).toMatch(/expired/i);
    });

    it('PAUSE blocks new entries, RESUME continues, and EMERGENCY STOP blocks buys but settles open contracts', async () => {
        const { fake: server, engine: en } = setup();
        expect(en.start(config({ execution_mode: 'super', max_open_contracts: 3 })).ok).toBe(true);

        server.emitTick(1);
        await waitFor(() => en.getSnapshot().open_contracts.length === 1, 1500, 'open contract');
        en.pause();
        expect(en.getSnapshot().status).toBe('paused');
        server.emitTick(2);
        await sleep(50);
        expect(server.buy_requests).toBe(1);
        en.resume();
        expect(en.getSnapshot().status).toBe('running');
        server.emitTick(3);
        await waitFor(() => server.contracts.has(5002), 1500, 'buy after resume');

        en.stop();
        expect(en.getSnapshot().status).toBe('stopping');
        server.emitTick(4);
        server.emitTick(5);
        await sleep(60);
        expect(server.buy_requests).toBe(2);
        expect(en.getSnapshot().stop_reason).toMatch(/Emergency STOP/);

        server.settle(5001, 'won');
        server.settle(5002, 'lost');
        await waitFor(() => en.getSnapshot().status === 'stopped', 1800, 'stopped after both settle');
        expect(en.getSnapshot().open_contracts).toHaveLength(0);
        expect(en.getSnapshot().trades).toBe(2);
    });

    it('only raises the stake after a loss when the strategy and the operator both allow recovery', async () => {
        const { fake: server, engine: en, deps: d } = setup({ buy_latency_ms: 4 });
        const recovery_strategy = strategy({
            entry_conditions: { kind: 'every_tick' },
            recovery_rules: { enabled: true, multiplier: 2, max_steps: 2 },
            stake_config: { initial_stake: 1, max_stake: 3 },
        });
        expect(
            en.start(
                config({
                    strategy: recovery_strategy,
                    execution_mode: 'super',
                    max_open_contracts: 3,
                    allow_recovery: true,
                    initial_stake: 1,
                    max_stake: 3,
                })
            ).ok
        ).toBe(true);

        server.emitTick(1);
        await waitFor(() => en.getSnapshot().open_contracts.length === 1, 1200, 'first open');
        server.settle(5001, 'lost');
        await waitFor(() => en.getSnapshot().losses === 1 && en.getSnapshot().open_contracts.length === 0, 1200, 'first loss');
        expect(en.getSnapshot().current_stake).toBe(2);

        server.emitTick(2);
        await waitFor(() => server.contracts.has(5002), 1200, 'second open');
        const open_calls = d.recordTrade.mock.calls.filter(call => (call[0] as { status?: string }).status === 'open');
        expect(open_calls[0][0].stake).toBe(1);
        expect(open_calls[1][0].stake).toBe(2);
        server.settle(5002, 'lost');
        await waitFor(() => en.getSnapshot().losses === 2 && en.getSnapshot().open_contracts.length === 0, 1200, 'second loss');
        expect(en.getSnapshot().current_stake).toBe(3);
    });

    it('records a waiting decision when a tick does not qualify and never buys', async () => {
        const { fake: server, engine: en } = setup();
        const waiting = strategy({ contract_type: 'DIGITOVER', barrier: 8, entry_conditions: { kind: 'digit_over', barrier: 8 } });
        expect(en.start(config({ strategy: waiting, contract_type: 'DIGITOVER', autonomous: true })).ok).toBe(true);

        server.emitTick(1, 100.03);
        await waitFor(() => en.getSnapshot().decision.includes('does not qualify'), 1000, 'waiting decision');
        expect(server.buy_requests).toBe(0);
        expect(en.getSnapshot().decision).toMatch(/No trade is justified/);

        server.emitTick(2, 100.09);
        await waitFor(() => en.getSnapshot().open_contracts.length === 1, 1500, 'qualified trade');
        expect(server.buy_requests).toBe(1);

        en.stop();
        server.settleAll('lost');
        await waitFor(() => en.getSnapshot().status === 'stopped', 1500, 'stopped');
    });

    it('enforces the session exposure limit and sends the extra limits to the backend', async () => {
        const { fake: server, engine: en, deps: d } = setup({ buy_latency_ms: 4 });
        expect(
            en.start(
                config({
                    execution_mode: 'super',
                    max_open_contracts: 3,
                    autonomous: true,
                    max_exposure: 1,
                    max_balance_percent: 2,
                    max_trades: 7,
                    max_consecutive_losses: 4,
                })
            ).ok
        ).toBe(true);

        server.emitTick(1);
        await waitFor(() => en.getSnapshot().open_contracts.length === 1, 1500, 'first open');
        expect(d.authorizeTrade).toHaveBeenCalledWith(
            expect.objectContaining({ autonomous: true, max_exposure: 1, max_balance_percent: 2, max_trades: 7, max_consecutive_losses: 4, trades_done: 0 }),
            'VRTC1'
        );
        expect(en.getSnapshot().autonomous).toBe(true);

        server.emitTick(2);
        await waitFor(() => en.getSnapshot().skipped_ticks >= 1, 1000, 'exposure blocks second');
        expect(server.buy_requests).toBe(1);
        expect(en.getSnapshot().decision).toMatch(/exposure limit/i);

        en.stop();
        server.settleAll('lost');
        await waitFor(() => en.getSnapshot().status === 'stopped', 1500, 'stopped');
    });
});
