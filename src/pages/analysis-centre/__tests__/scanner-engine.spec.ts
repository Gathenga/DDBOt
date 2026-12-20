import {
    conditionMatches,
    evaluateMarket,
    getScannerStrategy,
    recommendMarket,
    SCANNER_HIGH_CONFIDENCE,
    SCANNER_NO_OPPORTUNITY_TEXT,
    wilsonInterval,
    type TScannerMarketInput,
} from '../scanner-engine';

const now_ms = 1_800_000_000_000;
const fresh_time = Math.floor(now_ms / 1000) - 5;

const makeInput = (digits: number[], symbol = 'R_75'): TScannerMarketInput => ({
    symbol,
    name: 'Volatility 75 Index',
    market: 'synthetic_index',
    submarket: 'random_index',
    digits,
    times: digits.map((_, index) => fresh_time - (digits.length - 1 - index)),
    prices: digits.map(digit => 1000 + digit / 1000),
});

describe('scanner engine', () => {
    it('matches OVER and UNDER conditions at the exact barrier', () => {
        expect(conditionMatches(3, 'over', 2)).toBe(true);
        expect(conditionMatches(2, 'over', 2)).toBe(false);
        expect(conditionMatches(6, 'under', 7)).toBe(true);
        expect(conditionMatches(7, 'under', 7)).toBe(false);
    });

    it('keeps OVER 2 and UNDER 7 as selectable strategies', () => {
        expect(getScannerStrategy('over-2').label).toBe('OVER 2');
        expect(getScannerStrategy('under-7').label).toBe('UNDER 7');
        expect(getScannerStrategy('over-2').contract_type).toBe('DIGITOVER');
        expect(getScannerStrategy('under-7').contract_type).toBe('DIGITUNDER');
    });

    it('computes a conservative Wilson interval that widens for small samples', () => {
        const small = wilsonInterval(9, 10);
        const large = wilsonInterval(900, 1000);
        expect(small.lower).toBeLessThan(0.6);
        expect(large.lower).toBeGreaterThan(0.87);
        expect(large.lower).toBeLessThan(0.9);
    });

    it('still ranks and allows loading a fair OVER 2 market with no measured edge', () => {
        // 70% wins: the fair rate for OVER 2. No real edge, but the market stays selectable.
        const digits = Array.from({ length: 500 }, (_, index) => (index % 10 === 0 || index % 10 === 1 || index % 10 === 2 ? 2 : 9));
        const scan = evaluateMarket(makeInput(digits), getScannerStrategy('over-2'), now_ms);
        expect(scan.sample_size).toBe(500);
        expect(scan.out_of_sample_rate).toBeCloseTo(0.7, 1);
        expect(scan.high_confidence).toBe(false);
        expect(scan.quality).toBe('no_edge');
        expect(scan.suitable).toBe(true);
        const result = recommendMarket([scan]);
        expect(result.best?.symbol).toBe('R_75');
        expect(result.message).not.toBe(SCANNER_NO_OPPORTUNITY_TEXT);
        expect(result.ranked[0].suitable).toBe(true);
    });

    it('rejects a short sample even when every tick matched', () => {
        const scan = evaluateMarket(makeInput(new Array(40).fill(9)), getScannerStrategy('over-2'), now_ms);
        expect(scan.quality).toBe('insufficient_data');
        expect(scan.suitable).toBe(false);
        expect(scan.high_confidence).toBe(false);
    });

    it('recommends a market only when out-of-sample evidence is genuinely strong', () => {
        // 97% of validation ticks are above 2 over a 500-tick sample.
        const digits = Array.from({ length: 500 }, (_, index) => (index % 34 === 0 ? 1 : 8));
        const scan = evaluateMarket(makeInput(digits), getScannerStrategy('over-2'), now_ms);
        expect(scan.validation_size).toBe(150);
        expect(scan.out_of_sample_rate).toBeGreaterThan(0.95);
        expect(scan.confidence).toBeGreaterThanOrEqual(SCANNER_HIGH_CONFIDENCE);
        expect(scan.high_confidence).toBe(true);
        const result = recommendMarket([scan]);
        expect(result.best?.symbol).toBe('R_75');
        expect(result.high_confidence).toBe(true);
    });

    it('ranks stronger evidence first and flags stale data', () => {
        const strong = evaluateMarket(
            makeInput(Array.from({ length: 500 }, (_, index) => (index % 34 === 0 ? 1 : 8)), 'R_75'),
            getScannerStrategy('over-2'),
            now_ms
        );
        const stale_input = makeInput(Array.from({ length: 500 }, () => 8), 'R_100');
        stale_input.times = stale_input.times?.map(time => time - 600);
        const stale = evaluateMarket(stale_input, getScannerStrategy('over-2'), now_ms);
        expect(stale.fresh).toBe(false);
        expect(stale.high_confidence).toBe(false);
        const result = recommendMarket([stale, strong]);
        expect(result.ranked[0].symbol).toBe('R_75');
        expect(result.best?.symbol).toBe('R_75');
        expect(stale.suitable).toBe(false);
    });

    it('ranks the strongest market first even when confidence is below 90%', () => {
        // 82% validation wins for OVER 2 (even-chance 70%): a supported edge
        // with conservative confidence around 75%, below the old 90% bar.
        const digits = Array.from({ length: 500 }, (_, index) => (index % 50 < 41 ? 8 : 2));
        const scan = evaluateMarket(makeInput(digits), getScannerStrategy('over-2'), now_ms);
        expect(scan.suitable).toBe(true);
        expect(scan.high_confidence).toBe(false);
        expect(scan.confidence).toBeLessThan(SCANNER_HIGH_CONFIDENCE);
        expect(scan.confidence).toBeGreaterThan(70);
        const result = recommendMarket([scan]);
        expect(result.best?.symbol).toBe('R_75');
        expect(result.high_confidence).toBe(false);
        expect(result.message).not.toBe(SCANNER_NO_OPPORTUNITY_TEXT);
    });

    it('keeps every OVER 1-4 and UNDER 4-8 strategy selectable with enough fresh data', () => {
        const digits = Array.from({ length: 300 }, (_, index) => index % 10);
        ['over-1', 'over-2', 'over-3', 'over-4', 'under-4', 'under-5', 'under-6', 'under-7', 'under-8'].forEach(id => {
            const scan = evaluateMarket(makeInput(digits), getScannerStrategy(id), now_ms);
            expect(scan.suitable).toBe(true);
            expect(scan.quality).not.toBe('insufficient_data');
        });
    });

    it('distinguishes empirical win rate, estimated probability and signal strength', () => {
        const digits = Array.from({ length: 400 }, (_, index) => (index % 5 === 0 ? 0 : 9));
        const scan = evaluateMarket(makeInput(digits), getScannerStrategy('over-2'), now_ms);
        expect(scan.empirical_rate).toBeCloseTo(0.8, 2);
        expect(scan.estimated_probability).toBeGreaterThan(0.7);
        expect(scan.estimated_probability).toBeLessThan(scan.out_of_sample_rate);
        expect(scan.signal_strength).toBeGreaterThan(0);
        expect(scan.signal_strength).toBeLessThanOrEqual(100);
        expect(scan.confidence).toBeLessThan(scan.estimated_probability * 100);
    });
});
