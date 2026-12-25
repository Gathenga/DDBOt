import {
    beginExecutionSession,
    beginExecutionTiming,
    DEFAULT_MAX_OPEN_CONTRACTS,
    endExecutionSession,
    getExecutionMode,
    getExecutionStatsSnapshotForTests,
    getExecutionTimingSnapshot,
    getMaxOpenContracts,
    getQueuedSignalCount,
    getRetryDelayMs,
    markContractOpened,
    markContractSettled,
    markEligibleSignal,
    markExecutionStage,
    markExecutionTickProcessed,
    processIncomingTick,
    recordConcurrencySkip,
    recordPurchaseFailed,
    resetExecutionTiming,
    setExecutionMode,
    setMaxOpenContracts,
    setPurchasePending,
    takeQueuedSignal,
} from '../execution-mode';

describe('SLOW / FAST / SUPER execution modes', () => {
    beforeEach(() => {
        endExecutionSession();
        window.localStorage.clear();
        resetExecutionTiming();
        setExecutionMode('slow');
    });

    afterEach(() => {
        endExecutionSession();
    });

    it('stores the selected mode and defaults to SLOW', () => {
        expect(getExecutionMode()).toBe('slow');
        expect(setExecutionMode('fast')).toBe(true);
        expect(getExecutionMode()).toBe('fast');
        expect(window.localStorage.getItem('davies-execution-mode')).toBe('fast');
        expect(setExecutionMode('super')).toBe(true);
        expect(getExecutionMode()).toBe('super');
    });

    it('uses shorter retry waits in FAST and the shortest in SUPER', () => {
        setExecutionMode('slow');
        const slow = getRetryDelayMs(2);
        setExecutionMode('fast');
        const fast = getRetryDelayMs(2);
        setExecutionMode('super');
        const super_mode = getRetryDelayMs(2);
        expect(fast).toBeLessThan(slow);
        expect(super_mode).toBeLessThan(fast);
        expect(super_mode).toBeGreaterThan(0);
    });

    it('skips the first reference tick and then SLOW passes every unique tick once', () => {
        beginExecutionSession();
        const reference = processIncomingTick(100);
        expect(reference.unique).toBe(true);
        expect(reference.skipped).toBe(true);
        expect(reference.accepted).toBe(false);
        expect(processIncomingTick(101).accepted).toBe(true);
        expect(processIncomingTick(101).unique).toBe(false);
        expect(processIncomingTick(102).accepted).toBe(true);
        const stats = getExecutionStatsSnapshotForTests();
        expect(stats.signals_received).toBe(3);
        expect(stats.signals_skipped).toBe(1);
        expect(stats.signals_evaluated).toBe(0);
    });

    it('FAST follows skip one, capture one, skip one, capture one', () => {
        setExecutionMode('fast');
        beginExecutionSession();
        const decisions = [1, 2, 3, 4, 5, 6].map(epoch => processIncomingTick(epoch));
        expect(decisions.map(item => item.skipped)).toEqual([true, false, true, false, true, false]);
        expect(decisions.map(item => item.accepted)).toEqual([false, true, false, true, false, true]);
        expect(getExecutionStatsSnapshotForTests().signals_skipped).toBe(3);
    });

    it('SUPER skips the reference tick, then accepts every unique tick and queues ticks while a purchase is pending', () => {
        setExecutionMode('super');
        beginExecutionSession();
        const reference = processIncomingTick(9);
        expect(reference.accepted).toBe(false);
        expect(reference.skipped).toBe(true);
        expect(processIncomingTick(10).accepted).toBe(true);
        setPurchasePending(true);
        const during_purchase = processIncomingTick(11, 1000);
        expect(during_purchase.unique).toBe(true);
        expect(during_purchase.accepted).toBe(false);
        expect(during_purchase.queued).toBe(true);
        processIncomingTick(11, 1000);
        expect(processIncomingTick(12, 1100).queued).toBe(true);
        expect(getQueuedSignalCount()).toBe(2);
        expect(getExecutionStatsSnapshotForTests().queued_dropped).toBe(0);

        // No queued tick can be released while the purchase is still pending.
        expect(takeQueuedSignal()).toBeNull();
        setPurchasePending(false);
        expect(takeQueuedSignal()?.epoch).toBe(11);
        expect(takeQueuedSignal()?.epoch).toBe(12);
        expect(takeQueuedSignal()).toBeNull();
        expect(getExecutionStatsSnapshotForTests().queued_released).toBe(2);
    });

    it('refuses a mode change while a purchase is pending or a session is running', () => {
        setExecutionMode('fast');
        beginExecutionSession();
        setPurchasePending(true);
        expect(setExecutionMode('super')).toBe(false);
        expect(getExecutionMode()).toBe('fast');
        setPurchasePending(false);
        expect(setExecutionMode('super')).toBe(false);
        endExecutionSession();
        expect(setExecutionMode('super')).toBe(true);
        expect(getExecutionMode()).toBe('super');
    });

    it('ends the session immediately and discards queued ticks', () => {
        setExecutionMode('super');
        beginExecutionSession();
        // First unique tick is the reference tick and is skipped.
        processIncomingTick(19);
        setPurchasePending(true);
        processIncomingTick(20);
        expect(getQueuedSignalCount()).toBe(1);
        endExecutionSession();
        expect(getQueuedSignalCount()).toBe(0);
        expect(processIncomingTick(21).unique).toBe(false);
        expect(getExecutionStatsSnapshotForTests().purchase_pending).toBe(false);
    });

    it('records tick received, tick processed, proposal and purchase stages', () => {
        setExecutionMode('super');
        beginExecutionSession();
        const start = beginExecutionTiming();
        expect(start.mode).toBe('super');
        // Reference tick (skipped), then the next eligible tick is evaluated.
        processIncomingTick(49, 9000);
        processIncomingTick(50, 10000);
        const processed = markExecutionTickProcessed(50, 10020);
        expect(processed?.tick_received_at).toBe(10000);
        expect(processed?.tick_processed_at).toBe(10020);
        expect(processed?.signal_detected_at).toBe(10000);
        const first = markExecutionStage('proposal_requested');
        expect(first?.proposal_requested_at).not.toBeNull();
        markExecutionStage('proposal_received');
        markExecutionStage('purchase_requested');
        const done = markExecutionStage('purchase_confirmed');
        expect(done?.purchase_confirmed_at).not.toBeNull();
        expect(done?.total_latency_ms).not.toBeNull();
        expect(done?.total_latency_ms as number).toBeGreaterThanOrEqual(0);
        const snapshot = getExecutionTimingSnapshot();
        expect(snapshot.current?.purchase_confirmed_at).not.toBeNull();
        expect(snapshot.history.find(item => item.mode === 'super')?.samples).toBe(1);
        expect(snapshot.stats.proposals_requested).toBe(1);
        expect(snapshot.stats.proposals_received).toBe(1);
        expect(snapshot.stats.purchases_requested).toBe(1);
        expect(snapshot.stats.purchases_confirmed).toBe(1);
    });

    it('stores a configurable concurrency limit within safe bounds', () => {
        expect(getMaxOpenContracts()).toBe(DEFAULT_MAX_OPEN_CONTRACTS);
        expect(setMaxOpenContracts(5)).toBe(5);
        expect(getMaxOpenContracts()).toBe(5);
        expect(window.localStorage.getItem('davies-max-open-contracts')).toBe('5');
        expect(setMaxOpenContracts(999)).toBe(10);
        expect(setMaxOpenContracts(0)).toBe(1);
    });

    it('tracks open contracts, settlements, concurrency skips and failures separately', () => {
        setExecutionMode('super');
        beginExecutionSession();
        markContractOpened('101');
        markContractOpened('102');
        expect(getExecutionStatsSnapshotForTests().open_contracts).toBe(2);
        markContractSettled('101', 5000);
        const stats = getExecutionStatsSnapshotForTests();
        expect(stats.open_contracts).toBe(1);
        expect(stats.settlements).toBe(1);
        expect(stats.last_settlement_at).toBe(5000);
        markEligibleSignal();
        recordConcurrencySkip();
        recordPurchaseFailed();
        const next = getExecutionStatsSnapshotForTests();
        expect(next.eligible_signals).toBe(1);
        expect(next.concurrency_skipped).toBe(1);
        expect(next.purchases_failed).toBe(1);
        markContractSettled('101', 6000);
        expect(getExecutionStatsSnapshotForTests().open_contracts).toBe(1);
        expect(getExecutionStatsSnapshotForTests().settlements).toBe(1);
    });

    it('records the interval between consecutive purchase confirmations', () => {
        jest.spyOn(Date, 'now').mockReturnValue(1000);
        setExecutionMode('super');
        beginExecutionSession();
        processIncomingTick(1, 900);
        beginExecutionTiming();
        markExecutionTickProcessed(1, 950);
        markExecutionStage('purchase_requested');
        markExecutionStage('purchase_confirmed');
        jest.spyOn(Date, 'now').mockReturnValue(3000);
        processIncomingTick(2, 2900);
        beginExecutionTiming();
        markExecutionTickProcessed(2, 2950);
        markExecutionStage('purchase_requested');
        markExecutionStage('purchase_confirmed');
        const snapshot = getExecutionTimingSnapshot();
        expect(snapshot.current?.purchase_interval_ms).toBe(2000);
        expect(snapshot.stats.average_confirmation_interval_ms).toBe(2000);
        jest.restoreAllMocks();
    });
});
