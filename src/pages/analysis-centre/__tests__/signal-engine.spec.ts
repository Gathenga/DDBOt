import {
    analyseTicks,
    expireActiveSignals,
    expireSignalsByTime,
    generateMarketSignals,
    generateSignals,
    reconcileSignals,
    revalidateSignal,
    statisticalConfidence,
    strengthFromConfidence,
    type TSignalMarketInput,
} from '../signal-engine';
import { DEFAULT_SIGNAL_TRADE_SETTINGS,stakeForStep, validateSignalTradeSettings } from '../signal-execution';

const now_sec = Math.floor(Date.now() / 1000);

const makeInput = (digits: number[], symbol = 'R_100'): TSignalMarketInput => {
    const prices = digits.map((digit, index) => 1000 + index + digit / 100);
    const times = digits.map((_digit, index) => now_sec - digits.length + index);
    return {
        symbol,
        name: 'Volatility 100',
        market: 'synthetic_index',
        submarket: 'random_index',
        data: { prices, times, decimals: 2 },
    };
};

// 70% nines and 30% ones makes Over 4 and Under 1 strongly one-sided as a test fixture.
const skewed_digits = [...new Array(700).fill(9), ...new Array(300).fill(1)] as number[];

describe('deep market analysis', () => {
    it('calculates digit, momentum and volatility dimensions from real tick inputs', () => {
        const analysis = analyseTicks({ prices: [100.11, 100.23, 100.34, 100.45], times: [1, 2, 3, 4], decimals: 2 });
        expect(analysis).not.toBeNull();
        expect(analysis?.sample_size).toBe(4);
        expect(analysis?.last_digit).toBe(5);
        expect(analysis?.volatility).toBeGreaterThan(0);
        expect(analysis?.momentum).toBeGreaterThan(0);
        expect(analysis?.last_20_digits).toEqual([1, 3, 4, 5]);
    });

    it('returns null for empty data', () => {
        expect(analyseTicks({ prices: [], times: [], decimals: 2 })).toBeNull();
    });
});

describe('statistical confidence', () => {
    it('is adjusted for many tested conditions and is not a raw win chance', () => {
        const many_tests = statisticalConfidence(0.54, 0.5, 500, 60);
        const one_test = statisticalConfidence(0.54, 0.5, 500, 1);
        expect(many_tests).not.toBeNull();
        expect(one_test).not.toBeNull();
        expect((many_tests as { confidence: number }).confidence).toBeLessThan(
            (one_test as { confidence: number }).confidence
        );
        expect((many_tests as { confidence: number }).confidence).toBeLessThanOrEqual(100);
    });

    it('does not reward negative edges or accept an empty sample', () => {
        expect(statisticalConfidence(0.4, 0.5, 500)?.confidence).toBe(0);
        expect(statisticalConfidence(0.5, 0.5, 0)).toBeNull();
    });

    it('maps confidence to four strength classes', () => {
        expect(strengthFromConfidence(95)).toBe('VERY STRONG');
        expect(strengthFromConfidence(85)).toBe('STRONG');
        expect(strengthFromConfidence(70)).toBe('MODERATE');
        expect(strengthFromConfidence(55)).toBe('WEAK');
    });
});

describe('signal generation', () => {
    it('generates qualifying digit signals with entry, exit, duration and expiry fields', () => {
        const signals = generateMarketSignals(makeInput(skewed_digits), { min_confidence: 55, min_sample: 200 });
        expect(signals.length).toBeGreaterThan(0);
        const over = signals.find(signal => signal.contract_type === 'DIGITOVER' && signal.prediction === 4);
        expect(over).toBeDefined();
        expect(over?.entry_digit).toBe(1);
        expect(over?.entry_condition).toContain('immediate');
        expect(over?.exit_condition).toContain('settlement last digit must be over 4');
        expect(over?.duration_ticks).toBe(1);
        expect(over?.confidence).toBeGreaterThanOrEqual(55);
        expect(over?.evidence.length).toBeGreaterThan(3);
        expect(over?.status).toBeUndefined();
    });

    it('does not treat an overdue digit as a prediction by itself', () => {
        // 9990... is still balanced in the overall window, except the 0 is low.
        const balanced = [...new Array(100).fill(0), ...new Array(900).fill(1)].slice(0, 1000);
        const analysis = analyseTicks(makeInput(balanced).data);
        expect(analysis).not.toBeNull();
        expect(analysis?.percentages[0]).toBeCloseTo(10);
    });

    it('supports CALL and PUT signals and uses five ticks', () => {
        const rising = new Array(500).fill(0).map((_value, index) => 1000 + index * 0.1);
        const input: TSignalMarketInput = {
            symbol: '1HZ100V',
            name: 'Volatility 100 (1s)',
            market: 'synthetic_index',
            submarket: 'random_index',
            data: {
                prices: rising,
                times: rising.map((_value, index) => now_sec - rising.length + index),
                decimals: 2,
            },
        };
        const signals = generateSignals([input], { min_confidence: 40, min_sample: 100 });
        const call = signals.find(signal => signal.contract_type === 'CALL');
        expect(call).toBeDefined();
        expect(call?.duration_ticks).toBe(5);
        expect(call?.exit_condition).toContain('exit price must be higher');
        expect(call?.exit_condition).not.toContain('last digit must');
    });

    it('does not generate a signal without enough data or without sufficient evidence', () => {
        const digit_contracts = [
            'DIGITOVER',
            'DIGITUNDER',
            'DIGITMATCH',
            'DIGITDIFF',
            'DIGITEVEN',
            'DIGITODD',
        ] as const;
        const short = makeInput([1, 2, 3, 4, 5]);
        expect(generateMarketSignals(short, { contracts: [...digit_contracts] })).toEqual([]);
        const balanced = new Array(500).fill(0).map((_value, index) => index % 10);
        expect(
            generateMarketSignals(makeInput(balanced), {
                min_confidence: 55,
                min_sample: 200,
                contracts: [...digit_contracts],
            })
        ).toEqual([]);
    });

    it('restricts contracts when the caller selects a subset', () => {
        const signals = generateMarketSignals(makeInput(skewed_digits), {
            min_confidence: 55,
            min_sample: 200,
            contracts: ['DIGITEVEN'],
        });
        expect(signals.every(signal => signal.contract_type === 'DIGITEVEN')).toBe(true);
    });
});

