import {
    analyseMarket,
    appendTickToSeries,
    buildDigitBotXml,
    calculateDigitStats,
    calculateOverUnder,
    digitFromPrice,
    digitsFromPrices,
    evaluateSignal,
    evidenceLabel,
    evidenceStrength,
    expectedOverRate,
    expectedUnderRate,
    formatPercent,
    freshnessLabel,
    getDigitCategory,
    pickBestMarket,
} from '../analysis-utils';

const repeat = (digit: number, count: number) => new Array(count).fill(digit) as number[];

describe('live tick series', () => {
    it('appends a new tick and keeps the rolling window size', () => {
        const series = { prices: [1.1, 1.2], times: [100, 101], decimals: 1 };
        const next = appendTickToSeries(series, 1.3, 102, 2);
        expect(next.prices).toEqual([1.2, 1.3]);
        expect(next.times).toEqual([101, 102]);
    });

    it('ignores an old or invalid tick', () => {
        const series = { prices: [1.1], times: [100], decimals: 1 };
        expect(appendTickToSeries(series, 1.2, 100, 5)).toBe(series);
        expect(appendTickToSeries(series, Number.NaN, 101, 5)).toBe(series);
    });
});

describe('digit extraction', () => {
    it('reads the last digit with the pip size', () => {
        expect(digitFromPrice(1234.56, 2)).toBe(6);
        expect(digitFromPrice(1234.5, 2)).toBe(0);
        expect(digitFromPrice(1.2345, 4)).toBe(5);
    });

    it('returns null for a bad price', () => {
        expect(digitFromPrice(Number.NaN, 2)).toBeNull();
    });

    it('drops invalid prices from a list', () => {
        expect(digitsFromPrices([1.11, Number.NaN, 2.23], 2)).toEqual([1, 3]);
    });
});

