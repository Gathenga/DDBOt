/**
 * AI Digit Scanner scoring engine.
 *
 * All numbers come from real tick history passed in by the caller. Nothing in
 * this file invents a tick, a win rate or a confidence score.
 *
 * Three different numbers are kept separate on purpose:
 *  - empirical win rate: how often the condition was true in the data
 *  - estimated probability: a smoothed estimate with a Wilson 95% lower bound
 *  - signal strength: a 0-100 score for how large and how stable the edge is
 *
 * The confidence score used for recommendations is the Wilson lower bound of
 * the out-of-sample win rate. This is deliberately conservative: a run of lucky
 * ticks in a small sample cannot produce a 90+ score.
 */

export type TScanSide = 'over' | 'under';

export type TBarrierStrategy = {
    id: string;
    label: string;
    side: TScanSide;
    barrier: number;
    expected_rate: number;
    contract_type: 'DIGITOVER' | 'DIGITUNDER';
};

const strategy = (side: TScanSide, barrier: number): TBarrierStrategy => ({
    id: `${side}-${barrier}`,
    label: `${side.toUpperCase()} ${barrier}`,
    side,
    barrier,
    expected_rate: side === 'over' ? Math.max(0, 9 - barrier) / 10 : Math.max(0, barrier) / 10,
    contract_type: side === 'over' ? 'DIGITOVER' : 'DIGITUNDER',
});

export const SCANNER_STRATEGIES: TBarrierStrategy[] = [
    strategy('over', 2),
    strategy('under', 7),
    strategy('over', 1),
    strategy('over', 3),
    strategy('over', 4),
    strategy('under', 8),
    strategy('under', 6),
    strategy('under', 5),
    strategy('under', 4),
];

export const getScannerStrategy = (id: string): TBarrierStrategy =>
    SCANNER_STRATEGIES.find(item => item.id === id) ?? SCANNER_STRATEGIES[0];

/** Minimum validation sample and confidence needed before a market is recommended. */
export const SCANNER_MIN_SAMPLE = 120;
export const SCANNER_MIN_VALIDATION = 60;
export const SCANNER_HIGH_CONFIDENCE = 90;
export const SCANNER_TRAIN_SHARE = 0.7;

export const SCANNER_NO_OPPORTUNITY_TEXT = 'NO HIGH-CONFIDENCE OPPORTUNITY FOUND.';

export const conditionMatches = (digit: number, side: TScanSide, barrier: number): boolean =>
    side === 'over' ? digit > barrier : digit < barrier;

export const wilsonInterval = (wins: number, sample: number, z = 1.96): { lower: number; upper: number } => {
    if (!Number.isFinite(wins) || !Number.isFinite(sample) || sample <= 0) return { lower: 0, upper: 0 };
    const p = Math.max(0, Math.min(1, wins / sample));
    const z2 = z * z;
    const denominator = 1 + z2 / sample;
    const centre = (p + z2 / (2 * sample)) / denominator;
    const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * sample)) / sample)) / denominator;
    return { lower: Math.max(0, centre - margin), upper: Math.min(1, centre + margin) };
};

const standardDeviation = (values: number[]): number => {
    if (values.length < 2) return 0;
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
    return Math.sqrt(variance);
};

const volatilityLevel = (value: number): 'Low' | 'Medium' | 'High' => (value >= 6 ? 'High' : value >= 3 ? 'Medium' : 'Low');

export type TScannerMarketInput = {
    symbol: string;
    name: string;
    market: string;
    submarket: string;
    digits: number[];
    times?: number[];
    prices?: number[];
};