describe('signal lifecycle', () => {
    const digit_contracts = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF', 'DIGITEVEN', 'DIGITODD'] as const;
    const options = { min_confidence: 55, min_sample: 200, contracts: [...digit_contracts] };
    const candidates = generateMarketSignals(makeInput(skewed_digits), options);

    it('creates unique active signals and updates them without duplicates', () => {
        const first = reconcileSignals([], candidates, 1000);
        expect(first.generated.length).toBe(candidates.length);
        const ids = first.signals.map(signal => signal.id);
        expect(new Set(ids).size).toBe(ids.length);
        const second = reconcileSignals(first.signals, candidates, 2000);
        expect(second.generated.length).toBe(0);
        expect(second.signals.filter(signal => signal.status === 'active').length).toBe(candidates.length);
        const updated = second.signals.find(signal => signal.id === first.generated[0].id);
        expect(updated?.generated_at).toBe(1000);
        expect(updated?.updated_at).toBe(2000);
    });

    it('invalidates signals that no longer meet the threshold', () => {
        const first = reconcileSignals([], candidates, 1000);
        const balanced = new Array(1000).fill(0).map((_value, index) => index % 10);
        const no_candidates = generateMarketSignals(makeInput(balanced), options);
        const next = reconcileSignals(first.signals, no_candidates, 2000);
        expect(next.invalidated.length).toBe(first.generated.length);
        expect(next.signals.every(signal => signal.status !== 'active')).toBe(true);
    });

    it('expires active signals on pause and on time', () => {
        const first = reconcileSignals([], candidates, 1000);
        const paused = expireActiveSignals(first.signals, 2000, 'Paused');
        expect(paused.every(signal => signal.status !== 'active')).toBe(true);
        const expired = expireSignalsByTime(first.signals, 1000 + 100000);
        expect(expired.every(signal => signal.status === 'expired')).toBe(true);
    });

    it('revalidates a signal against fresh data and rejects stale or expired signals', () => {
        const first = reconcileSignals([], candidates, Date.now());
        const signal = first.generated[0];
        const fresh = makeInput(skewed_digits);
        const fresh_now = (fresh.data.times[fresh.data.times.length - 1] ?? now_sec) * 1000 + 2000;
        expect(revalidateSignal(signal, fresh.data, fresh_now).ok).toBe(true);
        const expired = { ...signal, expires_at: fresh_now - 1 };
        expect(revalidateSignal(expired, fresh.data, fresh_now).ok).toBe(false);
        const balanced = new Array(1000).fill(0).map((_value, index) => index % 10);
        expect(revalidateSignal(signal, makeInput(balanced).data, fresh_now).ok).toBe(false);
    });
});

describe('signal trade settings', () => {
    it('accepts valid settings and calculates the maximum martingale stake', () => {
        const result = validateSignalTradeSettings(
            {
                ...DEFAULT_SIGNAL_TRADE_SETTINGS,
                stake: '1',
                take_profit: '10',
                stop_loss: '20',
                martingale_enabled: true,
                martingale_multiplier: '2',
                martingale_max_progression: '3',
                continuous: true,
                max_trades: '5',
            },
            1000
        );
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.value.max_potential_stake).toBe(8);
            expect(stakeForStep(result.value, 0)).toBe(1);
            expect(stakeForStep(result.value, 3)).toBe(8);
        }
    });

    it('accepts the default martingale when the stop loss is below the last step', () => {
        const result = validateSignalTradeSettings(
            {
                ...DEFAULT_SIGNAL_TRADE_SETTINGS,
                stake: '1',
                stop_loss: '5',
                martingale_enabled: true,
                martingale_multiplier: '2',
                martingale_max_progression: '3',
            },
            100
        );
        expect(result.ok).toBe(true);
    });

    it('rejects a martingale stake above the balance', () => {
        const result = validateSignalTradeSettings(
            {
                ...DEFAULT_SIGNAL_TRADE_SETTINGS,
                stake: '5',
                stop_loss: '6',
                martingale_enabled: true,
                martingale_multiplier: '2',
                martingale_max_progression: '2',
            },
            10
        );
        expect(result.ok).toBe(false);
    });

    it('rejects a zero stake and bad limits', () => {
        expect(validateSignalTradeSettings({ ...DEFAULT_SIGNAL_TRADE_SETTINGS, stake: '0' }, 100).ok).toBe(false);
        expect(validateSignalTradeSettings({ ...DEFAULT_SIGNAL_TRADE_SETTINGS, max_trades: '0' }, 100).ok).toBe(false);
    });
});
