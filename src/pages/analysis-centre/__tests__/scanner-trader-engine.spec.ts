import { notifyContractSettled } from '@/components/trade-celebration';
import { api_base } from '@/external/bot-skeleton';
import {
    getExecutionLog,
    getExecutionMetrics,
    getExecutionStatsSnapshotForTests,
} from '@/utils/execution-mode';
import { proposalKey, scannerProposalStream } from '../proposal-stream';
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
    execution_speed: 'slow',
    max_concurrent_contracts: 1,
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

let server: FakeDerivServer | null = null;

const start = async (fake: FakeDerivServer, overrides: Partial<TScannerTraderConfig> = {}) => {
    server = fake;
    mock_api_base.api = fake.api;
    scannerProposalStream.resetForTests();
    const started = await startScannerTrading(baseConfig(overrides), context);
    expect(started).toBe(true);
};

const cleanup = async () => {
    stopScannerTrading();
    for (let index = 0; index < 200; index += 1) {
        if (!getScannerTraderSnapshot().running) break;
        server?.settleAll('lost');
        await sleep(5);
    }
    server?.settleAll('lost');
    await sleep(10);
    resetScannerTrading();
    scannerProposalStream.resetForTests();
    mock_api_base.api = null;
    server = null;
};

afterEach(async () => {
    await cleanup();
    (notifyContractSettled as jest.Mock).mockClear();
});

