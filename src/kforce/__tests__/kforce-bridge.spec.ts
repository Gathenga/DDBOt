import {
    beginKforceExclusive,
    endKforceExclusive,
    getKforceBridgeSnapshot,
    interceptBotBuilderPurchase,
    interceptKforceFromEngine,
    isKforceBuilderAction,
    isKforceExclusive,
    resetKforceBridgeForTests,
    runKforceBuilderAction,
    subscribeKforceSignals,
} from '../kforce-bridge';
import type { TKforceSignal } from '../kforce-types';

const base_input = {
    contract_type: 'DIGITEVEN',
    tick_epoch: 1700000000,
    symbol: 'R_100',
    stake: 1,
    duration: 5,
    duration_unit: 't',
    prediction: 4,
    currency: 'USD',
    pip_decimals: 2,
};

describe('K-FORCE signal bridge', () => {
    beforeEach(() => {
        resetKforceBridgeForTests();
    });

    afterEach(() => {
        endKforceExclusive();
        resetKforceBridgeForTests();
    });

    it('does nothing when K-FORCE does not hold exclusive control', () => {
        const listener = jest.fn();
        subscribeKforceSignals(listener);
        const result = interceptBotBuilderPurchase(base_input);
        expect(result).toEqual({ emitted: false, duplicate: false, signal_id: null });
        expect(listener).not.toHaveBeenCalled();
        expect(isKforceExclusive()).toBe(false);
    });

    it('emits one uniquely identified signal while K-FORCE is exclusive', () => {
        const listener = jest.fn();
        subscribeKforceSignals(listener);
        const session_id = beginKforceExclusive();
        const result = interceptBotBuilderPurchase(base_input);
        expect(result.emitted).toBe(true);
        expect(result.duplicate).toBe(false);
        expect(listener).toHaveBeenCalledTimes(1);
        const signal = listener.mock.calls[0][0] as TKforceSignal;
        expect(signal.signal_id).toBe(result.signal_id);
        expect(signal.signal_id).toContain(session_id);
        expect(signal.contract_type).toBe('DIGITEVEN');
        expect(signal.tick_epoch).toBe(1700000000);
        expect(signal.symbol).toBe('R_100');
        expect(signal.stake).toBe(1);
        expect(signal.duration).toBe(5);
        expect(signal.duration_unit).toBe('t');
        expect(signal.prediction).toBe(4);
        expect(signal.currency).toBe('USD');
        expect(signal.pip_decimals).toBe(2);
        expect(getKforceBridgeSnapshot().signals_emitted).toBe(1);
        expect(getKforceBridgeSnapshot().exclusive).toBe(true);
    });

    it('blocks the same tick signal for the same contract type (duplicate protection)', () => {
        const listener = jest.fn();
        subscribeKforceSignals(listener);
        beginKforceExclusive();
        const first = interceptBotBuilderPurchase(base_input);
        const second = interceptBotBuilderPurchase(base_input);
        expect(first.emitted).toBe(true);
        expect(second).toEqual({ emitted: false, duplicate: true, signal_id: null });
        expect(listener).toHaveBeenCalledTimes(1);
        expect(getKforceBridgeSnapshot().duplicates_blocked).toBe(1);
    });

    it('allows a different contract type on the same tick and the same type on a new tick', () => {
        const listener = jest.fn();
        subscribeKforceSignals(listener);
        beginKforceExclusive();
        const a = interceptBotBuilderPurchase({ ...base_input, contract_type: 'DIGITEVEN' });
        const b = interceptBotBuilderPurchase({ ...base_input, contract_type: 'DIGITODD' });
        const c = interceptBotBuilderPurchase({ ...base_input, tick_epoch: 1700000001 });
        expect(listener).toHaveBeenCalledTimes(3);
        expect(new Set([a.signal_id, b.signal_id, c.signal_id]).size).toBe(3);
        const signals = listener.mock.calls.map(call => call[0] as TKforceSignal);
        expect(signals[1].contract_type).toBe('DIGITODD');
        expect(signals[2].tick_epoch).toBe(1700000001);
        expect(signals[1].sequence).toBeGreaterThan(signals[0].sequence);
    });

    it('stops emitting and restores the Bot Builder when K-FORCE ends exclusive control', () => {
        const listener = jest.fn();
        subscribeKforceSignals(listener);
        beginKforceExclusive();
        endKforceExclusive();
        const result = interceptBotBuilderPurchase(base_input);
        expect(result.emitted).toBe(false);
        expect(listener).not.toHaveBeenCalled();
        expect(isKforceExclusive()).toBe(false);
        expect(getKforceBridgeSnapshot().exclusive).toBe(false);
    });

    it('reads the live signal from the real Bot Builder trade engine shape', () => {
        const listener = jest.fn();
        subscribeKforceSignals(listener);
        beginKforceExclusive();
        const engine = {
            store: { getState: () => ({ scope: 'BEFORE_PURCHASE', proposalsReady: true, newTick: 1700000123 }) },
            tradeOptions: {
                amount: '0.5',
                currency: 'USD',
                symbol: 'R_75',
                duration: 3,
                duration_unit: 't',
                prediction: 6,
                contractTypes: ['DIGITOVER', 'DIGITUNDER'],
            },
            options: { symbol: 'R_75' },
            getPipSize: () => 4,
        };
        const result = interceptKforceFromEngine(engine, 'DIGITOVER');
        expect(result.emitted).toBe(true);
        const signal = listener.mock.calls[0][0] as TKforceSignal;
        expect(signal.contract_type).toBe('DIGITOVER');
        expect(signal.tick_epoch).toBe(1700000123);
        expect(signal.symbol).toBe('R_75');
        expect(signal.stake).toBe(0.5);
        expect(signal.duration).toBe(3);
        expect(signal.prediction).toBe(6);
        expect(signal.pip_decimals).toBe(4);
    });

    it('marks K-FORCE internal Bot Builder actions so the store does not block them', () => {
        expect(isKforceBuilderAction()).toBe(false);
        let inside = false;
        const value = runKforceBuilderAction(() => {
            inside = isKforceBuilderAction();
            return 42;
        });
        expect(value).toBe(42);
        expect(inside).toBe(true);
        expect(isKforceBuilderAction()).toBe(false);
    });
});