export type TScannerEvaluation = {
    symbol: string;
    name: string;
    market: string;
    submarket: string;
    strategy_id: string;
    strategy_label: string;
    side: TScanSide;
    barrier: number;
    contract_type: 'DIGITOVER' | 'DIGITUNDER';
    sample_size: number;
    train_size: number;
    validation_size: number;
    total_matches: number;
    empirical_rate: number;
    train_rate: number;
    out_of_sample_rate: number;
    expected_rate: number;
    edge: number;
    /** Smoothed estimate of the true win rate, shrunk toward the even-chance rate. */
    estimated_probability: number;
    /** Wilson 95% interval for the out-of-sample win rate. */
    confidence_interval_lower: number;
    confidence_interval_upper: number;
    /** Conservative confidence score (0-100) used for recommendations. */
    confidence: number;
    /** How large and how stable the edge is (0-100). Not a win probability. */
    signal_strength: number;
    volatility: number;
    volatility_level: 'Low' | 'Medium' | 'High';
    digit_counts: number[];
    recent_digits: number[];
    last_time: number | null;
    fresh: boolean;
    suitable: boolean;
    high_confidence: boolean;
    quality: 'insufficient_data' | 'no_edge' | 'weak' | 'moderate' | 'high_confidence';
    reason: string;
};

export type TScannerRecommendation = {
    best: TScannerEvaluation | null;
    high_confidence: boolean;
    message: string;
    ranked: TScannerEvaluation[];
};

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;

/**
 * Evaluate one market for one selected strategy.
 * The first 70% of ticks is the training window, the last 30% is validation.
 * A recommendation needs enough data in both windows and a strong, fresh,
 * out-of-sample edge. Otherwise the market is returned as a non-recommended
 * candidate with the reason, never dropped silently.
 */
