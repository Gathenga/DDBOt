import { api_base } from '@/external/bot-skeleton';
import {
    getExecutionLog,
    getExecutionMetrics,
    summariseLatency,
    type TExecutionMetrics,
    type TLatencySummary,
} from '@/utils/execution-mode';
import { scannerProposalStream } from '../proposal-stream';
import {
    getScannerTraderSnapshot,
    resetScannerTrading,
    startScannerTrading,
    stopScannerTrading,
    type TScannerTraderConfig,
} from '../scanner-trader';
import { FakeDerivServer, sleep, waitFor } from '../__fixtures__/fake-deriv-server';

jest.mock('@/external/bot-skeleton', () => ({
    api_base: { api: null, account_info: { currency: 'USD' }, active_symbols: [], pip_sizes: {} },
}));

jest.mock('@/pages/analysis-centre/analysis-api', () => ({
    fetchSupportedContractTypesOrNull: jest.fn(async () => ['DIGITOVER', 'DIGITUNDER']),
    fetchTicks: jest.fn(),
}));

jest.mock('@/components/trade-celebration', () => ({
    notifyContractSettled: jest.fn(),
}));

const mock_api_base = api_base as unknown as { api: unknown; account_info: { currency: string } };

const SERVER_OPTIONS = {
    proposal_latency_ms: 18,
    stream_proposal_latency_ms: 3,
    buy_latency_ms: 22,
    auto_settle_ms: 150,
};

const baseConfig = (overrides: Partial<TScannerTraderConfig> = {}): TScannerTraderConfig => ({
    symbol: 'R_100',
    market_name: 'Volatility 100 Index',
    market: 'synthetic_index',
    submarket: 'random_index',
    initial: { side: 'over', barrier: 2 },
    recovery: { side: 'under', barrier: 7 },
    recovery_after_losses: 1,
    stake: 1,
    take_profit: 1000,
    stop_loss: 1000,
    martingale_multiplier: 2,
    max_recovery_steps: 2,
    max_consecutive_losses: 50,
    duration_ticks: 1,
    execution_speed: 'super',
    max_concurrent_contracts: 5,
    max_stake: 20,
    max_total_exposure: 100,
    session_minutes: 60,
    max_trades: 20,
    ...overrides,
});

const context = {
    loginid: 'VRTC1',
    currency: 'USD',
    balance: 1000,
    is_demo: true,
    is_connected: true,
    is_logged_in: true,
    real_authorized: false,
};

type TModeReport = {
    mode: string;
    confirmed_purchases: number;
    rejected_purchases: number;
    duplicate_requests_blocked: number;
    skipped_eligible_ticks: number;
    missed_signals: number;
    purchase_rejection_rate: number;
    missed_signal_rate: number;
    avg_ms: number | null;
    median_ms: number | null;
    p95_ms: number | null;
    open_to_settle_avg_ms?: number | null;
};

/**
 * Baseline: the previous sequential execution path. It requests the balance
 * and a fresh quote on every tick, buys, then polls the contract every 1000 ms
 * until Deriv reports it sold. Only one contract is ever open.
 */
const runBaseline = async (tick_count: number, tick_gap_ms: number) => {
    const fake = new FakeDerivServer(SERVER_OPTIONS);
    mock_api_base.api = fake.api;
    const latencies: number[] = [];
    const settle_detection: number[] = [];
    let contract_seq = 0;
    for (let index = 0; index < tick_count; index += 1) {
        const tick_at = Date.now();
        const epoch = 2000 + index;
        fake.emitTick(epoch);
        // Old engine: balance request, fresh proposal, buy, then 1000 ms poll.
        await fake.api.send({ balance: 1 });
        await fake.api.send({
            proposal: 1,
            amount: 1,
            basis: 'stake',
            contract_type: 'DIGITOVER',
            currency: 'USD',
            duration: 1,
            duration_unit: 't',
            symbol: 'R_100',
            barrier: '2',
        });
        const proposal_id = fake.sent_proposal_ids[fake.sent_proposal_ids.length - 1];
        const bought = (await fake.api.send({ buy: proposal_id, price: 1 })) as {
            buy?: { contract_id: number };
        };
        const contract_id = bought.buy?.contract_id ?? ++contract_seq;
        const bought_at = Date.now();
        latencies.push(bought_at - tick_at);
        // Poll loop: one request per second until is_sold is true.
        let sold = false;
        while (!sold) {
            const status = (await fake.api.send({ proposal_open_contract: 1, contract_id })) as {
                proposal_open_contract?: { is_sold?: number | boolean };
            };
            sold = !!status?.proposal_open_contract?.is_sold;
            if (!sold) await sleep(1000);
        }
        settle_detection.push(Date.now() - bought_at);
        await sleep(Math.max(0, tick_gap_ms - 40));
    }
    await sleep(20);
    mock_api_base.api = null;
    const latency: TLatencySummary = summariseLatency(latencies);
    const settle: TLatencySummary = summariseLatency(settle_detection);
    return { ...latency, settle_detection_avg_ms: settle.average_ms };
};

