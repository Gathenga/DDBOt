import {
    beginExecutionTiming,
    getExecutionMode,
    getExecutionTimingSnapshot,
    getRetryDelayMs,
    markExecutionStage,
    resetExecutionTiming,
    setExecutionMode,
} from '../execution-mode';

describe('FAST / SLOW execution mode', () => {
    beforeEach(() => {
        window.localStorage.clear();
        resetExecutionTiming();
        setExecutionMode('slow');
    });

    it('stores the selected mode and defaults to SLOW', () => {
        expect(getExecutionMode()).toBe('slow');
        setExecutionMode('fast');
        expect(getExecutionMode()).toBe('fast');
        expect(window.localStorage.getItem('davies-execution-mode')).toBe('fast');
    });

    it('uses a shorter retry wait in FAST mode', () => {
        setExecutionMode('fast');
        const fast = getRetryDelayMs(2);
        setExecutionMode('slow');
        const slow = getRetryDelayMs(2);
        expect(fast).toBeLessThan(slow);
        expect(fast).toBeGreaterThan(0);
        expect(slow).toBeGreaterThan(0);
    });

    it('records each stage and the signal-to-purchase latency', () => {
        setExecutionMode('fast');
        const start = beginExecutionTiming();
        expect(start.mode).toBe('fast');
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
        expect(snapshot.history.find(item => item.mode === 'fast')?.samples).toBe(1);
    });
});