describe('Digit Scanner low-latency execution engine', () => {
    it('buys immediately from a prepared streaming proposal without a quote round trip', async () => {
        const fake = new FakeDerivServer({ stream_proposal_latency_ms: 2, buy_latency_ms: 10 });
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3 });
        await waitFor(() => scannerProposalStream.getFresh() !== null, 1000, 'prepared proposal');

        fake.emitTick(1001);
        await waitFor(() => fake.buy_requests === 1, 1000, 'first buy');
        expect(fake.proposal_requests).toBe(0);
        expect(fake.sent_buy_ids[0]).toMatch(/^s\d+-stream-/);
        expect(getExecutionMetrics().proposals_reused).toBe(1);
        await waitFor(() => getScannerTraderSnapshot().open_contracts === 1, 800, 'contract open');
        expect(getExecutionMetrics().confirmed_purchases).toBe(1);
        expect(fake.contracts.has(5001)).toBe(true);
        fake.settle(5001, 'won');
        await waitFor(() => getScannerTraderSnapshot().wins === 1, 1000, 'settlement');
        expect(getScannerTraderSnapshot().profit).toBeCloseTo(0.95, 2);
    });

    it('SLOW waits for the previous contract to settle before the next purchase', async () => {
        const fake = new FakeDerivServer({ proposal_latency_ms: 8, buy_latency_ms: 8 });
        await start(fake, { execution_speed: 'slow', max_concurrent_contracts: 1, max_trades: 2 });

        fake.emitTick(1);
        await waitFor(() => fake.buy_requests === 1, 1500, 'first buy');
        await waitFor(() => getScannerTraderSnapshot().open_contracts === 1, 500, 'contract open');

        fake.emitTick(2);
        fake.emitTick(3);
        await sleep(50);
        expect(fake.buy_requests).toBe(1);

        fake.settle(5001, 'won');
        await waitFor(() => getScannerTraderSnapshot().wins === 1, 1000, 'first settlement');
        fake.emitTick(4);
        await waitFor(() => getScannerTraderSnapshot().open_contracts === 1 && fake.contracts.has(5002), 1500, 'second contract open');
        fake.settle(5002, 'won');
        await waitFor(() => !getScannerTraderSnapshot().running, 1500, 'session end');
        const snapshot = getScannerTraderSnapshot();
        expect(snapshot.trades).toBe(2);
        expect(snapshot.wins).toBe(2);
        expect(snapshot.stop_reason).toContain('Maximum number of trades');
        const log = getExecutionLog();
        expect(log).toHaveLength(2);
        expect(new Set(log.map(item => item.contract_id)).size).toBe(2);
    });

    it('FAST skips exactly one tick after an eligible purchase tick', async () => {
        const fake = new FakeDerivServer({ proposal_latency_ms: 8, buy_latency_ms: 8 });
        await start(fake, { execution_speed: 'fast', max_concurrent_contracts: 1, max_trades: 2 });

        fake.emitTick(10);
        await waitFor(() => getScannerTraderSnapshot().open_contracts === 1 && fake.contracts.has(5001), 1500, 'first fast contract open');
        fake.settle(5001, 'won');
        await waitFor(() => getScannerTraderSnapshot().wins === 1, 1000, 'settlement');

        fake.emitTick(11);
        await sleep(60);
        expect(fake.buy_requests).toBe(1);
        expect(getExecutionStatsSnapshotForTests().eligible_skipped).toBe(1);

        fake.emitTick(12);
        await waitFor(() => fake.contracts.has(5002), 1500, 'second fast buy');
        fake.settle(5002, 'won');
        await waitFor(() => !getScannerTraderSnapshot().running, 1500, 'session end');

        const log = getExecutionLog();
        expect(log.map(item => item.tick_id)).toEqual(['R_100:tick-R_100-12', 'R_100:tick-R_100-10']);
    });

    it('SUPER buys on consecutive ticks, tracks contracts independently and respects concurrency and duplicates', async () => {
        const fake = new FakeDerivServer({
            proposal_latency_ms: 5,
            stream_proposal_latency_ms: 2,
            buy_latency_ms: 25,
        });
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3, max_trades: 5 });

        fake.emitTick(1);
        await sleep(8);
        fake.emitTick(2);
        await sleep(8);
        fake.emitTick(3);
        await waitFor(() => getScannerTraderSnapshot().open_contracts === 3, 2000, 'three open contracts');
        expect(fake.buy_requests).toBe(3);

        // A fourth eligible tick while three contracts are open is counted as a
        // concurrency skip and must not create a fourth contract.
        fake.emitTick(4);
        await waitFor(() => getExecutionStatsSnapshotForTests().concurrency_skipped >= 1, 800, 'concurrency skip');
        expect(fake.buy_requests).toBe(3);

        // Duplicate tick events never create a second purchase.
        fake.emitTick(4);
        await waitFor(() => getExecutionStatsSnapshotForTests().duplicate_requests >= 1, 800, 'duplicate block');
        expect(fake.buy_requests).toBe(3);

        // Settle out of order. Each contract is handled by its own id.
        fake.settle(5002, 'lost');
        await waitFor(() => getScannerTraderSnapshot().losses === 1, 1000, 'loss settlement');
        fake.settle(5001, 'won');
        await waitFor(() => getScannerTraderSnapshot().wins === 1, 1000, 'win settlement');
        const after_two = getScannerTraderSnapshot();
        expect(after_two.open_contracts).toBe(1);
        expect(after_two.profit).toBeCloseTo(-0.05, 2);

        // A freed slot lets the next eligible tick buy again while 5003 is open.
        fake.emitTick(5);
        await waitFor(() => getScannerTraderSnapshot().trades === 4, 2000, 'fourth buy with one contract still open');
        expect(fake.buy_requests).toBe(4);
        expect(getScannerTraderSnapshot().open_contracts).toBe(2);

        const contract_ids = Array.from(fake.contracts.keys());
        expect(new Set(contract_ids).size).toBe(4);
        expect(new Set(fake.sent_buy_ids).size).toBeGreaterThanOrEqual(2);

        const log = getExecutionLog();
        const confirmed = log.filter(item => item.outcome === 'confirmed' || item.outcome === 'settled');
        expect(confirmed).toHaveLength(4);
        expect(new Set(confirmed.map(item => item.contract_id)).size).toBe(4);
        const settled_rows = log.filter(item => item.outcome === 'settled');
        expect(settled_rows.every(item => item.contract_settled_at !== null)).toBe(true);
        // Each contract got its own open-contract subscription.
        const poc_requests = fake.requests.filter(item => item.proposal_open_contract === 1);
        expect(poc_requests.length).toBeGreaterThanOrEqual(3);
        expect((notifyContractSettled as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('retries PriceMoved with a fresh quote and never reuses the rejected proposal id', async () => {
        const fake = new FakeDerivServer({ proposal_latency_ms: 5, buy_latency_ms: 5 });
        fake.buy_error_codes.push('PriceMoved');
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3 });

        fake.emitTick(1);
        await waitFor(() => getScannerTraderSnapshot().trades === 1, 2000, 'buy retry confirmed');
        expect(fake.buy_requests).toBe(2);
        expect(fake.sent_buy_ids[0]).not.toBe(fake.sent_buy_ids[1]);
        expect(getExecutionMetrics().rejected_purchases).toBe(1);
        expect(getExecutionMetrics().confirmed_purchases).toBe(1);
        expect(fake.proposal_requests).toBeGreaterThanOrEqual(2);
    });

    it('records a rejected SUPER purchase and continues on the next eligible tick', async () => {
        const fake = new FakeDerivServer({ proposal_latency_ms: 5, buy_latency_ms: 5 });
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3 });
        fake.buy_error_codes.push('InsufficientBalance');

        fake.emitTick(1);
        await waitFor(() => getExecutionMetrics().rejected_purchases === 1, 1500, 'rejection recorded');
        expect(getScannerTraderSnapshot().trades).toBe(0);
        expect(getScannerTraderSnapshot().running).toBe(true);
        const rejected_row = getExecutionLog().find(item => item.outcome === 'rejected');
        expect(rejected_row?.reject_reason).toContain('InsufficientBalance');

        fake.emitTick(2);
        await waitFor(() => getScannerTraderSnapshot().trades === 1, 1500, 'next tick buys');
        expect(getScannerTraderSnapshot().running).toBe(true);
    });

    it('STOP blocks new purchases immediately and still settles the open contract', async () => {
        const fake = new FakeDerivServer({ proposal_latency_ms: 5, buy_latency_ms: 5 });
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3 });

        fake.emitTick(1);
        await waitFor(() => getScannerTraderSnapshot().open_contracts === 1 && fake.contracts.has(5001), 1500, 'open contract');
        stopScannerTrading();
        const stopping = getScannerTraderSnapshot();
        expect(stopping.running).toBe(true);
        expect(stopping.phase).toBe('settling');

        fake.emitTick(2);
        fake.emitTick(3);
        await sleep(50);
        expect(fake.buy_requests).toBe(1);

        fake.settle(5001, 'won');
        await waitFor(() => !getScannerTraderSnapshot().running, 1500, 'session end after settlement');
        const ended = getScannerTraderSnapshot();
        expect(ended.stop_reason).toContain('Stopped by the user');
        expect(ended.trades).toBe(1);
        expect(ended.wins).toBe(1);
        expect(notifyContractSettled).toHaveBeenCalledTimes(1);
    });

    it('STOP before any trade ends the session without sending a purchase', async () => {
        const fake = new FakeDerivServer({ proposal_latency_ms: 5, buy_latency_ms: 5 });
        await start(fake, { execution_speed: 'slow' });
        stopScannerTrading();
        await waitFor(() => !getScannerTraderSnapshot().running, 800, 'immediate stop');
        fake.emitTick(1);
        await sleep(40);
        expect(fake.buy_requests).toBe(0);
        expect(fake.proposal_requests).toBe(0);
    });

    it('uses the exact prepared proposal key for the active instrument and stake', () => {
        const instrument = {
            symbol: 'R_100',
            contract_type: 'DIGITOVER',
            stake: '1',
            duration: '1',
            duration_unit: 't' as const,
            prediction: '2',
        };
        const key = proposalKey(instrument, 'USD');
        expect(key).toContain('R_100|DIGITOVER|1|t|2|1|USD');
        expect(proposalKey({ ...instrument, stake: '2' }, 'USD')).not.toBe(key);
        expect(proposalKey(instrument, 'KES')).not.toBe(key);
    });
});
