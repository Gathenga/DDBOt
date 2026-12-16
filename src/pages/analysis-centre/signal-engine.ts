/**
 * Automated market analysis and signal generation for AI Smart Scan and Signal Scanner.
 * Pure functions only. Every value is calculated from real tick prices supplied by the caller.
 *
 * The confidence number is a multiple-comparison adjusted statistical confidence
 * (1 - min(1, p * 60)). It is evidence against a fair random tick model.
 * It is NOT the probability of winning a trade.
 */

import { calculateDigitStats, digitFromPrice, formatPercent, type TTickSeries } from './analysis-utils';

export type TSignalContractType =
    | 'DIGITOVER'
    | 'DIGITUNDER'
    | 'DIGITMATCH'
    | 'DIGITDIFF'
    | 'DIGITEVEN'
    | 'DIGITODD'
    | 'CALL'
    | 'PUT';

export type TSignalDirection = 'Over' | 'Under' | 'Matches' | 'Differs' | 'Even' | 'Odd' | 'Rise' | 'Fall';
export type TSignalStrength = 'VERY STRONG' | 'STRONG' | 'MODERATE' | 'WEAK';
export type TSignalStatus = 'active' | 'expired' | 'invalidated';
export type TVolatilityLevel = 'low' | 'medium' | 'high';

export const SIGNAL_CONTRACT_TYPES: Array<{
    value: TSignalContractType;
    label: string;
    direction: TSignalDirection;
    digit: boolean;
    tradetype_cat: string;
    tradetype: string;
}> = [
    {
        value: 'DIGITOVER',
        label: 'Over',
        direction: 'Over',
        digit: true,
        tradetype_cat: 'digits',
        tradetype: 'overunder',
    },
    {
        value: 'DIGITUNDER',
        label: 'Under',
        direction: 'Under',
        digit: true,
        tradetype_cat: 'digits',
        tradetype: 'overunder',
    },
    {
        value: 'DIGITMATCH',
        label: 'Matches',
        direction: 'Matches',
        digit: true,
        tradetype_cat: 'digits',
        tradetype: 'matchesdiffers',
    },
    {
        value: 'DIGITDIFF',
        label: 'Differs',
        direction: 'Differs',
        digit: true,
        tradetype_cat: 'digits',
        tradetype: 'matchesdiffers',
    },
    {
        value: 'DIGITEVEN',
        label: 'Even',
        direction: 'Even',
        digit: true,
        tradetype_cat: 'digits',
        tradetype: 'evenodd',
    },
    { value: 'DIGITODD', label: 'Odd', direction: 'Odd', digit: true, tradetype_cat: 'digits', tradetype: 'evenodd' },
    { value: 'CALL', label: 'Rise', direction: 'Rise', digit: false, tradetype_cat: 'callput', tradetype: 'callput' },
    { value: 'PUT', label: 'Fall', direction: 'Fall', digit: false, tradetype_cat: 'callput', tradetype: 'callput' },
];

export const STRENGTH_ORDER: Record<TSignalStrength, number> = {
    'VERY STRONG': 4,
    STRONG: 3,
    MODERATE: 2,
    WEAK: 1,
};

export const SIGNAL_STRENGTHS: TSignalStrength[] = ['VERY STRONG', 'STRONG', 'MODERATE', 'WEAK'];
export const SIGNAL_DIRECTIONS: TSignalDirection[] = [
    'Over',
    'Under',
    'Matches',
    'Differs',
    'Even',
    'Odd',
    'Rise',
    'Fall',
];
export const SIGNAL_TTL_MS = 25000;
export const DEFAULT_SIGNAL_MIN_CONFIDENCE = 55;
export const DEFAULT_SIGNAL_MIN_SAMPLE = 200;
export const DEFAULT_SIGNAL_WINDOW = 500;
export const MULTIPLE_TEST_FACTOR = 60;

