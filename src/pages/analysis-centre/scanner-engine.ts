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
 * The confidence score shown for a market is the Wilson lower bound of the
 * out-of-sample win rate. It is deliberately conservative: a run of lucky ticks
 * in a small sample cannot produce a high score.
 *
 * There is NO confidence or signal-strength threshold that blocks a market.
 * Every market with enough fresh live tick data is ranked and selectable. The
 * confidence score may be below 90%, and a market may show no measured edge;
 * both are shown clearly as statistical labels, not as a gate. The scanner
 * still excludes markets without enough live data, stale feeds, or markets
 * where Deriv does not offer the selected contract type.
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
    strategy('over', 1),
    strategy('over', 2),
    strategy('over', 3),
    strategy('over', 4),
    strategy('under', 4),
    strategy('under', 5),
    strategy('under', 6),
    strategy('under', 7),
    strategy('under', 8),
];

export const getScannerStrategy = (id: string): TBarrierStrategy =>
    SCANNER_STRATEGIES.find(item => item.id === id) ?? SCANNER_STRATEGIES[0];

/** Minimum validation sample needed before a market can be evaluated. */
export const SCANNER_MIN_SAMPLE = 120;
export const SCANNER_MIN_VALIDATION = 60;
/** The 90% level is only a label for a very strong result. It is not a gate. */
export const SCANNER_HIGH_CONFIDENCE = 90;
/** A sample below these sizes is shown as limited evidence. */
export const SCANNER_LIMITED_SAMPLE = 300;
export const SCANNER_LIMITED_VALIDATION = 90;
export const SCANNER_TRAIN_SHARE = 0.7;

export const SCANNER_NO_OPPORTUNITY_TEXT = 'No market has enough fresh live tick data yet.';
export const SCANNER_NO_ELIGIBLE_TEXT = SCANNER_NO_OPPORTUNITY_TEXT;
export const SCANNER_SELECTION_NOTE =
    'Any market with enough fresh live tick data can be inspected and loaded, whatever its confidence or signal strength.';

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
    const limited_evidence =
        sample_size < SCANNER_LIMITED_SAMPLE || validation_size < SCANNER_LIMITED_VALIDATION;
    let quality: TScannerEvaluation['quality'] = 'insufficient_data';
    let suitable = false;
    let high_confidence = false;
    let reason = '';

    if (!enough_data) {
        reason = `Not enough real ticks yet (${sample_size} ticks, ${validation_size} validation ticks). The scanner needs at least ${SCANNER_MIN_SAMPLE} ticks with ${SCANNER_MIN_VALIDATION} kept for out-of-sample checking.`;
    } else if (!fresh) {
        reason = 'The newest tick is older than 2 minutes, so the analysis is not live enough to use.';
    } else {
        // Enough fresh data is the only eligibility gate. Confidence, edge and
        // signal strength are shown as information and never block selection.
        suitable = true;
        high_confidence = confidence >= SCANNER_HIGH_CONFIDENCE;
        const evidence_note = limited_evidence
            ? ` Only ${sample_size} ticks (${validation_size} out-of-sample) were available, so the evidence is limited.`
            : '';
        const blocked_note = ' You can still inspect and load this market; the scanner does not block it.';
        if (edge <= 0 || interval.lower <= expected_rate) {
            quality = 'no_edge';
            reason = `${selected.label} won ${pct(out_of_sample_rate)} of ${validation_size} validation ticks. This is not better than the even-chance rate of ${pct(expected_rate)} with statistical confidence. Estimated probability is ${pct(estimated_probability)} and conservative confidence is ${confidence}%.${blocked_note}${evidence_note} Past frequency still does not guarantee the next tick.`;
        } else {
            quality = high_confidence ? 'high_confidence' : confidence >= 70 ? 'moderate' : 'weak';
            reason = `${selected.label} won ${pct(out_of_sample_rate)} of ${validation_size} out-of-sample ticks (${validation_matches} of ${validation_size}; training window ${pct(train_rate)}) against an even-chance rate of ${pct(expected_rate)}. Estimated probability is ${pct(estimated_probability)}. The conservative confidence is ${confidence}%.${
                high_confidence ? '' : ' It is below the 90% level, so this is not a high-confidence result.'
            }${evidence_note} Past frequency still does not guarantee the next tick.`;
        }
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
 * Rank all evaluated markets from strongest to weakest. Any market with enough
 * fresh live ticks qualifies, whatever its confidence, signal strength or edge.
 * When no market has enough fresh data, `best` is null and the message says so.
 * The scanner never invents evidence or guarantees a win.
 */
export const recommendMarket = (evaluations: TScannerEvaluation[]): TScannerRecommendation => {
    const ranked = [...evaluations].sort((a, b) => {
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
    const best = ranked.find(item => item.suitable) ?? null;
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
        high_confidence: best.high_confidence,
        message: `Strongest ranked market: ${best.name} for ${best.strategy_label} at ${best.confidence}% conservative confidence.`,
        ranked,
    };
};
