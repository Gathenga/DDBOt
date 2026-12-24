import {
    endKforceExclusive,
    getKforceBridgeSnapshot,
    interceptBotBuilderPurchase,
    isKforceExclusive,
    resetKforceBridgeForTests,
} from '../kforce-bridge';
import type { TKforceBuilderHandle } from '../kforce-builder';
import {
    KforceEngine,
    sanitiseKforceSettings,
    summariseKforceLatency,
    type TKforceEngineDeps,
    type TKforceProposalPrep,
} from '../kforce-engine';
import type { TKforceReconcileMatch, TKforceReconcileQuery } from '../kforce-reconcile';
import {
    DEFAULT_KFORCE_SETTINGS,
    type TKforceAccount,
    type TKforceBuilderStatus,
    type TKforceBuilderStrategy,
    type TKforceSettings,
} from '../kforce-types';
import type { TKforceContractEvent } from '../kforce-watch';

const STRATEGY: TKforceBuilderStrategy = {
    ready: true,
    workspace_ready: true,
    error: null,
    name: 'K-FORCE test strategy',
    symbol: 'R_100',
    market: 'synthetic_index',
    submarket: 'random_index',
    trade_type_category: 'digits',
    trade_type: 'evenodd',
    direction: 'both',
    currency: 'USD',
    stake: 1,
    duration: 5,
    duration_unit: 't',
    prediction: 2,
    purchase_contract_types: ['DIGITEVEN', 'DIGITODD'],
    purchase_block_count: 2,
    live_trade_options: true,
};

const flush = async (rounds = 4) => {
    for (let i = 0; i < rounds; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise(resolve => setTimeout(resolve, 0));
    }
};

const proposal = (id: string) => ({ ok: true as const, proposal: { id, ask_price: 1, payout: 8.93 } });

type TQuoteOk = { ok: true; proposal: { id: string; ask_price: number; payout: number } };
type TPurchaseOk = {
    ok: true;
    purchase: { contract_id: number; transaction_id: number; buy_price: number; payout: number; longcode: string };
};
type TReject = { ok: false; error: string; error_code: string; error_source: string };

type TFakeBuilder = {
    running: boolean;
    mounted: boolean;
    engine_ready: boolean;
    strategy: TKforceBuilderStrategy;
    startAnalysis: jest.Mock<Promise<{ ok: boolean; error?: string }>, []>;
    stopAnalysis: jest.Mock<Promise<{ ok: boolean }>, []>;
    getStatus: jest.Mock<TKforceBuilderStatus, []>;
    getStrategy: jest.Mock<TKforceBuilderStrategy, []>;
};

const make_builder = (strategy: TKforceBuilderStrategy): TFakeBuilder => {
    const builder: TFakeBuilder = {
        running: false,
        mounted: true,
        engine_ready: true,
        strategy,
        startAnalysis: jest.fn(async () => {
            builder.running = true;
            return { ok: true };
        }),
        stopAnalysis: jest.fn(async () => {
            builder.running = false;
            return { ok: true };
        }),
        getStatus: jest.fn(() => ({
            mounted: builder.mounted,
            analysis_running: builder.running,
            engine_ready: builder.engine_ready,
        })),
        getStrategy: jest.fn(() => builder.strategy),
    };
    return builder;
};

type THarnessOptions = {
    settings?: Partial<TKforceSettings>;
    strategy?: Partial<TKforceBuilderStrategy>;
    account?: Partial<TKforceAccount>;
    deps?: Partial<TKforceEngineDeps>;
};