export type TSignalCandidate = {
    id: string;
    symbol: string;
    market_name: string;
    market: string;
    submarket: string;
    contract_type: TSignalContractType;
    contract_label: string;
    direction: TSignalDirection;
    prediction: number | null;
    last_digit: number | null;
    entry_digit: number | null;
    entry_condition: string;
    timing_type: 'immediate' | 'trigger';
    timing_condition: string;
    exit_condition: string;
    duration_ticks: number;
    duration_basis: string;
    strength: TSignalStrength;
    confidence: number;
    min_confidence: number;
    min_sample: number;
    evidence: string[];
    reason: string;
    invalidation: string;
    invalidates_if: string[];
    last_price: number;
    decimals: number;
    window_size: number;
    sample_size: number;
    observed_rate: number;
    expected_rate: number;
    edge: number;
    z_score: number;
    volatility: number;
    volatility_level: TVolatilityLevel;
    momentum: number;
    ttl_ms: number;
};

export type TSignal = TSignalCandidate & {
    generated_at: number;
    updated_at: number;
    expires_at: number;
    status: TSignalStatus;
    status_reason?: string;
};

export type TSignalMarketInput = {
    symbol: string;
    name: string;
    market: string;
    submarket: string;
    data: TTickSeries;
    /** Contract types confirmed by Deriv contracts_for. Missing means a direct unit-test input. */
    supported_contracts?: TSignalContractType[];
};

export type TSignalScanOptions = {
    window_size?: number;
    min_sample?: number;
    min_confidence?: number;
    contracts?: TSignalContractType[];
};