describe('digit statistics', () => {
    it('counts digits and percentages', () => {
        const stats = calculateDigitStats([1, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(stats.sample_size).toBe(10);
        expect(stats.counts[1]).toBe(2);
        expect(stats.percentages[1]).toBeCloseTo(20);
        expect(stats.most).toBe(1);
        expect(stats.least).toBe(0);
    });

    it('splits even and odd digits', () => {
        const stats = calculateDigitStats([0, 1, 2, 3]);
        expect(stats.even).toBe(2);
        expect(stats.odd).toBe(2);
    });

    it('keeps the first and last tick time', () => {
        const stats = calculateDigitStats([1, 2, 3], [100, 200, 300]);
        expect(stats.first_time).toBe(100);
        expect(stats.last_time).toBe(300);
        expect(stats.last_digit).toBe(3);
    });

    it('handles an empty sample without dividing by zero', () => {
        const stats = calculateDigitStats([]);
        expect(stats.sample_size).toBe(0);
        expect(stats.percentages.every(value => value === 0)).toBe(true);
        expect(stats.last_digit).toBeNull();
    });
});

describe('over and under rates', () => {
    it('uses the correct even-chance rates', () => {
        expect(expectedOverRate(1)).toBeCloseTo(0.8);
        expect(expectedOverRate(4)).toBeCloseTo(0.5);
        expect(expectedUnderRate(8)).toBeCloseTo(0.8);
        expect(expectedUnderRate(6)).toBeCloseTo(0.6);
    });

    it('counts digits over and under the barriers', () => {
        const stats = calculateOverUnder([0, 1, 4, 5, 9], 4, 6);
        expect(stats.over_count).toBe(2);
        expect(stats.under_count).toBe(4);
        expect(stats.over_rate).toBeCloseTo(0.4);
        expect(stats.under_rate).toBeCloseTo(0.8);
    });
});

describe('evidence strength', () => {
    it('is zero without a sample', () => {
        expect(evidenceStrength(0, 0.1)).toBe(0);
    });

    it('grows with the sample and the edge', () => {
        expect(evidenceStrength(100, 0.01)).toBeLessThan(evidenceStrength(500, 0.01));
        expect(evidenceStrength(500, 0.01)).toBeLessThan(evidenceStrength(500, 0.08));
        expect(evidenceStrength(500, 0.2)).toBe(100);
    });

    it('labels the score', () => {
        expect(evidenceLabel(10)).toBe('Weak');
        expect(evidenceLabel(50)).toBe('Moderate');
        expect(evidenceLabel(80)).toBe('Strong');
    });
});

describe('market analysis', () => {
    const digits = [...repeat(9, 40), ...repeat(0, 10)];

    it('picks the side with the larger edge', () => {
        const scan = analyseMarket(
            { symbol: 'R_100', name: 'Volatility 100', market: 'synthetic_index', submarket: 'random_index', digits },
            4,
            6
        );
        expect(scan.best_side).toBe('over');
        expect(scan.suggested_contract).toBe('DIGITOVER');
        expect(scan.sample_size).toBe(50);
        expect(scan.reason).toContain('50 ticks');
    });

    it('returns null when no market meets the limits', () => {
        const scan = analyseMarket(
            { symbol: 'R_100', name: 'Volatility 100', market: 'synthetic_index', submarket: 'random_index', digits },
            4,
            6
        );
        expect(pickBestMarket([scan], 200, 0.03)).toBeNull();
    });

    it('returns the best valid market', () => {
        const strong = analyseMarket(
            {
                symbol: 'R_50',
                name: 'Volatility 50',
                market: 'synthetic_index',
                submarket: 'random_index',
                digits: [...repeat(9, 90), ...repeat(0, 10)],
            },
            4,
            6
        );
        const weak = analyseMarket(
            { symbol: 'R_100', name: 'Volatility 100', market: 'synthetic_index', submarket: 'random_index', digits },
            4,
            6
        );
        expect(pickBestMarket([weak, strong], 50, 0.03)?.symbol).toBe('R_50');
    });
});

describe('signal evaluation', () => {
    const digits = [...repeat(9, 30), ...repeat(1, 70)];

    it('evaluates an over signal', () => {
        const result = evaluateSignal({ digits, contract_type: 'DIGITOVER', barrier: 4 });
        expect(result?.observed_count).toBe(30);
        expect(result?.observed_rate).toBeCloseTo(0.3);
        expect(result?.expected_rate).toBeCloseTo(0.5);
        expect(result?.edge).toBeCloseTo(-0.2);
        expect(result?.limitations.length).toBeGreaterThan(2);
    });

    it('evaluates an even signal', () => {
        const result = evaluateSignal({ digits: [0, 1, 2, 3], contract_type: 'DIGITEVEN', barrier: 0 });
        expect(result?.observed_count).toBe(2);
        expect(result?.expected_rate).toBe(0.5);
    });

    it('evaluates a matches signal', () => {
        const result = evaluateSignal({ digits: [5, 5, 1], contract_type: 'DIGITMATCH', barrier: 5 });
        expect(result?.observed_count).toBe(2);
        expect(result?.expected_rate).toBeCloseTo(0.1);
    });

    it('returns null for an unknown contract type or no data', () => {
        expect(evaluateSignal({ digits, contract_type: 'CALL', barrier: 4 })).toBeNull();
        expect(evaluateSignal({ digits: [], contract_type: 'DIGITOVER', barrier: 4 })).toBeNull();
    });
});

describe('bot XML', () => {
    it('builds a digit bot with the chosen settings', () => {
        const xml = buildDigitBotXml({
            symbol: 'R_100',
            market: 'synthetic_index',
            submarket: 'random_index',
            contract_type: 'DIGITOVER',
            prediction: 4,
            stake: 2.5,
            duration: 5,
            duration_unit: 't',
            currency: 'USD',
        });
        expect(xml).toContain('<field name="SYMBOL_LIST">R_100</field>');
        expect(xml).toContain('<field name="TRADETYPE_LIST">overunder</field>');
        expect(xml).toContain('<field name="PURCHASE_LIST">DIGITOVER</field>');
        expect(xml).toContain('<field name="NUM">2.5</field>');
        expect(xml).toContain('<field name="NUM">4</field>');
    });

    it('clamps the prediction and escapes the symbol', () => {
        const xml = buildDigitBotXml({
            symbol: 'R&100',
            market: 'synthetic_index',
            submarket: 'random_index',
            contract_type: 'DIGITUNDER',
            prediction: 42,
            stake: 1,
            duration: 5,
            duration_unit: 't',
            currency: 'USD',
        });
        expect(xml).toContain('R&amp;100');
        expect(xml).toContain('<field name="NUM">9</field>');
    });
});

describe('small helpers', () => {
    it('formats percentages', () => {
        expect(formatPercent(0.1234)).toBe('12.3%');
        expect(formatPercent(Number.NaN)).toBe('0.0%');
    });

    it('labels data freshness', () => {
        const now = 1_700_000_000_000;
        expect(freshnessLabel(null, now)).toBe('Unknown');
        expect(freshnessLabel(now / 1000 - 30, now)).toBe('30s ago');
        expect(freshnessLabel(now / 1000 - 300, now)).toBe('5m ago');
    });

    it('finds a digit category', () => {
        expect(getDigitCategory('over-3-under-6')?.over).toBe(3);
        expect(getDigitCategory('missing')).toBeUndefined();
    });
});