export const evaluateMarket = (
    input: TScannerMarketInput,
    selected: TBarrierStrategy,
    now_ms = Date.now()
): TScannerEvaluation => {
    const digits = input.digits.filter(digit => Number.isInteger(digit) && digit >= 0 && digit <= 9);
    const sample_size = digits.length;
    const train_size = Math.max(0, Math.min(sample_size, Math.floor(sample_size * SCANNER_TRAIN_SHARE)));
    const validation = digits.slice(train_size);
    const validation_size = validation.length;
    const matches = (list: number[]) => list.filter(digit => conditionMatches(digit, selected.side, selected.barrier)).length;
    const total_matches = matches(digits);
    const train_matches = matches(digits.slice(0, train_size));
    const validation_matches = matches(validation);
    const empirical_rate = sample_size ? total_matches / sample_size : 0;
    const train_rate = train_size ? train_matches / train_size : 0;
    const out_of_sample_rate = validation_size ? validation_matches / validation_size : 0;
    const expected_rate = selected.expected_rate;
    const edge = out_of_sample_rate - expected_rate;
    const interval = wilsonInterval(validation_matches, validation_size);
    // Smoothed estimate: add 20 fair ticks so a small sample cannot look extreme.
    const estimated_probability = (validation_matches + 20 * expected_rate) / (validation_size + 20);
    const confidence = Math.round(interval.lower * 100);

    const train_gap = out_of_sample_rate - train_rate;
    const consistency = 1 - Math.min(1, Math.abs(train_gap) / 0.25);
    const lift = Math.max(0, edge) / Math.max(0.05, 1 - expected_rate);
    const signal_strength = Math.round(Math.max(0, Math.min(1, lift)) * 70 + consistency * Math.max(0, Math.min(1, lift)) * 30);

    const counts = new Array(10).fill(0) as number[];
    digits.forEach(digit => {
        counts[digit] += 1;
    });
    const recent_digits = digits.slice(-20);
    const last_time = input.times?.length ? input.times[input.times.length - 1] : null;
    const fresh = last_time !== null && now_ms / 1000 - last_time <= 120;

    const price_returns: number[] = [];
    const prices = input.prices ?? [];
    for (let i = 1; i < prices.length; i += 1) {
        if (prices[i - 1] > 0) price_returns.push(((prices[i] - prices[i - 1]) / prices[i - 1]) * 100);
    }
    const volatility =
        price_returns.length > 1
            ? standardDeviation(price_returns.slice(-300)) * 100
            : standardDeviation(recent_digits.length > 1 ? recent_digits : digits.slice(-100));
    const vol_level = volatilityLevel(volatility);

    const enough_data = sample_size >= SCANNER_MIN_SAMPLE && validation_size >= SCANNER_MIN_VALIDATION;
    let quality: TScannerEvaluation['quality'] = 'insufficient_data';
    let suitable = false;
    let high_confidence = false;
    let reason = '';

    if (!enough_data) {
        reason = `Not enough real ticks yet (${sample_size} ticks, ${validation_size} validation ticks). The scanner needs at least ${SCANNER_MIN_SAMPLE} ticks with ${SCANNER_MIN_VALIDATION} kept for out-of-sample checking.`;
    } else if (!fresh) {
        reason = 'The newest tick is older than 2 minutes, so the analysis is not live enough to recommend.';
    } else if (edge <= 0 || interval.lower <= expected_rate) {
        quality = 'no_edge';
        reason = `${selected.label} won ${pct(out_of_sample_rate)} of ${validation_size} validation ticks. This is not better than the even-chance rate of ${pct(expected_rate)} with statistical confidence.`;
    } else if (confidence >= SCANNER_HIGH_CONFIDENCE) {
        quality = 'high_confidence';
        suitable = true;
        high_confidence = true;
        reason = `${selected.label} won ${pct(out_of_sample_rate)} of ${validation_size} out-of-sample ticks (training window ${pct(train_rate)}). The conservative 95% lower bound is ${confidence}%, above the even-chance rate of ${pct(expected_rate)}. Past frequency still does not guarantee the next tick.`;
    } else {
        suitable = true;
        quality = confidence >= 75 ? 'moderate' : 'weak';
        reason = `${selected.label} showed an out-of-sample win rate of ${pct(out_of_sample_rate)} (${validation_matches} of ${validation_size}) against an even-chance rate of ${pct(expected_rate)}. The conservative confidence is ${confidence}%, below the ${SCANNER_HIGH_CONFIDENCE}% high-confidence bar.`;
    }

    return {
        symbol: input.symbol,
        name: input.name,
        market: input.market,
        submarket: input.submarket,
        strategy_id: selected.id,
        strategy_label: selected.label,
        side: selected.side,
        barrier: selected.barrier,
        contract_type: selected.contract_type,
        sample_size,
        train_size,
        validation_size,
        total_matches,
        empirical_rate,
        train_rate,
        out_of_sample_rate,
        expected_rate,
        edge,
        estimated_probability,
        confidence_interval_lower: interval.lower,
        confidence_interval_upper: interval.upper,
        confidence,
        signal_strength,
        volatility,
        volatility_level: vol_level,
        digit_counts: counts,
        recent_digits,
        last_time,
        fresh,
        suitable,
        high_confidence,
        quality,
        reason,
    };
};

/**
 * Rank all evaluated markets and pick a recommendation only when real evidence
 * meets the high-confidence bar. When no market qualifies, `best` is null and
 * the message says so. Never forces a recommendation.
 */
export const recommendMarket = (evaluations: TScannerEvaluation[]): TScannerRecommendation => {
    const ranked = [...evaluations].sort((a, b) => {
        const a_high = a.high_confidence ? 1 : 0;
        const b_high = b.high_confidence ? 1 : 0;
        if (a_high !== b_high) return b_high - a_high;
        const a_ok = a.suitable ? 1 : 0;
        const b_ok = b.suitable ? 1 : 0;
        if (a_ok !== b_ok) return b_ok - a_ok;
        return (
            b.confidence - a.confidence ||
            b.signal_strength - a.signal_strength ||
            b.edge - a.edge ||
            b.sample_size - a.sample_size
        );
    });
    const best = ranked.find(item => item.high_confidence) ?? null;
    if (!best) {
        return {
            best: null,
            high_confidence: false,
            message: SCANNER_NO_OPPORTUNITY_TEXT,
            ranked,
        };
    }
    return {
        best,
        high_confidence: true,
        message: `Best market identified: ${best.name} for ${best.strategy_label}.`,
        ranked,
    };
};