export type TMarketAnalysis = {
    symbol: string;
    sample_size: number;
    last_price: number;
    last_digit: number | null;
    counts: number[];
    percentages: number[];
    even_rate: number;
    odd_rate: number;
    last_20_digits: number[];
    longest_same_digit_run: number;
    most_frequent_digit: number;
    least_frequent_digit: number;
    overdue_digits: number[];
    volatility: number;
    volatility_level: TVolatilityLevel;
    momentum: number;
    up_rate: number;
    recent_digit_change: number;
    tick_interval_seconds: number | null;
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const mean = (values: number[]): number =>
    values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0;

const stdev = (values: number[]): number => {
    if (values.length < 2) return 0;
    const average = mean(values);
    return Math.sqrt(mean(values.map(value => (value - average) ** 2)));
};

/** Abramowitz-Stegun error function approximation. */
const erf = (value: number): number => {
    const sign = value < 0 ? -1 : 1;
    const x = Math.abs(value);
    const t = 1 / (1 + 0.3275911 * x);
    const y =
        1 -
        ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
            t *
            Math.exp(-x * x);
    return sign * y;
};

const normalCdf = (value: number): number => 0.5 * (1 + erf(value / Math.sqrt(2)));

export const volatilityLevel = (volatility_percent: number): TVolatilityLevel =>
    volatility_percent < 0.015 ? 'low' : volatility_percent < 0.06 ? 'medium' : 'high';

/**
 * Multiple-comparison adjusted confidence that the observed frequency differs
 * from the even-chance rate. It is not a win probability.
 */
export const statisticalConfidence = (
    observed_rate: number,
    expected_rate: number,
    sample_size: number,
    tests = MULTIPLE_TEST_FACTOR
): { confidence: number; z_score: number; p_value: number } | null => {
    if (
        !Number.isFinite(observed_rate) ||
        !Number.isFinite(expected_rate) ||
        !Number.isFinite(sample_size) ||
        sample_size <= 0 ||
        expected_rate <= 0 ||
        expected_rate >= 1
    ) {
        return null;
    }
    const edge = observed_rate - expected_rate;
    if (edge <= 0) return { confidence: 0, z_score: 0, p_value: 1 };
    const standard_error = Math.sqrt((expected_rate * (1 - expected_rate)) / sample_size);
    if (!Number.isFinite(standard_error) || standard_error <= 0) return null;
    const z_score = edge / standard_error;
    const p_value = 2 * (1 - normalCdf(z_score));
    const adjusted = Math.min(1, Math.max(0, p_value * Math.max(1, tests)));
    return {
        z_score,
        p_value,
        confidence: Math.round((1 - adjusted) * 100),
    };
};

export const strengthFromConfidence = (confidence: number): TSignalStrength =>
    confidence >= 92 ? 'VERY STRONG' : confidence >= 82 ? 'STRONG' : confidence >= 68 ? 'MODERATE' : 'WEAK';

export const analyseTicks = (data: TTickSeries): TMarketAnalysis | null => {
    const digits: number[] = [];
    data.prices.forEach(price => {
        const digit = digitFromPrice(price, data.decimals);
        if (digit !== null) digits.push(digit);
    });
    if (!digits.length || !data.prices.length) return null;

    const stats = calculateDigitStats(digits, data.times);
    const last_price = data.prices[data.prices.length - 1];
    const returns: number[] = [];
    for (let i = 1; i < data.prices.length; i += 1) {
        const previous = data.prices[i - 1];
        if (previous > 0 && Number.isFinite(previous) && Number.isFinite(data.prices[i])) {
            returns.push((data.prices[i] - previous) / previous);
        }
    }
    const recent_returns = returns.slice(-100);
    const volatility = stdev(returns) * 100;
    const up_rate = recent_returns.length
        ? recent_returns.filter(value => value > 0).length / recent_returns.length
        : 0;
    const lookback = Math.min(10, data.prices.length - 1);
    const previous_price = lookback > 0 ? data.prices[data.prices.length - 1 - lookback] : last_price;
    const momentum = previous_price > 0 ? ((last_price - previous_price) / previous_price) * 100 : 0;

    let longest_run = 1;
    let current_run = 1;
    for (let i = 1; i < digits.length; i += 1) {
        if (digits[i] === digits[i - 1]) current_run += 1;
        else current_run = 1;
        longest_run = Math.max(longest_run, current_run);
    }

    const recent_digits = digits.slice(-20);
    const recent_stats = calculateDigitStats(recent_digits);
    const recent_even_rate = recent_stats.sample_size ? recent_stats.even / recent_stats.sample_size : 0;

    const interval =
        data.times.length > 1
            ? mean(
                  data.times
                      .slice(1)
                      .map((time, index) => time - data.times[index])
                      .filter(value => value > 0)
              )
            : null;

    return {
        symbol: '',
        sample_size: stats.sample_size,
        last_price,
        last_digit: stats.last_digit,
        counts: stats.counts,
        percentages: stats.percentages,
        even_rate: stats.sample_size ? stats.even / stats.sample_size : 0,
        odd_rate: stats.sample_size ? stats.odd / stats.sample_size : 0,
        last_20_digits: recent_digits,
        longest_same_digit_run: longest_run,
        most_frequent_digit: stats.most,
        least_frequent_digit: stats.least,
        // Reported for observation only. It is never used as a reason to predict the next digit.
        overdue_digits: stats.counts
            .map((count, digit) => ({ digit, count }))
            .filter(item => item.count < stats.sample_size / 10)
            .sort((a, b) => a.count - b.count)
            .slice(0, 3)
            .map(item => item.digit),
        volatility,
        volatility_level: volatilityLevel(volatility),
        momentum,
        up_rate,
        recent_digit_change:
            recent_even_rate -
            mean(digits.slice(0, Math.max(1, digits.length - 20)).map(digit => (digit % 2 === 0 ? 1 : 0))),
        tick_interval_seconds: interval !== null && Number.isFinite(interval) ? interval : null,
    };
};

const contractInfo = (contract_type: TSignalContractType) =>
    SIGNAL_CONTRACT_TYPES.find(item => item.value === contract_type)!;

const expectedRate = (contract_type: TSignalContractType, prediction: number | null): number => {
    const barrier = prediction ?? 0;
    switch (contract_type) {
        case 'DIGITOVER':
            return Math.max(0, 9 - barrier) / 10;
        case 'DIGITUNDER':
            return Math.max(0, barrier) / 10;
        case 'DIGITMATCH':
            return 0.1;
        case 'DIGITDIFF':
            return 0.9;
        case 'DIGITEVEN':
        case 'DIGITODD':
        case 'CALL':
        case 'PUT':
            return 0.5;
        default:
            return 0.5;
    }
};

const observedRate = (
    contract_type: TSignalContractType,
    prediction: number | null,
    digits: number[],
    up_rate: number
): number => {
    const n = digits.length || 1;
    const barrier = prediction ?? 0;
    switch (contract_type) {
        case 'DIGITOVER':
            return digits.filter(digit => digit > barrier).length / n;
        case 'DIGITUNDER':
            return digits.filter(digit => digit < barrier).length / n;
        case 'DIGITMATCH':
            return digits.filter(digit => digit === barrier).length / n;
        case 'DIGITDIFF':
            return digits.filter(digit => digit !== barrier).length / n;
        case 'DIGITEVEN':
            return digits.filter(digit => digit % 2 === 0).length / n;
        case 'DIGITODD':
            return digits.filter(digit => digit % 2 === 1).length / n;
        case 'CALL':
            return up_rate;
        case 'PUT':
            return 1 - up_rate;
        default:
            return 0;
    }
};

const directionText = (contract_type: TSignalContractType, prediction: number | null): string => {
    const info = contractInfo(contract_type);
    return info.digit && prediction !== null ? `${info.direction} ${prediction}` : info.direction;
};

const exitRule = (contract_type: TSignalContractType, prediction: number | null, duration: number): string => {
    const barrier = prediction ?? 0;
    switch (contract_type) {
        case 'DIGITOVER':
            return `Settlement after ${duration} tick${duration === 1 ? '' : 's'}: the settlement last digit must be over ${barrier}.`;
        case 'DIGITUNDER':
            return `Settlement after ${duration} tick${duration === 1 ? '' : 's'}: the settlement last digit must be under ${barrier}.`;
        case 'DIGITMATCH':
            return `Settlement after ${duration} tick${duration === 1 ? '' : 's'}: the settlement last digit must match ${barrier}.`;
        case 'DIGITDIFF':
            return `Settlement after ${duration} tick${duration === 1 ? '' : 's'}: the settlement last digit must differ from ${barrier}.`;
        case 'DIGITEVEN':
            return `Settlement after ${duration} tick${duration === 1 ? '' : 's'}: the settlement last digit must be even (0, 2, 4, 6, 8).`;
        case 'DIGITODD':
            return `Settlement after ${duration} tick${duration === 1 ? '' : 's'}: the settlement last digit must be odd (1, 3, 5, 7, 9).`;
        case 'CALL':
            return `Settlement after ${duration} ticks: the exit price must be higher than the entry spot. This contract has no digit settlement target.`;
        case 'PUT':
            return `Settlement after ${duration} ticks: the exit price must be lower than the entry spot. This contract has no digit settlement target.`;
        default:
            return 'Settlement follows the Deriv contract rules.';
    }
};

const makeCandidate = ({
    input,
    analysis,
    contract_type,
    prediction,
    min_confidence,
    min_sample,
    window_size,
    now_ms,
}: {
    input: TSignalMarketInput;
    analysis: TMarketAnalysis;
    contract_type: TSignalContractType;
    prediction: number | null;
    min_confidence: number;
    min_sample: number;
    window_size: number;
    now_ms: number;
}): TSignalCandidate | null => {
    if (analysis.sample_size < min_sample) return null;
    const info = contractInfo(contract_type);
    const expected = expectedRate(contract_type, prediction);
    const observed = observedRate(contract_type, prediction, digitsFromPricesCache(input.data), analysis.up_rate);
    const edge = observed - expected;
    const min_edge = contract_type === 'DIGITMATCH' || contract_type === 'DIGITDIFF' ? 0.025 : 0.025;
    if (edge < min_edge) return null;
    const is_candle_contract = contract_type === 'CALL' || contract_type === 'PUT';
    const stat_sample_size = is_candle_contract
        ? Math.max(1, Math.min(100, analysis.sample_size - 1))
        : analysis.sample_size;
    const stats = statisticalConfidence(observed, expected, stat_sample_size);
    if (!stats || stats.confidence < min_confidence) return null;

    const strength = strengthFromConfidence(stats.confidence);
    const target = directionText(contract_type, prediction);
    const last_digit = analysis.last_digit;
    const is_digit = info.digit;
    const is_candle = contract_type === 'CALL' || contract_type === 'PUT';
    const duration_ticks = is_candle ? 5 : 1;
    const ttl_ms = is_candle
        ? Math.max(SIGNAL_TTL_MS, Math.round((analysis.tick_interval_seconds ?? 1) * duration_ticks * 5000))
        : SIGNAL_TTL_MS;
    const last_time = input.data.times.length ? input.data.times[input.data.times.length - 1] : null;
    const age = last_time ? Math.max(0, now_ms / 1000 - last_time) : 0;
    if (age > 20) return null;

    const digit_text = last_digit !== null ? String(last_digit) : 'unknown';
    const entry_condition = is_candle
        ? `Enter immediately on the next tick. Last price: ${analysis.last_price.toFixed(input.data.decimals)}.`
        : `Enter immediately on the next tick. Last observed digit at analysis time: ${digit_text}.`;
    const timing_condition = is_candle
        ? `Immediate entry. The ${contract_type === 'CALL' ? 'upward' : 'downward'} move is already measured in the latest ${Math.min(100, analysis.sample_size)} ticks.`
        : `Immediate entry. The ${target} condition is measured from the latest ${analysis.sample_size} ticks. The last observed digit is ${digit_text}.`;
    const id = `${input.symbol}:${contract_type}:${prediction ?? 'x'}`;
    const observed_label = `${observed_rateLabel(observed)} of ${analysis.sample_size} ticks (${formatPercent(observed)})`;
    const expected_label = `${formatPercent(expected)} even-chance rate`;
    const edge_label = `${edge >= 0 ? '+' : ''}${(edge * 100).toFixed(2)} percentage points`;
    const last20 = analysis.last_20_digits.join(' ');
    const overdue_text = analysis.overdue_digits.length
        ? `Digits below their long-run 10% share are ${analysis.overdue_digits.join(', ')}. This is noted only. An overdue digit is not treated as more likely to appear next.`
        : 'No digit is below its long-run 10% share in this window.';
    const evidence = [
        `${observed_label}. The ${expected_label} is ${formatPercent(expected)}.`,
        `The difference (edge) is ${edge_label}. Z-score ${stats.z_score.toFixed(2)}. Adjusted confidence ${stats.confidence}% (60-test adjustment, not a win probability).`,
        `Last 20 digits: ${last20 || 'none'}. Most frequent digit ${analysis.most_frequent_digit}, least frequent ${analysis.least_frequent_digit}.`,
        `Momentum ${analysis.momentum >= 0 ? '+' : ''}${analysis.momentum.toFixed(4)}% over 10 ticks. Volatility ${analysis.volatility.toFixed(4)}% (${analysis.volatility_level}).`,
        `Even share ${formatPercent(analysis.even_rate)}, odd share ${formatPercent(analysis.odd_rate)}. Longest same-digit run: ${analysis.longest_same_digit_run}.`,
        overdue_text,
    ];

    return {
        id,
        symbol: input.symbol,
        market_name: input.name,
        market: input.market,
        submarket: input.submarket,
        contract_type,
        contract_label: `${info.label}${is_digit && prediction !== null ? ` ${prediction}` : ''} (${contract_type})`,
        direction: info.direction,
        prediction,
        last_digit,
        entry_digit: is_digit ? last_digit : null,
        entry_condition,
        timing_type: 'immediate',
        timing_condition,
        exit_condition: exitRule(contract_type, prediction, duration_ticks),
        duration_ticks,
        duration_basis: is_candle
            ? '5 ticks is a short momentum horizon. It follows the direction measured over the latest 100 ticks.'
            : '1 tick matches the single-tick settlement rule for this digit contract. A digit contract settles on the last digit of its final tick.',
        strength,
        confidence: stats.confidence,
        min_confidence,
        min_sample,
        evidence,
        reason: `${target} occurred in ${formatPercent(observed)} of ${analysis.sample_size} recent ticks against an even-chance rate of ${formatPercent(expected)}. Adjusted evidence confidence is ${stats.confidence}%.`,
        invalidation:
            'The signal is invalid if the live tick data stops, the measured edge falls below the quality threshold, the direction changes, or the expiry time passes.',
        invalidates_if: [
            'The signal expiry time passes.',
            'The live tick stream disconnects or stops sending fresh ticks.',
            'Fresh data no longer shows the same condition above the minimum evidence threshold.',
            'The signal is paused or stopped before entry.',
        ],
        last_price: analysis.last_price,
        decimals: input.data.decimals,
        window_size,
        sample_size: analysis.sample_size,
        observed_rate: observed,
        expected_rate: expected,
        edge,
        z_score: stats.z_score,
        volatility: analysis.volatility,
        volatility_level: analysis.volatility_level,
        momentum: analysis.momentum,
        ttl_ms,
    };
};

const observed_rateLabel = (rate: number) => `${(rate * 100).toFixed(1)}%`;

// Small cache keyed by the immutable tick series object. A new tick makes a new series object.
const digitsCache = new WeakMap<TTickSeries, number[]>();
const digitsFromPricesCache = (data: TTickSeries): number[] => {
    const cached = digitsCache.get(data);
    if (cached) return cached;
    const digits: number[] = [];
    data.prices.forEach(price => {
        const digit = digitFromPrice(price, data.decimals);
        if (digit !== null) digits.push(digit);
    });
    digitsCache.set(data, digits);
    return digits;
};

/** Generate all qualifying candidates for one market. No data means no candidates. */
export const generateMarketSignals = (
    input: TSignalMarketInput,
    options: TSignalScanOptions = {},
    now_ms = Date.now()
): TSignalCandidate[] => {
    const window_size = Math.max(20, Math.round(options.window_size ?? DEFAULT_SIGNAL_WINDOW));
    const min_sample = Math.max(50, Math.round(options.min_sample ?? DEFAULT_SIGNAL_MIN_SAMPLE));
    const min_confidence = clamp(Math.round(options.min_confidence ?? DEFAULT_SIGNAL_MIN_CONFIDENCE), 1, 100);
    const enabled = new Set<TSignalContractType>(options.contracts ?? SIGNAL_CONTRACT_TYPES.map(item => item.value));
    const analysis = analyseTicks(input.data);
    if (!analysis) return [];
    if (input.supported_contracts) {
        const supported = new Set(input.supported_contracts);
        Array.from(enabled).forEach(type => {
            if (!supported.has(type)) enabled.delete(type);
        });
        if (!enabled.size) return [];
    }

    const candidates: TSignalCandidate[] = [];
    const add = (contract_type: TSignalContractType, prediction: number | null) => {
        if (!enabled.has(contract_type)) return;
        const candidate = makeCandidate({
            input,
            analysis,
            contract_type,
            prediction,
            min_confidence,
            min_sample,
            window_size,
            now_ms,
        });
        if (candidate) candidates.push(candidate);
    };

    if (enabled.has('DIGITOVER')) {
        for (let barrier = 0; barrier <= 8; barrier += 1) add('DIGITOVER', barrier);
    }
    if (enabled.has('DIGITUNDER')) {
        for (let barrier = 1; barrier <= 9; barrier += 1) add('DIGITUNDER', barrier);
    }
    if (enabled.has('DIGITMATCH')) {
        for (let barrier = 0; barrier <= 9; barrier += 1) add('DIGITMATCH', barrier);
    }
    if (enabled.has('DIGITDIFF')) {
        for (let barrier = 0; barrier <= 9; barrier += 1) add('DIGITDIFF', barrier);
    }
    if (enabled.has('DIGITEVEN')) add('DIGITEVEN', null);
    if (enabled.has('DIGITODD')) add('DIGITODD', null);
    if (enabled.has('CALL')) add('CALL', null);
    if (enabled.has('PUT')) add('PUT', null);

    return candidates.sort((a, b) => b.confidence - a.confidence || b.edge - a.edge || a.id.localeCompare(b.id));
};

export const generateSignals = (
    markets: TSignalMarketInput[],
    options: TSignalScanOptions = {},
    now_ms = Date.now()
): TSignalCandidate[] => {
    const all = markets.flatMap(market => generateMarketSignals(market, options, now_ms));
    return all.sort((a, b) => b.confidence - a.confidence || b.edge - a.edge || a.id.localeCompare(b.id));
};

export type TReconcileResult = {
    signals: TSignal[];
    generated: TSignal[];
    expired: TSignal[];
    invalidated: TSignal[];
};

/**
 * Merge fresh candidates with the current signals.
 * The same market and condition never creates duplicates while it stays active.
 * Signals that fail the threshold become invalidated. Old active signals expire by time.
 */
export const reconcileSignals = (
    previous: TSignal[],
    candidates: TSignalCandidate[],
    now_ms = Date.now(),
    ttl_ms = SIGNAL_TTL_MS
): TReconcileResult => {
    const active = new Map(previous.filter(signal => signal.status === 'active').map(signal => [signal.id, signal]));
    const inactive = previous.filter(signal => signal.status !== 'active');
    const candidate_ids = new Set(candidates.map(candidate => candidate.id));
    const generated: TSignal[] = [];
    const expired: TSignal[] = [];
    const invalidated: TSignal[] = [];
    const next_active: TSignal[] = [];

    const current_time = now_ms || Date.now();

    active.forEach(signal => {
        if (!candidate_ids.has(signal.id)) {
            const is_expired = signal.expires_at <= current_time;
            const stopped: TSignal = {
                ...signal,
                updated_at: current_time,
                status: is_expired ? 'expired' : 'invalidated',
                status_reason: is_expired
                    ? 'The signal reached its expiry time.'
                    : 'Fresh market data no longer meets the signal quality threshold or direction.',
            };
            if (is_expired) expired.push(stopped);
            else invalidated.push(stopped);
        }
    });

    candidates.forEach(candidate => {
        const existing = active.get(candidate.id);
        const ttl = candidate.ttl_ms || ttl_ms;
        if (existing && existing.expires_at > current_time) {
            next_active.push({
                ...candidate,
                generated_at: existing.generated_at,
                updated_at: current_time,
                expires_at: current_time + ttl,
                status: 'active',
                status_reason: undefined,
            });
            return;
        }
        if (existing && existing.expires_at <= current_time) {
            const stopped: TSignal = {
                ...existing,
                updated_at: current_time,
                status: 'expired',
                status_reason: 'The signal reached its expiry time before a new confirmation.',
            };
            expired.push(stopped);
        }
        const fresh: TSignal = {
            ...candidate,
            generated_at: current_time,
            updated_at: current_time,
            expires_at: current_time + ttl,
            status: 'active',
        };
        generated.push(fresh);
        next_active.push(fresh);
    });

    const ranked_active = next_active.sort(
        (a, b) => b.confidence - a.confidence || b.edge - a.edge || a.id.localeCompare(b.id)
    );
    const history = [...expired, ...invalidated, ...inactive].sort((a, b) => b.updated_at - a.updated_at).slice(0, 120);

    return {
        signals: [...ranked_active, ...history],
        generated,
        expired,
        invalidated,
    };
};

/** Mark every active signal expired when scanning pauses or stops. */
export const expireActiveSignals = (
    signals: TSignal[],
    now_ms: number,
    reason = 'Scanning paused. The signal is no longer live.'
): TSignal[] =>
    signals.map(signal =>
        signal.status === 'active'
            ? { ...signal, status: 'expired', updated_at: now_ms, status_reason: reason }
            : signal
    );

/** Mark active signals expired after their own expiry time without waiting for a tick. */
export const expireSignalsByTime = (signals: TSignal[], now_ms: number): TSignal[] => {
    let changed = false;
    const next = signals.map(signal => {
        if (signal.status === 'active' && signal.expires_at <= now_ms) {
            changed = true;
            return {
                ...signal,
                status: 'expired' as const,
                updated_at: now_ms,
                status_reason: 'The signal reached its expiry time.',
            };
        }
        return signal;
    });
    return changed ? next : signals;
};

/** Revalidate one signal against a fresh tick series. */
export const revalidateSignal = (
    signal: TSignal,
    fresh_data: TTickSeries,
    now_ms = Date.now()
): { ok: true; candidate: TSignalCandidate } | { ok: false; reason: string } => {
    if (signal.status !== 'active') {
        return { ok: false, reason: `The signal is ${signal.status}. It cannot be traded.` };
    }
    if (signal.expires_at <= now_ms) {
        return { ok: false, reason: 'The signal expired before execution. Request a new signal.' };
    }
    const last_time = fresh_data.times.length ? fresh_data.times[fresh_data.times.length - 1] : null;
    if (last_time && now_ms / 1000 - last_time > 20) {
        return { ok: false, reason: 'The latest market tick is too old. The signal cannot be revalidated.' };
    }
    const candidates = generateMarketSignals(
        {
            symbol: signal.symbol,
            name: signal.market_name,
            market: signal.market,
            submarket: signal.submarket,
            data: fresh_data,
        },
        {
            window_size: signal.window_size,
            min_sample: signal.min_sample,
            min_confidence: signal.min_confidence,
            contracts: [signal.contract_type],
        },
        now_ms
    );
    const match = candidates.find(candidate => candidate.id === signal.id);
    if (!match) {
        return {
            ok: false,
            reason: 'Fresh live ticks no longer support this exact market, contract type, direction and threshold.',
        };
    }
    return { ok: true, candidate: match };
};

export const formatSignalTime = (time_ms: number): string =>
    new Date(time_ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const formatSignalDateTime = (time_ms: number): string =>
    new Date(time_ms).toLocaleString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        day: '2-digit',
        month: 'short',
    });