const create_harness = (options: THarnessOptions = {}) => {
    let now_ms = Date.now();
    let perf_ms = 1000;
    const account: TKforceAccount = {
        loginid: 'VRTC1',
        currency: 'USD',
        balance: 100,
        is_demo: true,
        connected: true,
        ...options.account,
    };
    const builder = make_builder({ ...STRATEGY, ...options.strategy });
    const settings: TKforceSettings = {
        ...DEFAULT_KFORCE_SETTINGS,
        selected_contract_type: 'DIGITEVEN',
        shadow: false,
        ...options.settings,
    };
    let handlers: {
        onTick: (tick: unknown) => void;
        onError?: (symbol: string, message: string) => void;
        onStatus?: (symbol: string, status: string) => void;
    } | null = null;
    const prep = {
        arm: jest.fn(),
        getFresh: jest.fn<ReturnType<TKforceProposalPrep['getFresh']>, []>(() => null),
        consume: jest.fn(),
        disarm: jest.fn(),
    };
    const watchers = new Map<number, (event: TKforceContractEvent) => void>();
    let contract_seq = 500;
    let proposal_seq = 0;
    const requestProposal: jest.Mock<Promise<TQuoteOk>, [unknown, string]> = jest.fn(async (instrument, currency) => {
        void instrument;
        void currency;
        proposal_seq += 1;
        return proposal(`prop-${proposal_seq}`);
    });
    const buyProposal: jest.Mock<Promise<TPurchaseOk | TReject>, [unknown]> = jest.fn(async buy => {
        void buy;
        contract_seq += 1;
        return {
            ok: true as const,
            purchase: {
                contract_id: contract_seq,
                transaction_id: contract_seq,
                buy_price: 1,
                payout: 8.93,
                longcode: 'test',
            },
        };
    });
    const reconcile: jest.Mock<Promise<TKforceReconcileMatch[]>, [TKforceReconcileQuery]> = jest.fn(async query => {
        void query;
        return [];
    });
    const watchContract = jest.fn((contract_id: number, on_event: (event: TKforceContractEvent) => void) => {
        watchers.set(contract_id, on_event);
        return () => {
            watchers.delete(contract_id);
        };
    });
    const createProposalPrep = jest.fn(() => prep as unknown as TKforceProposalPrep);
    const deps: Partial<TKforceEngineDeps> = {
        subscribeTicks: ((_symbols: string[], value: typeof handlers) => {
            handlers = value;
            return () => {
                handlers = null;
            };
        }) as unknown as TKforceEngineDeps['subscribeTicks'],
        requestProposal: requestProposal as unknown as TKforceEngineDeps['requestProposal'],
        buyProposal: buyProposal as unknown as TKforceEngineDeps['buyProposal'],
        watchContract,
        createProposalPrep,
        reconcile,
        getApi: () => ({ send: jest.fn() }),
        getPipDecimals: () => 2,
        now: () => now_ms,
        perfNow: () => perf_ms,
        ...options.deps,
    };
    const engine = new KforceEngine(deps);
    const snapshot = () => engine.getSnapshot();
    const step = (ms = 300) => {
        now_ms += ms;
        perf_ms += ms;
    };
    const tick = (epoch: number, price: number) => {
        handlers?.onTick({ symbol: 'R_100', price, epoch, time: epoch, received_at: now_ms, received_perf: perf_ms });
    };
    const tickError = (message: string) => handlers?.onError?.('R_100', message);
    const fire = (contract_type: string, epoch: number | null, extra: Record<string, unknown> = {}) =>
        interceptBotBuilderPurchase({
            contract_type,
            tick_epoch: epoch,
            symbol: 'R_100',
            stake: 1,
            duration: 5,
            duration_unit: 't',
            prediction: 2,
            currency: 'USD',
            pip_decimals: 2,
            ...extra,
        });
    const start = () => engine.start({ settings, account, builder: builder as unknown as TKforceBuilderHandle });
    const trade = async (epoch: number, price: number, contract_type = 'DIGITEVEN') => {
        step();
        tick(epoch, price);
        const result = fire(contract_type, epoch);
        await flush();
        return result;
    };
    const enter = async (contract_id: number, spot: number, epoch: number | null) => {
        watchers.get(contract_id)?.({ type: 'entry', entry: { contract_id, spot, epoch } });
        await flush(2);
    };
    const settle = async (
        contract_id: number,
        profit: number,
        exit_spot: number | null = null,
        exit_epoch: number | null = null,
        payout: number | null = null
    ) => {
        watchers.get(contract_id)?.({
            type: 'settled',
            settlement: { contract_id, profit, payout, status: profit > 0 ? 'won' : 'lost', exit_spot, exit_epoch },
        });
        await flush();
    };
    return {
        engine,
        builder,
        account,
        settings,
        prep,
        watchers,
        requestProposal,
        buyProposal,
        reconcile,
        watchContract,
        createProposalPrep,
        snapshot,
        step,
        tick,
        tickError,
        fire,
        start,
        trade,
        enter,
        settle,
    };
};

describe('K-FORCE helpers', () => {
    it('summarises latency samples', () => {
        expect(summariseKforceLatency([])).toEqual({ samples: 0, average_ms: null, median_ms: null, p95_ms: null });
        expect(summariseKforceLatency([10, 20, 30, 40, 50])).toEqual({
            samples: 5,
            average_ms: 30,
            median_ms: 30,
            p95_ms: 48,
        });
    });

    it('sanitises the settings', () => {
        const cleaned = sanitiseKforceSettings({
            shadow: false,
            selected_contract_type: ' digiteven ',
            max_stake: 'abc' as unknown as number,
            max_open_contracts: 0,
            max_exposure: -5,
            stop_loss: -1,
            max_consecutive_losses: 0,
            max_trades: -3,
            real_authorized: 'yes' as unknown as boolean,
        });
        expect(cleaned.shadow).toBe(false);
        expect(cleaned.selected_contract_type).toBe('DIGITEVEN');
        expect(cleaned.max_stake).toBe(DEFAULT_KFORCE_SETTINGS.max_stake);
        expect(cleaned.max_open_contracts).toBe(1);
        expect(cleaned.max_exposure).toBe(0);
        expect(cleaned.stop_loss).toBe(0);
        expect(cleaned.max_consecutive_losses).toBe(0);
        expect(cleaned.max_trades).toBe(0);
        expect(cleaned.real_authorized).toBe(false);
        expect(sanitiseKforceSettings(null).shadow).toBe(true);
    });
});

