import { notifyContractSettled } from '@/components/trade-celebration';
import { api_base } from '@/external/bot-skeleton';
import {
    getExecutionLog,
    getExecutionMetrics,
    getExecutionStatsSnapshotForTests,
} from '@/utils/execution-mode';
import { FakeDerivServer, sleep, waitFor } from '../__fixtures__/fake-deriv-server';
import { proposalKey, scannerProposalStream } from '../proposal-stream';
import {
    getScannerTraderSnapshot,
    resetScannerTrading,
    startScannerTrading,
    stopScannerTrading,
    type TScannerTraderConfig,
} from '../scanner-trader';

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

const mock_api_base = api_base as unknown as {
    api: unknown;
    account_info: { currency: string };
    pip_sizes?: Record<string, number>;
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
    mock_api_base.pip_sizes = undefined;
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
        expect(log.map(item => item.tick_id)).toEqual(['R_100:12', 'R_100:10']);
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

    it('SLOW continues on the next tick after one rejected purchase and stops after five in a row', async () => {
        const fake = new FakeDerivServer({ proposal_latency_ms: 5, buy_latency_ms: 5 });
        await start(fake, { execution_speed: 'slow', max_concurrent_contracts: 1 });
        fake.buy_error_codes.push('MarketIsClosed');

        fake.emitTick(1);
        await waitFor(() => getExecutionMetrics().rejected_purchases === 1, 1500, 'first rejection');
        let snapshot = getScannerTraderSnapshot();
        expect(snapshot.running).toBe(true);
        expect(snapshot.trades).toBe(0);
        expect(snapshot.phase).toBe('waiting_tick');

        // The next live tick is evaluated normally and can still buy.
        fake.emitTick(2);
        await waitFor(() => getScannerTraderSnapshot().trades === 1, 1500, 'purchase after rejection');
        fake.settle(5001, 'won');
        await waitFor(() => getScannerTraderSnapshot().wins === 1, 1000, 'settlement after rejection');
        expect(getScannerTraderSnapshot().running).toBe(true);

        // Five rejections in a row end the session safely instead of looping.
        fake.buy_error_codes.push('MarketIsClosed', 'MarketIsClosed', 'MarketIsClosed', 'MarketIsClosed', 'MarketIsClosed');
        for (let epoch = 3; epoch <= 7; epoch += 1) {
            fake.emitTick(epoch);
            await sleep(30);
        }
        await waitFor(() => !getScannerTraderSnapshot().running, 2000, 'session ends after five rejections');
        snapshot = getScannerTraderSnapshot();
        expect(snapshot.stop_reason).toContain('rejected trades in a row');
        expect(snapshot.trades).toBe(1);
    });

    it('records the accepted Deriv entry spot and digit separately from the observed signal digit', async () => {
        mock_api_base.pip_sizes = { R_100: 2 };
        const fake = new FakeDerivServer({ proposal_latency_ms: 5, buy_latency_ms: 5 });
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3 });

        fake.emitTick(1, 100.37);
        await waitFor(() => getScannerTraderSnapshot().open_contracts === 1, 1500, 'contract open');
        fake.settle(5001, 'won');
        await waitFor(() => getScannerTraderSnapshot().wins === 1, 1000, 'settlement');

        const record = getScannerTraderSnapshot().records[0];
        // Signal tick digit is 7. The fake Deriv contract entry spot is 100.10 (digit 0).
        expect(record.observed_digit).toBe(7);
        expect(record.entry_spot).toBe(100.1);
        expect(record.entry_digit).toBe(0);
        expect(record.entry_digit).not.toBe(record.observed_digit);
        const diag = getScannerTraderSnapshot().diagnostics;
        expect(diag?.entry_digit).toBe(0);
        expect(diag?.observed_digit).toBe(7);
    });

    it('keeps the session open across a socket drop and buys again after the feed returns', async () => {
        const fake = new FakeDerivServer({ proposal_latency_ms: 5, buy_latency_ms: 5 });
        await start(fake, { execution_speed: 'slow' });

        fake.emitTick(1);
        await waitFor(() => getScannerTraderSnapshot().open_contracts === 1, 1500, 'contract open');
        fake.settle(5001, 'won');
        await waitFor(() => getScannerTraderSnapshot().wins === 1, 1000, 'settlement');

        // Simulate a closed socket. The scanner must not stop the session.
        fake.api.connection.readyState = 3;
        fake.connection_listeners.close.forEach(listener => listener());
        await sleep(20);
        expect(getScannerTraderSnapshot().running).toBe(true);

        // No purchase can happen while the feed is down.
        fake.emitTick(2);
        await sleep(20);
        expect(fake.buy_requests).toBe(1);

        // The socket comes back and the live tick stream is restored.
        fake.api.connection.readyState = 1;
        fake.connection_listeners.open.forEach(listener => listener());
        await sleep(40);
        fake.emitTick(3);
        await waitFor(() => getScannerTraderSnapshot().trades === 2, 2000, 'purchase after reconnect');
        expect(getScannerTraderSnapshot().running).toBe(true);
        fake.settle(5002, 'won');
        await waitFor(() => getScannerTraderSnapshot().wins === 2, 1000, 'second settlement');
    });

    it('reconciles a lost buy reply from the Deriv portfolio and never retries the purchase', async () => {
        mock_api_base.pip_sizes = { R_100: 2 };
        const fake = new FakeDerivServer({ stream_proposal_latency_ms: 2, buy_latency_ms: 5 });
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3, max_trades: 3 });
        await waitFor(() => scannerProposalStream.getFresh() !== null, 1000, 'prepared proposal');

        // Deriv accepted the purchase, but the buy reply was lost on the way back.
        fake.buy_failures.push('lost_after_create');
        fake.emitTick(1);
        await waitFor(() => getScannerTraderSnapshot().trades === 1, 1500, 'reconciled purchase recorded');

        const snapshot = getScannerTraderSnapshot();
        expect(fake.buy_requests).toBe(1);
        expect(fake.portfolio_requests).toBe(1);
        expect(snapshot.open_contracts).toBe(1);
        expect(snapshot.running).toBe(true);
        expect(snapshot.status_text).toContain('Contract 5001 bought');
        expect(snapshot.records[0].contract_id).toBe(5001);
        const diag = snapshot.diagnostics;
        expect(diag?.request_id).toBe('reconciled-portfolio');
        expect(diag?.outcome).toBe('confirmed');
        expect(diag?.contract_id).toBe(5001);

        // Settlement still comes from the normal contract update, and no retry was sent.
        fake.settle(5001, 'won');
        await waitFor(() => getScannerTraderSnapshot().wins === 1, 1000, 'settlement after reconciliation');
        const settled = getScannerTraderSnapshot();
        expect(fake.buy_requests).toBe(1);
        expect(settled.records[0].outcome).toBe('won');
        expect(settled.records[0].observed_digit).toBe(1);
        expect(settled.records[0].entry_spot).toBe(100.1);
        expect(settled.records[0].entry_digit).toBe(0);
        expect(settled.diagnostics?.entry_digit).toBe(0);
        expect(getExecutionMetrics().confirmed_purchases).toBe(1);
    });

    it('reconciles using the new Options API underlying_symbol portfolio field', async () => {
        const fake = new FakeDerivServer({ stream_proposal_latency_ms: 2, buy_latency_ms: 5 });
        fake.portfolio_use_underlying_symbol = true;
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3 });
        await waitFor(() => scannerProposalStream.getFresh() !== null, 1000, 'prepared proposal');

        fake.buy_failures.push('lost_after_create');
        fake.emitTick(1);
        await waitFor(() => getScannerTraderSnapshot().trades === 1, 1500, 'reconciled with underlying_symbol');
        const snapshot = getScannerTraderSnapshot();
        expect(fake.buy_requests).toBe(1);
        expect(fake.portfolio_requests).toBe(1);
        expect(snapshot.records[0].contract_id).toBe(5001);
        expect(snapshot.diagnostics?.request_id).toBe('reconciled-portfolio');
        expect(snapshot.error).toBe('');
    });

    it('polls the portfolio briefly when the new contract appears late', async () => {
        const fake = new FakeDerivServer({ stream_proposal_latency_ms: 2, buy_latency_ms: 5 });
        // Two portfolio replies do not show the contract yet; the third does.
        fake.portfolio_hidden_polls = 2;
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3 });
        await waitFor(() => scannerProposalStream.getFresh() !== null, 1000, 'prepared proposal');

        fake.buy_failures.push('lost_after_create');
        fake.emitTick(1);
        await waitFor(() => getScannerTraderSnapshot().trades === 1, 3000, 'late portfolio match');
        const snapshot = getScannerTraderSnapshot();
        expect(fake.buy_requests).toBe(1);
        expect(fake.portfolio_requests).toBe(3);
        expect(snapshot.records[0].contract_id).toBe(5001);
        expect(snapshot.diagnostics?.request_id).toBe('reconciled-portfolio');
        expect(snapshot.running).toBe(true);
    }, 8000);

    it('marks a lost purchase as unresolved and stops when no new contract appears', async () => {
        const fake = new FakeDerivServer({ stream_proposal_latency_ms: 2, buy_latency_ms: 5 });
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3 });
        await waitFor(() => scannerProposalStream.getFresh() !== null, 1000, 'prepared proposal');

        // The request never reached Deriv, so no contract exists in the portfolio.
        fake.buy_failures.push('lost_before_create');
        fake.emitTick(1);
        await waitFor(() => !getScannerTraderSnapshot().running, 5000, 'session stops as unresolved');

        const snapshot = getScannerTraderSnapshot();
        expect(fake.buy_requests).toBe(1);
        // The portfolio is checked several times before the outcome is marked unknown.
        expect(fake.portfolio_requests).toBe(5);
        expect(fake.contracts.size).toBe(0);
        expect(snapshot.trades).toBe(0);
        expect(snapshot.open_contracts).toBe(0);
        expect(snapshot.error).toContain('No new contract appeared in the Deriv portfolio');
        expect(snapshot.error).toContain('not confirmed');
        expect(snapshot.stop_reason).toContain('No new contract appeared in the Deriv portfolio');
        expect(snapshot.diagnostics?.outcome).toBe('rejected');
        expect(snapshot.diagnostics?.reject_reason).toContain('not confirmed');
        expect(getExecutionMetrics().confirmed_purchases).toBe(0);
    });

    it('stops as unresolved when the portfolio check times out, without a retry', async () => {
        const fake = new FakeDerivServer({ stream_proposal_latency_ms: 2, buy_latency_ms: 5 });
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3 });
        await waitFor(() => scannerProposalStream.getFresh() !== null, 1000, 'prepared proposal');

        fake.buy_failures.push('lost_before_create');
        fake.portfolio_hangs = true;
        fake.emitTick(1);
        await waitFor(() => !getScannerTraderSnapshot().running, 7000, 'portfolio timeout stop');

        const snapshot = getScannerTraderSnapshot();
        expect(fake.buy_requests).toBe(1);
        expect(fake.portfolio_requests).toBe(1);
        expect(snapshot.error).toContain('portfolio check did not reply in time');
        expect(snapshot.error).toContain('not confirmed');
        expect(snapshot.trades).toBe(0);
        expect(snapshot.records).toHaveLength(0);
    }, 12000);

    it('ignores known contracts and rejects an ambiguous portfolio match after a lost reply', async () => {
        const fake = new FakeDerivServer({ stream_proposal_latency_ms: 2, buy_latency_ms: 5 });
        await start(fake, { execution_speed: 'super', max_concurrent_contracts: 3 });
        await waitFor(() => scannerProposalStream.getFresh() !== null, 1000, 'prepared proposal');

        // First a normal purchase, then settle it. Contract 5001 is known to the session.
        fake.emitTick(1);
        await waitFor(() => getScannerTraderSnapshot().trades === 1, 1500, 'first purchase');
        fake.settle(5001, 'won');
        await waitFor(() => getScannerTraderSnapshot().wins === 1, 1000, 'first settlement');

        const now_sec = Math.floor(Date.now() / 1000);
        fake.portfolio_extra = [
            { contract_id: 5001, symbol: 'R_100', contract_type: 'DIGITOVER', purchase_time: now_sec },
            { contract_id: 6001, symbol: 'R_100', contract_type: 'DIGITOVER', purchase_time: now_sec },
            { contract_id: 6002, symbol: 'R_100', contract_type: 'DIGITOVER', purchase_time: now_sec },
        ];
        fake.buy_failures.push('lost_before_create');
        fake.emitTick(2);
        await waitFor(() => !getScannerTraderSnapshot().running, 1500, 'ambiguous match stops the session');

        const snapshot = getScannerTraderSnapshot();
        // Two buy requests: one for each signal tick. Nothing was retried.
        expect(fake.buy_requests).toBe(2);
        expect(snapshot.trades).toBe(1);
        expect(snapshot.open_contracts).toBe(0);
        expect(snapshot.error).toContain('not confirmed');
        expect(fake.contracts.has(6001)).toBe(false);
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
