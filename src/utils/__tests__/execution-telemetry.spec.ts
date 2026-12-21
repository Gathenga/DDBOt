import {
    beginExecutionSession,
    beginExecutionTiming,
    endExecutionSession,
    getExecutionMetrics,
    getExecutionTimingSnapshot,
    markContractOpened,
    markContractSettled,
    markEligibleSignal,
    markExecutionRejected,
    markExecutionStage,
    markExecutionTickProcessed,
    markSignalGenerated,
    percentile,
    recordDuplicateRequest,
    recordMissedSignal,
    recordProposalReused,
    recordReconnect,
    recordSkippedEligibleTick,
    resetExecutionTiming,
    setExecutionMode,
    summariseLatency,
} from '../execution-mode';

describe('execution telemetry log and latency statistics', () => {
    beforeEach(() => {
        endExecutionSession();
        window.localStorage.clear();
        resetExecutionTiming();
        setExecutionMode('slow');
    });

    afterEach(() => {
        endExecutionSession();
    });

    it('calculates percentiles, average, median and p95', () => {
        expect(percentile([], 0.5)).toBeNull();
        expect(percentile([10], 0.5)).toBe(10);
        expect(percentile([10, 20, 30, 40, 50], 0.5)).toBe(30);
        expect(percentile([10, 20, 30, 40, 50], 0.95)).toBe(48);
        const summary = summariseLatency([10, 20, 30, 40, 50]);
        expect(summary.samples).toBe(5);
        expect(summary.average_ms).toBe(30);
        expect(summary.median_ms).toBe(30);
        expect(summary.p95_ms).toBe(48);
    });

    it('records a full trade log with stage timestamps and contract settlement', () => {
        const real_now = Date.now;
        const times = [1000, 1002, 1005, 1020, 1030, 1040, 1075];
        let call = 0;
        jest.spyOn(Date, 'now').mockImplementation(() => {
            const value = times[Math.min(call, times.length - 1)];
            call += 1;
            return value;
        });

        beginExecutionSession();
        beginExecutionTiming('super');
        markExecutionTickProcessed(500, 1000, undefined, {
            tick_id: 'R_100:500',
            server_epoch: 500,
            received_perf: 1000,
        });
        markSignalGenerated();
        markEligibleSignal();
        markExecutionStage('proposal_requested', { proposal_id: 'p-1', proposal_reused: true });
        markExecutionStage('proposal_received', { proposal_id: 'p-1' });
        markExecutionStage('purchase_requested', { request_id: 'buy-1' });
        markExecutionStage('purchase_confirmed', { contract_id: 9001, request_id: 'buy-1' });
        markContractOpened(9001);
        markContractSettled(9001, 1200);

        jest.restoreAllMocks();

        const snapshot = getExecutionTimingSnapshot();
        expect(snapshot.log).toHaveLength(1);
        const row = snapshot.log[0];
        expect(row.tick_id).toBe('R_100:500');
        expect(row.tick_server_epoch).toBe(500);
        expect(row.contract_id).toBe(9001);
        expect(row.proposal_id).toBe('p-1');
        expect(row.proposal_reused).toBe(true);
        expect(row.outcome).toBe('settled');
        expect(row.tick_received_at).toBe(1000);
        expect(row.purchase_confirmed_at).not.toBeNull();
        expect(row.contract_opened_at).not.toBeNull();
        expect(row.contract_settled_at).toBe(1200);
        expect(row.opened_to_settled_ms).not.toBeNull();
        expect(row.buy_ack_ms).not.toBeNull();
        expect(row.proposal_response_ms).not.toBeNull();
        const metrics = getExecutionMetrics();
        expect(metrics.confirmed_purchases).toBe(1);
        expect(metrics.confirmed_purchases).toBe(1);
        expect(metrics.signal_to_purchase.samples).toBe(1);
        expect(metrics.contract_open_to_settle.samples).toBe(1);
        expect(metrics.signal_to_purchase.average_ms).not.toBeNull();
        expect(metrics.signal_to_purchase.median_ms).not.toBeNull();
        expect(metrics.signal_to_purchase.p95_ms).not.toBeNull();
        expect(real_now).toBeDefined();
    });

    it('keeps rejected, missed, skipped, duplicate, reconnect and reused counters', () => {
        beginExecutionSession();
        beginExecutionTiming('super');
        markExecutionTickProcessed(1, 1000);
        markEligibleSignal();
        markExecutionRejected('PriceMoved');
        recordMissedSignal();
        recordSkippedEligibleTick();
        recordDuplicateRequest();
        recordReconnect();
        recordProposalReused();
        const metrics = getExecutionMetrics();
        expect(metrics.rejected_purchases).toBe(1);
        expect(metrics.missed_signals).toBe(1);
        expect(metrics.skipped_eligible_ticks).toBe(1);
        expect(metrics.duplicate_requests_blocked).toBe(1);
        expect(metrics.reconnects).toBe(1);
        expect(metrics.proposals_reused).toBe(1);
        expect(metrics.purchase_rejection_rate).toBe(1);
        expect(metrics.missed_signal_rate).toBe(1);
        expect(getExecutionTimingSnapshot().stats.rejected_purchases).toBe(1);
    });

    it('computes per-mode median and p95 history', () => {
        const real_now = Date.now;
        beginExecutionSession();
        setExecutionMode('super');
        const finish = (tick_at: number, buy_at: number) => {
            jest.spyOn(Date, 'now').mockReturnValue(tick_at);
            beginExecutionTiming('super');
            markExecutionTickProcessed(1, tick_at);
            jest.spyOn(Date, 'now').mockReturnValue(buy_at);
            markExecutionStage('purchase_requested');
            markExecutionStage('purchase_confirmed', { contract_id: tick_at });
            jest.restoreAllMocks();
        };
        finish(1000, 1100);
        finish(2000, 2150);
        finish(3000, 3100);
        finish(4000, 4500);
        jest.restoreAllMocks();
        void real_now;
        const super_history = getExecutionTimingSnapshot().history.find(item => item.mode === 'super');
        expect(super_history?.samples).toBe(4);
        expect(super_history?.median_latency_ms).toBe(125);
        expect(super_history?.p95_latency_ms).toBeGreaterThan(125);
    });
});