describe('K-FORCE engine', () => {
    beforeEach(() => {
        resetKforceBridgeForTests();
    });

    afterEach(() => {
        endKforceExclusive();
        resetKforceBridgeForTests();
    });

    describe('start, exclusive control and shadow mode', () => {
        it('starts the Bot Builder analysis, holds exclusive control and never buys in shadow mode', async () => {
            const h = create_harness({ settings: { shadow: true } });
            const started = await h.start();
            expect(started).toEqual({ ok: true });
            expect(h.builder.startAnalysis).toHaveBeenCalledTimes(1);
            expect(h.builder.getStatus().analysis_running).toBe(true);
            expect(isKforceExclusive()).toBe(true);
            expect(h.snapshot().status).toBe('running');
            expect(h.snapshot().builder.analysis_running).toBe(true);
            expect(h.snapshot().shadow).toBe(true);
            expect(h.createProposalPrep).not.toHaveBeenCalled();
            expect(h.prep.arm).not.toHaveBeenCalled();

            // Tick 3001 ends in 4 (even): EVEN signal qualifies but only in shadow mode.
            await h.trade(3001, 1234.54, 'DIGITEVEN');
            const shadow_signal = h.snapshot().signals[0];
            expect(shadow_signal.decision).toBe('shadow');
            expect(shadow_signal.reason_code).toBe('shadow_mode');
            expect(shadow_signal.digit).toBe(4);
            expect(shadow_signal.tick_epoch).toBe(3001);
            expect(h.snapshot().stats.shadow_signals).toBe(1);
            expect(h.snapshot().stats.eligible_signals).toBe(1);
            expect(h.snapshot().purchases).toHaveLength(0);
            expect(h.requestProposal).not.toHaveBeenCalled();
            expect(h.buyProposal).not.toHaveBeenCalled();

            // Tick 3002 ends in 7 (odd): the ODD signal is skipped for the selected EVEN contract.
            await h.trade(3002, 1234.57, 'DIGITODD');
            const skipped_signal = h.snapshot().signals[0];
            expect(skipped_signal.contract_type).toBe('DIGITODD');
            expect(skipped_signal.decision).toBe('skipped');
            expect(skipped_signal.reason_code).toBe('contract_mismatch');
            expect(h.snapshot().stats.skipped_signals).toBe(1);
            expect(h.snapshot().stats.skipped_by_reason.contract_mismatch).toBe(1);
            expect(h.buyProposal).not.toHaveBeenCalled();

            // The Bot Builder analysis is still running: K-FORCE only took execution.
            expect(h.builder.getStatus().analysis_running).toBe(true);
            expect(h.builder.stopAnalysis).not.toHaveBeenCalled();
        });

        it('refuses to start while the Bot Builder is already running on its own', async () => {
            const h = create_harness({ settings: { shadow: true } });
            h.builder.running = true;
            const started = await h.start();
            expect(started.ok).toBe(false);
            expect((started as { error: string }).error).toContain('already running');
            expect(isKforceExclusive()).toBe(false);
            expect(h.snapshot().status).not.toBe('running');
        });

        it('refuses a selected contract that is not a Purchase block of the strategy', async () => {
            const h = create_harness({ settings: { shadow: true, selected_contract_type: 'DIGITOVER' } });
            const started = await h.start();
            expect(started.ok).toBe(false);
            expect((started as { error: string }).error).toContain('not a Purchase block');
            expect(isKforceExclusive()).toBe(false);
        });

        it('refuses real-account execution without explicit authorisation', async () => {
            const h = create_harness({
                settings: { shadow: false, real_authorized: false },
                account: { is_demo: false, loginid: 'CR1234' },
            });
            const started = await h.start();
            expect(started.ok).toBe(false);
            expect((started as { error: string }).error).toContain('Real-account execution needs explicit authorisation');
            expect(isKforceExclusive()).toBe(false);
            expect(h.builder.startAnalysis).not.toHaveBeenCalled();
        });

        it('refuses a maximum stake below the Bot Builder stake', async () => {
            const h = create_harness({ settings: { max_stake: 0.5 } });
            const started = await h.start();
            expect(started.ok).toBe(false);
            expect((started as { error: string }).error).toContain('maximum stake');
            expect(isKforceExclusive()).toBe(false);
        });

        it('releases exclusive control if the Bot Builder does not start', async () => {
            const h = create_harness({ settings: { shadow: true } });
            h.builder.startAnalysis.mockResolvedValueOnce({ ok: false, error: 'Please log in to Deriv.' });
            const started = await h.start();
            expect(started).toEqual({ ok: false, error: 'Please log in to Deriv.' });
            expect(h.snapshot().status).toBe('error');
            expect(isKforceExclusive()).toBe(false);
            expect(h.builder.stopAnalysis).toHaveBeenCalledTimes(1);
        });

        it('stops the Bot Builder before it releases exclusive control on stop', async () => {
            const order: string[] = [];
            const h = create_harness({
                settings: { shadow: true },
                deps: {
                    endExclusive: () => {
                        order.push('unlock-bot-builder');
                        endKforceExclusive();
                    },
                },
            });
            h.builder.stopAnalysis.mockImplementation(async () => {
                order.push('stop-builder-analysis');
                h.builder.running = false;
                return { ok: true };
            });
            await h.start();
            await h.engine.stop('Test stop.');
            expect(order).toEqual(['stop-builder-analysis', 'unlock-bot-builder']);
            expect(h.snapshot().status).toBe('stopped');
            expect(h.snapshot().stop_reason).toBe('Test stop.');
            expect(h.builder.getStatus().analysis_running).toBe(false);
            expect(isKforceExclusive()).toBe(false);

            // After the stop, a Bot Builder purchase is not intercepted any more.
            const after = h.fire('DIGITEVEN', 3001);
            expect(after.emitted).toBe(false);
        });
    });

    describe('live contract filtering and execution', () => {
        it('executes confirmed EVEN signals, records each stage separately, and never waits for settlement', async () => {
            const h = create_harness();
            await h.start();
            expect(h.createProposalPrep).toHaveBeenCalledTimes(1);
            expect(h.prep.arm).toHaveBeenCalledWith(
                { symbol: 'R_100', contract_type: 'DIGITEVEN', stake: '1.00', duration: '5', duration_unit: 't', prediction: '' },
                'USD'
            );

            // Trade 1: tick ends in 4 -> EVEN confirmed.
            await h.trade(4001, 1234.54, 'DIGITEVEN');
            expect(h.requestProposal).toHaveBeenCalledTimes(1);
            expect(h.requestProposal.mock.calls[0][0]).toEqual({
                symbol: 'R_100',
                contract_type: 'DIGITEVEN',
                stake: '1.00',
                duration: '5',
                duration_unit: 't',
                prediction: '',
            });
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(h.buyProposal.mock.calls[0][0]).toEqual({ id: 'prop-1', ask_price: 1 });
            let snap = h.snapshot();
            let purchase = snap.purchases[0];
            expect(purchase.status).toBe('open');
            expect(purchase.contract_id).toBe(501);
            expect(purchase.proposal_mode).toBe('fresh');
            expect(purchase.attempts).toBe(1);
            // The four stages are separate fields.
            expect(purchase.tick_epoch).toBe(4001);
            expect(purchase.tick_digit).toBe(4);
            expect(purchase.tick_quote).toBe(1234.54);
            expect(purchase.dispatch_at).not.toBeNull();
            expect(purchase.ack_at).not.toBeNull();
            expect(purchase.dispatch_at as number).toBeLessThanOrEqual(purchase.ack_at as number);
            expect(purchase.signal_to_dispatch_ms).toBeGreaterThanOrEqual(0);
            expect(purchase.dispatch_to_ack_ms).toBeGreaterThanOrEqual(0);
            expect(purchase.entry_spot).toBeNull();
            expect(purchase.entry_matches_signal_tick).toBeNull();
            expect(snap.signals[0]).toMatchObject({
                decision: 'dispatched',
                reason_code: 'confirmed',
                contract_id: 501,
                tick_epoch: 4001,
                digit: 4,
            });
            expect(snap.signals[0].dispatch_at).not.toBeNull();
            expect(snap.signals[0].ack_at).not.toBeNull();
            expect(snap.stats.purchases_confirmed).toBe(1);
            expect(snap.stats.trades).toBe(1);
            expect(snap.stats.open_contracts).toBe(1);
            expect(snap.stats.exposure).toBe(1);
            expect(snap.balance).toBe(99);
            expect(h.watchers.has(501)).toBe(true);

            // Trade 2 while contract 501 is still open: K-FORCE does not wait for settlement.
            await h.trade(4002, 1234.56, 'DIGITEVEN');
            snap = h.snapshot();
            expect(snap.purchases).toHaveLength(2);
            expect(snap.purchases[0].status).toBe('open');
            expect(snap.purchases[0].contract_id).toBe(502);
            expect(snap.stats.open_contracts).toBe(2);
            expect(snap.stats.exposure).toBe(2);
            expect(snap.stats.purchases_confirmed).toBe(2);
            expect(snap.balance).toBe(98);

            // An ODD signal is skipped completely, even while EVEN is trading.
            await h.trade(4003, 1234.53, 'DIGITODD');
            snap = h.snapshot();
            expect(h.buyProposal).toHaveBeenCalledTimes(2);
            expect(snap.signals[0]).toMatchObject({
                contract_type: 'DIGITODD',
                decision: 'skipped',
                reason_code: 'contract_mismatch',
                digit: 3,
            });
            expect(snap.signals[0].contract_id).toBeNull();
            expect(snap.stats.skipped_signals).toBe(1);

            // Deriv-confirmed entry on the signal tick.
            await h.enter(501, 1234.54, 4001);
            purchase = h.snapshot().purchases.find(item => item.contract_id === 501) as typeof purchase;
            expect(purchase.entry_spot).toBe(1234.54);
            expect(purchase.entry_digit).toBe(4);
            expect(purchase.entry_epoch).toBe(4001);
            expect(purchase.entry_matches_signal_tick).toBe(true);

            // Deriv-confirmed entry on a later tick: not exact-tick.
            await h.enter(502, 1234.56, 4010);
            purchase = h.snapshot().purchases.find(item => item.contract_id === 502) as typeof purchase;
            expect(purchase.entry_epoch).toBe(4010);
            expect(purchase.entry_matches_signal_tick).toBe(false);

            // Settlements.
            await h.settle(501, 7.93, 1234.99, 4006, 8.93);
            snap = h.snapshot();
            purchase = snap.purchases.find(item => item.contract_id === 501) as typeof purchase;
            expect(purchase.status).toBe('won');
            expect(purchase.profit).toBe(7.93);
            expect(purchase.exit_spot).toBe(1234.99);
            expect(purchase.exit_digit).toBe(9);
            expect(purchase.exit_epoch).toBe(4006);
            expect(purchase.settled_at).not.toBeNull();
            expect(snap.stats.wins).toBe(1);
            expect(snap.stats.settled).toBe(1);
            expect(snap.stats.realized_pnl).toBe(7.93);
            expect(snap.stats.entry_matches_tick).toBe(1);
            expect(snap.stats.open_contracts).toBe(1);
            expect(snap.stats.exposure).toBe(1);
            expect(snap.balance).toBe(106.93);

            await h.settle(502, -1, 1234.5, 4008, 0);
            snap = h.snapshot();
            purchase = snap.purchases.find(item => item.contract_id === 502) as typeof purchase;
            expect(purchase.status).toBe('lost');
            expect(purchase.profit).toBe(-1);
            expect(snap.stats.losses).toBe(1);
            expect(snap.stats.settled).toBe(2);
            expect(snap.stats.entry_later_tick).toBe(1);
            expect(snap.stats.realized_pnl).toBe(6.93);
            expect(snap.stats.open_contracts).toBe(0);
            expect(snap.stats.exposure).toBe(0);
            // The losing stake was already taken at purchase, so the balance stays at 106.93.
            expect(snap.balance).toBe(106.93);
            expect(snap.status).toBe('running');
        });

        it('skips an EVEN signal when the tick digit does not confirm EVEN', async () => {
            const h = create_harness();
            await h.start();
            await h.trade(4101, 1234.53, 'DIGITEVEN');
            const snap = h.snapshot();
            expect(snap.signals[0]).toMatchObject({ decision: 'skipped', reason_code: 'digit_mismatch', digit: 3 });
            expect(snap.signals[0].reason).toContain('Digit 3 does not confirm Even');
            expect(h.buyProposal).not.toHaveBeenCalled();
            expect(h.requestProposal).not.toHaveBeenCalled();
            expect(snap.stats.eligible_signals).toBe(0);
            expect(snap.stats.skipped_signals).toBe(1);
        });

        it('only executes ODD signals when ODD is selected', async () => {
            const h = create_harness({
                settings: { selected_contract_type: 'DIGITODD' },
                strategy: { purchase_contract_types: ['DIGITEVEN', 'DIGITODD'] },
            });
            await h.start();
            await h.trade(4201, 1234.54, 'DIGITEVEN'); // even digit, EVEN signal -> mismatch
            await h.trade(4202, 1234.57, 'DIGITODD'); // odd digit, ODD signal -> executes
            await h.trade(4203, 1234.56, 'DIGITEVEN'); // even digit, EVEN signal -> mismatch
            const snap = h.snapshot();
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(snap.purchases[0].contract_type).toBe('DIGITODD');
            expect(snap.purchases[0].tick_digit).toBe(7);
            expect(snap.stats.skipped_by_reason.contract_mismatch).toBe(2);
            expect(snap.stats.purchases_confirmed).toBe(1);
        });

        it('applies the barrier filter for OVER contracts', async () => {
            const h = create_harness({
                settings: { selected_contract_type: 'DIGITOVER' },
                strategy: {
                    trade_type: 'overunder',
                    purchase_contract_types: ['DIGITOVER', 'DIGITUNDER'],
                    prediction: 4,
                },
            });
            await h.start();
            expect(h.requestProposal).not.toHaveBeenCalled();
            await h.trade(4301, 1234.56, 'DIGITOVER'); // digit 6 > 4 -> executes
            await h.trade(4302, 1234.54, 'DIGITOVER'); // digit 4 == barrier -> skipped
            await h.trade(4303, 1234.51, 'DIGITOVER'); // digit 1 < barrier -> skipped
            await h.trade(4304, 1234.52, 'DIGITUNDER'); // wrong contract type -> skipped
            const snap = h.snapshot();
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(h.buyProposal.mock.calls[0][0]).toEqual({ id: 'prop-1', ask_price: 1 });
            expect(h.requestProposal.mock.calls[0][0]).toMatchObject({
                contract_type: 'DIGITOVER',
                prediction: '4',
            });
            expect(snap.purchases[0]).toMatchObject({ contract_type: 'DIGITOVER', tick_digit: 6, status: 'open' });
            const by_code = snap.signals.reduce<Record<string, number>>((acc, item) => {
                acc[`${item.contract_type}:${item.reason_code}`] = (acc[`${item.contract_type}:${item.reason_code}`] || 0) + 1;
                return acc;
            }, {});
            expect(by_code).toEqual({
                'DIGITOVER:confirmed': 1,
                'DIGITOVER:digit_mismatch': 2,
                'DIGITUNDER:contract_mismatch': 1,
            });
        });

        it('skips a signal when K-FORCE has no tick for digit confirmation', async () => {
            const h = create_harness();
            await h.start();
            const result = h.fire('DIGITEVEN', null);
            expect(result.emitted).toBe(true);
            await flush();
            const snap = h.snapshot();
            expect(snap.signals[0]).toMatchObject({ decision: 'skipped', reason_code: 'tick_unavailable', tick_epoch: null });
            expect(h.buyProposal).not.toHaveBeenCalled();
            expect(h.requestProposal).not.toHaveBeenCalled();
        });

        it('reuses a fresh prepared proposal before asking Deriv for a new one', async () => {
            const h = create_harness();
            h.prep.getFresh.mockReturnValue({ proposal: { id: 'prep-1', ask_price: 1, payout: 8.93 }, age_ms: 120 });
            await h.start();
            await h.trade(4401, 1234.54, 'DIGITEVEN');
            expect(h.requestProposal).not.toHaveBeenCalled();
            expect(h.prep.getFresh).toHaveBeenCalled();
            expect(h.prep.consume).toHaveBeenCalledWith('prep-1');
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(h.buyProposal.mock.calls[0][0]).toEqual({ id: 'prep-1', ask_price: 1 });
            expect(h.snapshot().purchases[0]).toMatchObject({
                proposal_id: 'prep-1',
                proposal_mode: 'reused',
                status: 'open',
                contract_id: 501,
            });
        });

        it('clears a short tick subscription error when live ticks arrive, without an error event', async () => {
            const h = create_harness({ settings: { shadow: true } });
            await h.start();
            h.tickError('The live tick subscription failed.');
            expect(h.snapshot().last_error).toBe('The live tick subscription failed.');
            // No error event while the stream is inside the grace time.
            expect(h.snapshot().events.some(item => item.level === 'error')).toBe(false);
            h.step();
            h.tick(4451, 1234.54);
            expect(h.snapshot().last_error).toBeNull();
            expect(h.snapshot().stats.ticks_observed).toBe(1);
            expect(h.snapshot().last_tick?.digit).toBe(4);
            expect(h.snapshot().events.some(item => item.level === 'error')).toBe(false);
        });

        it('logs a tick subscription error when the stream does not recover in time', async () => {
            jest.useFakeTimers();
            try {
                const h = create_harness({ settings: { shadow: true } });
                const started = h.start();
                await jest.advanceTimersByTimeAsync(0);
                await started;
                h.tickError('The live tick subscription failed.');
                expect(h.snapshot().events.some(item => item.level === 'error')).toBe(false);
                await jest.advanceTimersByTimeAsync(3000);
                const error_event = h.snapshot().events.find(item => item.level === 'error');
                expect(error_event).toBeDefined();
                expect(error_event?.message).toContain('Market data error: The live tick subscription failed.');
                expect(h.snapshot().last_error).toBe('The live tick subscription failed.');
                // A tick after the error clears the banner.
                h.step();
                h.tick(4452, 1234.56);
                expect(h.snapshot().last_error).toBeNull();
            } finally {
                jest.useRealTimers();
            }
        });

        it('blocks a duplicate signal for the same tick and contract', async () => {
            const h = create_harness();
            await h.start();
            step_and_fire(h, 4501, 1234.54);
            const first = h.fire('DIGITEVEN', 4501);
            await flush();
            expect(first.emitted).toBe(false);
            expect(first.duplicate).toBe(true);
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(h.snapshot().purchases).toHaveLength(1);
            expect(h.snapshot().signals).toHaveLength(1);
            expect(getKforceBridgeSnapshot().duplicates_blocked).toBe(1);
        });
    });

    describe('pause, resume and risk limits', () => {
        it('records but does not execute signals while paused, and resumes on the next signal', async () => {
            const h = create_harness();
            await h.start();
            h.engine.pause();
            expect(h.snapshot().status).toBe('paused');
            await h.trade(5001, 1234.54, 'DIGITEVEN');
            expect(h.snapshot().signals[0]).toMatchObject({ decision: 'skipped', reason_code: 'paused', digit: null });
            expect(h.snapshot().signals[0].reason).toContain('paused');
            expect(h.buyProposal).not.toHaveBeenCalled();
            expect(h.builder.getStatus().analysis_running).toBe(true);

            h.engine.resume();
            expect(h.snapshot().status).toBe('running');
            await h.trade(5002, 1234.56, 'DIGITEVEN');
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(h.snapshot().purchases[0]).toMatchObject({ contract_id: 501, status: 'open', tick_epoch: 5002 });
        });

        it('skips a signal when the open-contract limit is reached', async () => {
            const h = create_harness({ settings: { max_open_contracts: 1 } });
            await h.start();
            await h.trade(5101, 1234.54, 'DIGITEVEN');
            await h.trade(5102, 1234.56, 'DIGITEVEN');
            const snap = h.snapshot();
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(snap.signals[0]).toMatchObject({ decision: 'skipped', reason_code: 'max_open_contracts', digit: 6 });
            expect(snap.stats.open_contracts).toBe(1);
            expect(snap.status).toBe('running');
        });

        it('skips a signal when the exposure limit would be exceeded', async () => {
            const h = create_harness({ settings: { max_open_contracts: 3, max_exposure: 1 } });
            await h.start();
            await h.trade(5201, 1234.54, 'DIGITEVEN');
            await h.trade(5202, 1234.56, 'DIGITEVEN');
            const snap = h.snapshot();
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(snap.signals[0].reason_code).toBe('max_exposure');
            expect(snap.stats.exposure).toBe(1);
        });

        it('stops the session at the stop loss and restores the Bot Builder', async () => {
            const h = create_harness({ settings: { stop_loss: 1 } });
            await h.start();
            await h.trade(5301, 1234.54, 'DIGITEVEN');
            await h.settle(501, -1, 1234.5, 5306, 0);
            const snap = h.snapshot();
            expect(snap.status).toBe('stopped');
            expect(snap.stop_reason).toContain('stop loss');
            expect(h.builder.stopAnalysis).toHaveBeenCalledTimes(1);
            expect(h.builder.getStatus().analysis_running).toBe(false);
            expect(isKforceExclusive()).toBe(false);
            expect(snap.stats.realized_pnl).toBe(-1);
            expect(snap.stats.open_contracts).toBe(0);
        });

        it('stops the session at the take profit', async () => {
            const h = create_harness({ settings: { take_profit: 5 } });
            await h.start();
            await h.trade(5401, 1234.54, 'DIGITEVEN');
            await h.settle(501, 7.93, 1234.99, 5406, 8.93);
            const snap = h.snapshot();
            expect(snap.status).toBe('stopped');
            expect(snap.stop_reason).toContain('take profit');
            expect(h.builder.stopAnalysis).toHaveBeenCalledTimes(1);
            expect(isKforceExclusive()).toBe(false);
        });

        it('stops the session after the consecutive loss limit', async () => {
            const h = create_harness({ settings: { max_consecutive_losses: 1, stop_loss: 50 } });
            await h.start();
            await h.trade(5501, 1234.54, 'DIGITEVEN');
            await h.settle(501, -1, 1234.5, 5506, 0);
            const snap = h.snapshot();
            expect(snap.status).toBe('stopped');
            expect(snap.stop_reason).toContain('1 losses in a row');
            expect(isKforceExclusive()).toBe(false);
        });

        it('stops the session when the trade cap is reached, so no later signal can execute', async () => {
            const h = create_harness({ settings: { max_trades: 1 } });
            await h.start();
            await h.trade(5601, 1234.54, 'DIGITEVEN');
            await h.settle(501, 7.93, 1234.99, 5606, 8.93);
            const snap = h.snapshot();
            expect(snap.stats.trades).toBe(1);
            expect(snap.status).toBe('stopped');
            expect(snap.stop_reason).toContain('Maximum trades');
            expect(h.builder.stopAnalysis).toHaveBeenCalledTimes(1);
            expect(isKforceExclusive()).toBe(false);
            // After the stop, a new Bot Builder purchase is not intercepted or bought.
            const late = h.fire('DIGITEVEN', 5602);
            expect(late.emitted).toBe(false);
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
        });
    });

    describe('uncertain purchases, rejections and reconciliation', () => {
        it('never retries an unknown outcome and adopts one reconciled contract', async () => {
            const h = create_harness();
            h.buyProposal.mockResolvedValueOnce({
                ok: false as const,
                error: 'Deriv did not answer the buy request in time.',
                error_code: 'PURCHASE_TIMEOUT',
                error_source: 'transport',
            });
            h.reconcile.mockResolvedValueOnce([
                {
                    contract_id: 900,
                    buy_price: 1,
                    purchase_time: Math.floor(Date.now() / 1000),
                    symbol: 'R_100',
                    raw_contract_type: 'DIGITEVEN',
                },
            ]);
            await h.start();
            await h.trade(6001, 1234.54, 'DIGITEVEN');
            await flush(6);
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(h.requestProposal).toHaveBeenCalledTimes(1);
            expect(h.reconcile).toHaveBeenCalledTimes(1);
            const query = h.reconcile.mock.calls[0][0];
            expect(query.symbol).toBe('R_100');
            expect(query.contract_type).toBe('DIGITEVEN');
            expect(query.stake).toBe(1);
            expect(query.known_ids.size).toBe(0);
            expect(query.until_epoch).toBeGreaterThanOrEqual(query.since_epoch);

            const snap = h.snapshot();
            expect(snap.purchases).toHaveLength(1);
            expect(snap.purchases[0]).toMatchObject({
                status: 'open',
                contract_id: 900,
                buy_price: 1,
                tick_epoch: 6001,
                attempts: 1,
            });
            expect(snap.purchases[0].note).toContain('Adopted without a retry');
            expect(snap.signals[0]).toMatchObject({
                decision: 'dispatched',
                reason_code: 'reconciled',
                contract_id: 900,
            });
            expect(snap.stats.purchases_uncertain).toBe(1);
            expect(snap.stats.purchases_confirmed).toBe(1);
            expect(snap.stats.trades).toBe(1);
            expect(snap.stats.open_contracts).toBe(1);
            expect(snap.stats.exposure).toBe(1);
            expect(snap.balance).toBe(99);
            expect(h.watchers.has(900)).toBe(true);

            // The adopted contract is watched like any other contract.
            await h.enter(900, 1234.54, 6001);
            expect(h.snapshot().purchases[0].entry_matches_signal_tick).toBe(true);
        });

        it('keeps the purchase uncertain when no new contract is found, and never resends it', async () => {
            const h = create_harness();
            h.buyProposal.mockResolvedValueOnce({
                ok: false as const,
                error: 'The purchase request failed.',
                error_code: 'PURCHASE_ERROR',
                error_source: 'transport',
            });
            h.reconcile.mockResolvedValueOnce([]);
            await h.start();
            await h.trade(6101, 1234.54, 'DIGITEVEN');
            await flush(6);
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(h.reconcile).toHaveBeenCalledTimes(1);
            const snap = h.snapshot();
            expect(snap.purchases[0].status).toBe('uncertain');
            expect(snap.purchases[0].contract_id).toBeNull();
            expect(snap.purchases[0].note).toContain('No new contract was found');
            expect(snap.signals[0]).toMatchObject({ decision: 'uncertain', reason_code: 'purchase_uncertain' });
            expect(snap.stats.purchases_uncertain).toBe(1);
            expect(snap.stats.open_contracts).toBe(0);
            expect(snap.status).toBe('running');
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
        });

        it('treats a buy reply without a contract id or error code as uncertain and reconciles it', async () => {
            const h = create_harness();
            // This is what trading-api returns when the reply has no `buy` field.
            h.buyProposal.mockResolvedValueOnce({
                ok: false as const,
                error: 'Deriv did not confirm the purchase. Check the open contracts before trying again.',
                error_source: 'api',
            } as never);
            h.reconcile.mockResolvedValueOnce([
                {
                    contract_id: 910,
                    buy_price: 1,
                    purchase_time: Math.floor(Date.now() / 1000),
                    symbol: 'R_100',
                    raw_contract_type: 'DIGITEVEN',
                },
            ]);
            await h.start();
            await h.trade(6251, 1234.54, 'DIGITEVEN');
            await flush(6);
            // No retry of the same signal, even though the reply came from the API.
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(h.reconcile).toHaveBeenCalledTimes(1);
            const snap = h.snapshot();
            expect(snap.purchases[0]).toMatchObject({ status: 'open', contract_id: 910, attempts: 1 });
            expect(snap.signals[0]).toMatchObject({ decision: 'dispatched', reason_code: 'reconciled', contract_id: 910 });
            expect(snap.stats.purchases_uncertain).toBe(1);
            expect(snap.stats.purchases_confirmed).toBe(1);
            expect(snap.stats.open_contracts).toBe(1);
        });

        it('does not adopt a contract when more than one new contract matches', async () => {
            const h = create_harness();
            h.buyProposal.mockRejectedValueOnce(new Error('socket closed'));
            h.reconcile.mockResolvedValueOnce([
                { contract_id: 901, buy_price: 1, purchase_time: 1, symbol: 'R_100', raw_contract_type: 'DIGITEVEN' },
                { contract_id: 902, buy_price: 1, purchase_time: 1, symbol: 'R_100', raw_contract_type: 'DIGITEVEN' },
            ]);
            await h.start();
            await h.trade(6201, 1234.54, 'DIGITEVEN');
            await flush(6);
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            const snap = h.snapshot();
            expect(snap.purchases[0].status).toBe('uncertain');
            expect(snap.purchases[0].contract_id).toBeNull();
            expect(snap.purchases[0].note).toContain('2 new contracts match');
            expect(snap.signals[0].decision).toBe('uncertain');
            expect(h.watchers.has(901)).toBe(false);
            expect(h.watchers.has(902)).toBe(false);
        });

        it('retries once with a fresh proposal on a clear PriceMoved rejection', async () => {
            const h = create_harness();
            h.buyProposal
                .mockResolvedValueOnce({
                    ok: false as const,
                    error: 'Contract price moved.',
                    error_code: 'PriceMoved',
                    error_source: 'api',
                })
                .mockResolvedValueOnce({
                    ok: true as const,
                    purchase: { contract_id: 950, transaction_id: 1, buy_price: 1, payout: 8.93, longcode: 'test' },
                });
            await h.start();
            await h.trade(6301, 1234.54, 'DIGITEVEN');
            await flush(6);
            expect(h.requestProposal).toHaveBeenCalledTimes(2);
            expect(h.buyProposal).toHaveBeenCalledTimes(2);
            expect(h.buyProposal.mock.calls[0][0]).toEqual({ id: 'prop-1', ask_price: 1 });
            expect(h.buyProposal.mock.calls[1][0]).toEqual({ id: 'prop-2', ask_price: 1 });
            expect(h.reconcile).not.toHaveBeenCalled();
            const snap = h.snapshot();
            expect(snap.purchases[0]).toMatchObject({ status: 'open', contract_id: 950, attempts: 2, proposal_id: 'prop-2' });
            expect(snap.signals[0]).toMatchObject({ decision: 'dispatched', reason_code: 'confirmed' });
            expect(snap.stats.purchases_confirmed).toBe(1);
            expect(snap.stats.purchases_rejected).toBe(0);
            expect(h.watchers.has(950)).toBe(true);
        });

        it('records a clear rejection without a retry and keeps the session running', async () => {
            const h = create_harness();
            h.buyProposal.mockResolvedValueOnce({
                ok: false as const,
                error: 'Not enough balance.',
                error_code: 'InsufficientBalance',
                error_source: 'api',
            });
            await h.start();
            await h.trade(6401, 1234.54, 'DIGITEVEN');
            await flush(6);
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(h.reconcile).not.toHaveBeenCalled();
            const snap = h.snapshot();
            expect(snap.purchases[0]).toMatchObject({ status: 'rejected', contract_id: null, error: 'Not enough balance.' });
            expect(snap.signals[0]).toMatchObject({ decision: 'rejected', reason_code: 'InsufficientBalance' });
            expect(snap.stats.purchases_rejected).toBe(1);
            expect(snap.stats.purchases_confirmed).toBe(0);
            expect(snap.stats.open_contracts).toBe(0);
            expect(snap.status).toBe('running');
            expect(isKforceExclusive()).toBe(true);
        });

        it('stops the session when Deriv answers with RateLimit', async () => {
            const h = create_harness();
            h.buyProposal.mockResolvedValueOnce({
                ok: false as const,
                error: 'Rate limit exceeded.',
                error_code: 'RateLimit',
                error_source: 'api',
            });
            await h.start();
            await h.trade(6501, 1234.54, 'DIGITEVEN');
            await flush(6);
            const snap = h.snapshot();
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            expect(snap.purchases[0].status).toBe('rejected');
            expect(snap.stop_reason).toContain('rate limit');
            expect(snap.status).toBe('stopped');
            expect(h.builder.stopAnalysis).toHaveBeenCalledTimes(1);
            expect(isKforceExclusive()).toBe(false);
        });
    });

    describe('Bot Builder coordination', () => {
        it('stops and releases the Bot Builder controls when the Bot Builder analysis stops on its own', async () => {
            const h = create_harness();
            await h.start();
            await h.trade(7001, 1234.54, 'DIGITEVEN');
            expect(h.snapshot().stats.open_contracts).toBe(1);

            // The Bot Builder process stops by itself (for example a connection error).
            h.builder.running = false;
            h.engine.syncBuilder(h.builder.getStatus());
            await flush(6);
            const snap = h.snapshot();
            expect(snap.status).toBe('stopping');
            expect(snap.stop_reason).toContain('Bot Builder');
            expect(isKforceExclusive()).toBe(false);
            expect(h.builder.stopAnalysis).toHaveBeenCalledTimes(1);

            // The open contract still settles normally, then the session finishes.
            await h.settle(501, 7.93, 1234.99, 7006, 8.93);
            expect(h.snapshot().status).toBe('stopped');
            expect(h.snapshot().stats.settled).toBe(1);
        });

        it('does not execute signals after the stop was requested', async () => {
            const h = create_harness();
            await h.start();
            await h.trade(7101, 1234.54, 'DIGITEVEN');
            const stopping = h.engine.stop('Emergency stop.');
            expect(h.snapshot().status).toBe('stopping');
            // A signal that arrives while the Bot Builder is still stopping is recorded but skipped.
            h.step();
            h.tick(7102, 1234.56);
            const late = h.fire('DIGITEVEN', 7102);
            expect(late.emitted).toBe(true);
            await flush();
            expect(h.snapshot().signals[0]).toMatchObject({ decision: 'skipped', reason_code: 'stopping', digit: null });
            expect(h.snapshot().signals[0].reason).toContain('STOP is active');
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            await stopping;
            // Contract 501 is still open, so K-FORCE waits for its settlement.
            expect(h.snapshot().status).toBe('stopping');
            expect(h.buyProposal).toHaveBeenCalledTimes(1);
            await h.settle(501, -1, 1234.5, 7106, 0);
            expect(h.snapshot().status).toBe('stopped');
            expect(h.snapshot().stats.open_contracts).toBe(0);
            expect(isKforceExclusive()).toBe(false);
        });
    });
});

// Helper: advance the harness clock and publish an EVEN tick, then fire the same signal once.
function step_and_fire(h: ReturnType<typeof create_harness>, epoch: number, price: number) {
    h.step();
    h.tick(epoch, price);
    return h.fire('DIGITEVEN', epoch);
}