const runEngine = async (
    mode: 'slow' | 'fast' | 'super',
    tick_count: number,
    tick_gap_ms: number
): Promise<TModeReport> => {
    const fake = new FakeDerivServer(SERVER_OPTIONS);
    mock_api_base.api = fake.api;
    scannerProposalStream.resetForTests();
    const started = await startScannerTrading(baseConfig({ execution_speed: mode }), context);
    expect(started).toBe(true);
    await waitFor(() => scannerProposalStream.getFresh() !== null, 1000, 'prepared proposal');

    for (let index = 0; index < tick_count; index += 1) {
        fake.emitTick(1000 + index);
        await sleep(tick_gap_ms);
    }
    // Wait for all eligible purchases and settlements from this short run.
    await waitFor(
        () => getScannerTraderSnapshot().trades >= (mode === 'super' ? tick_count : 1),
        4000,
        'expected purchases'
    );
    await sleep(250);

    const metrics: TExecutionMetrics = getExecutionMetrics();
    const log = getExecutionLog();
    const confirmed_ids = log.filter(item => item.contract_id !== null).map(item => item.contract_id);
    expect(new Set(confirmed_ids).size).toBe(confirmed_ids.length);

    stopScannerTrading();
    for (let index = 0; index < 100 && getScannerTraderSnapshot().running; index += 1) {
        fake.settleAll('lost');
        await sleep(10);
    }
    resetScannerTrading();
    scannerProposalStream.resetForTests();
    mock_api_base.api = null;

    return {
        mode,
        confirmed_purchases: metrics.confirmed_purchases,
        rejected_purchases: metrics.rejected_purchases,
        duplicate_requests_blocked: metrics.duplicate_requests_blocked,
        skipped_eligible_ticks: metrics.skipped_eligible_ticks,
        missed_signals: metrics.missed_signals,
        purchase_rejection_rate: metrics.purchase_rejection_rate,
        missed_signal_rate: metrics.missed_signal_rate,
        avg_ms: metrics.signal_to_purchase.average_ms,
        median_ms: metrics.signal_to_purchase.median_ms,
        p95_ms: metrics.signal_to_purchase.p95_ms,
        open_to_settle_avg_ms: metrics.contract_open_to_settle.average_ms,
    };
};

describe('controlled execution latency comparison (same fake Deriv market, contract, duration, stake and strategy)', () => {
    afterEach(async () => {
        stopScannerTrading();
        await sleep(20);
        resetScannerTrading();
        scannerProposalStream.resetForTests();
        mock_api_base.api = null;
    });

    it(
        'measures before and after latency and SUPER throughput under identical conditions',
        async () => {
            const tick_count = 3;
            const tick_gap_ms = 100;
            const baseline = await runBaseline(tick_count, tick_gap_ms);
            const slow = await runEngine('slow', tick_count, tick_gap_ms);
            const fast = await runEngine('fast', tick_count, tick_gap_ms);
            const super_mode = await runEngine('super', tick_count, tick_gap_ms);

            // The new event-driven SUPER path must reuse prepared proposals and
            // beat the old balance + quote + buy + 1 s settlement poll path.
            expect(baseline.average_ms).not.toBeNull();
            expect(super_mode.avg_ms).not.toBeNull();
            expect(super_mode.avg_ms as number).toBeLessThan(baseline.average_ms as number);
            expect(super_mode.confirmed_purchases).toBe(tick_count);
            expect(fast.skipped_eligible_ticks).toBeGreaterThanOrEqual(1);
            expect(super_mode.duplicate_requests_blocked).toBe(0);
            expect(super_mode.purchase_rejection_rate).toBe(0);

            const report = {
                conditions: {
                    market: 'R_100',
                    contract_type: 'DIGITOVER',
                    barrier: 2,
                    duration: '1 tick',
                    stake: '1 USD',
                    strategy: 'OVER 2',
                    ticks: tick_count,
                    tick_gap_ms,
                    quote_latency_ms: SERVER_OPTIONS.proposal_latency_ms,
                    buy_latency_ms: SERVER_OPTIONS.buy_latency_ms,
                    settle_latency_ms: SERVER_OPTIONS.auto_settle_ms,
                    note: 'Controlled fake Deriv WebSocket server. Not a live Deriv demo account run.',
                },
                before_old_sequential_path: baseline,
                after: { slow, fast, super: super_mode },
            };
            // Surfaces the measured numbers in the test output for the report.
            // eslint-disable-next-line no-console
            console.log('EXECUTION_LATENCY_REPORT ' + JSON.stringify(report));
            expect(slow.avg_ms).not.toBeNull();
            expect(fast.avg_ms).not.toBeNull();
        },
        30000
    );
});
