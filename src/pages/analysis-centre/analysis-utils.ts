/**
 * Pure helpers for the Analysis Centre.
 * No network calls and no storage live here, so the logic is easy to test.
 * Every number comes from real tick data that the caller passes in.
 */

export type TDigitCategory = {
    id: string;
    label: string;
    over: number;
    under: number;
};

export const DIGIT_CATEGORIES: TDigitCategory[] = [
    { id: 'over-1-under-8', label: 'Over 1 / Under 8', over: 1, under: 8 },
    { id: 'over-2-under-7', label: 'Over 2 / Under 7', over: 2, under: 7 },
    { id: 'over-3-under-6', label: 'Over 3 / Under 6', over: 3, under: 6 },
    { id: 'over-4-under-6', label: 'Over 4 / Under 6', over: 4, under: 6 },
];

export const WINDOW_OPTIONS = [100, 250, 500, 1000];

export const getDigitCategory = (id: string): TDigitCategory | undefined =>
    DIGIT_CATEGORIES.find(item => item.id === id);

/** Read the last digit of a price with the pip size that Deriv reports. */
export const digitFromPrice = (price: number, decimals: number): number | null => {
    if (!Number.isFinite(price)) return null;
    const places = Math.max(0, Math.min(8, Math.round(decimals)));
    const text = price.toFixed(places).replace('.', '');
    const last = text.slice(-1);
    if (!/^[0-9]$/.test(last)) return null;
    return Number(last);
};

export const digitsFromPrices = (prices: number[], decimals: number): number[] => {
    const digits: number[] = [];
    prices.forEach(price => {
        const digit = digitFromPrice(price, decimals);
        if (digit !== null) digits.push(digit);
    });
    return digits;
};

export type TTickSeries = {
    prices: number[];
    times: number[];
    decimals: number;
};

/** Add one real tick to a rolling series and keep the newest window_size ticks. */
export const appendTickToSeries = (
    series: TTickSeries,
    price: number,
    time: number,
    window_size: number
): TTickSeries => {
    if (!Number.isFinite(price) || price <= 0) return series;
    const limit = Math.max(1, Math.round(window_size));
    const last_time = series.times.length ? series.times[series.times.length - 1] : 0;
    if (Number.isFinite(time) && time > 0 && last_time && time <= last_time) return series;
    const next_time = Number.isFinite(time) && time > 0 ? time : last_time + 1;
    return {
        ...series,
        prices: [...series.prices, price].slice(-limit),
        times: [...series.times, next_time].slice(-limit),
    };
};

export type TDigitStats = {
    sample_size: number;
    counts: number[];
    percentages: number[];
    even: number;
    odd: number;
    most: number;
    least: number;
    last_digit: number | null;
    first_time: number | null;
    last_time: number | null;
};

export const calculateDigitStats = (digits: number[], times: number[] = []): TDigitStats => {
    const counts = new Array(10).fill(0) as number[];
    let even = 0;
    digits.forEach(digit => {
        if (digit >= 0 && digit <= 9) {
            counts[digit] += 1;
            if (digit % 2 === 0) even += 1;
        }
    });
    const sample_size = digits.length;
    const percentages = counts.map(count => (sample_size ? (count / sample_size) * 100 : 0));
    let most = 0;
    let least = 0;
    counts.forEach((count, digit) => {
        if (count > counts[most]) most = digit;
        if (count < counts[least]) least = digit;
    });

    return {
        sample_size,
        counts,
        percentages,
        even,
        odd: sample_size - even,
        most,
        least,
        last_digit: sample_size ? digits[sample_size - 1] : null,
        first_time: times.length ? times[0] : null,
        last_time: times.length ? times[times.length - 1] : null,
    };
};

export type TOverUnderStats = {
    over: number;
    under: number;
    over_count: number;
    under_count: number;
    over_rate: number;
    under_rate: number;
    expected_over: number;
    expected_under: number;
    over_edge: number;
    under_edge: number;
    sample_size: number;
};

export type TBarrierStats = {
    barrier: number;
    over_count: number;
    equal_count: number;
    under_count: number;
    over_rate: number;
    equal_rate: number;
    under_rate: number;
    sample_size: number;
};

/**
 * Real counts for the analysis barrier B:
 * Over B = digits B+1..9, Equal B = digit B, Under B = digits 0..B-1.
 * This is a descriptive statistic, not the purchase barrier of a contract.
 */
export const calculateBarrierStats = (digits: number[], barrier: number): TBarrierStats => {
    const safe_barrier = Number.isFinite(barrier) ? Math.max(0, Math.min(9, Math.round(barrier))) : 5;
    const sample_size = digits.length;
    const over_count = digits.filter(digit => digit > safe_barrier).length;
    const equal_count = digits.filter(digit => digit === safe_barrier).length;
    const under_count = digits.filter(digit => digit < safe_barrier).length;
    const rate = (count: number) => (sample_size ? count / sample_size : 0);
    return {
        barrier: safe_barrier,
        over_count,
        equal_count,
        under_count,
        over_rate: rate(over_count),
        equal_rate: rate(equal_count),
        under_rate: rate(under_count),
        sample_size,
    };
};

/** Last digits with their even/odd class. 0,2,4,6,8 = even; 1,3,5,7,9 = odd. */
export const recentParity = (digits: number[], limit = 12): Array<{ digit: number; parity: 'even' | 'odd' }> =>
    digits.slice(-Math.max(1, limit)).map(digit => ({
        digit,
        parity: digit % 2 === 0 ? 'even' : 'odd',
    }));

/** Expected rate for "over N" is (9 - N) / 10. For "under N" it is N / 10. */
export const expectedOverRate = (over: number): number => Math.max(0, 9 - over) / 10;
export const expectedUnderRate = (under: number): number => Math.max(0, under) / 10;

export const calculateOverUnder = (digits: number[], over: number, under: number): TOverUnderStats => {
    const sample_size = digits.length;
    const over_count = digits.filter(digit => digit > over).length;
    const under_count = digits.filter(digit => digit < under).length;
    const over_rate = sample_size ? over_count / sample_size : 0;
    const under_rate = sample_size ? under_count / sample_size : 0;
    const expected_over = expectedOverRate(over);
    const expected_under = expectedUnderRate(under);

    return {
        over,
        under,
        over_count,
        under_count,
        over_rate,
        under_rate,
        expected_over,
        expected_under,
        over_edge: over_rate - expected_over,
        under_edge: under_rate - expected_under,
        sample_size,
    };
};

/**
 * Evidence strength from 0 to 100. It grows with the sample size and with the
 * distance from the expected rate. It is not a probability of a win.
 */
export const evidenceStrength = (sample_size: number, edge: number): number => {
    if (!Number.isFinite(sample_size) || sample_size <= 0 || !Number.isFinite(edge)) return 0;
    const sample_factor = Math.min(1, sample_size / 500);
    const edge_factor = Math.min(1, Math.abs(edge) / 0.08);
    return Math.round(sample_factor * edge_factor * 100);
};

export const evidenceLabel = (score: number): 'Strong' | 'Moderate' | 'Weak' =>
    score >= 65 ? 'Strong' : score >= 40 ? 'Moderate' : 'Weak';

export const formatPercent = (value: number, places = 1): string =>
    `${(Number.isFinite(value) ? value * 100 : 0).toFixed(places)}%`;

export type TMarketInput = {
    symbol: string;
    name: string;
    market: string;
    submarket: string;
    digits: number[];
    times?: number[];
    last_price?: number;
};

export type TMarketScan = {
    symbol: string;
    name: string;
    market: string;
    submarket: string;
    sample_size: number;
    last_price: number | null;
    last_time: number | null;
    over: number;
    under: number;
    over_rate: number;
    under_rate: number;
    expected_over: number;
    expected_under: number;
    best_side: 'over' | 'under';
    best_rate: number;
    expected_rate: number;
    edge: number;
    evidence: number;
    suggested_contract: 'DIGITOVER' | 'DIGITUNDER';
    reason: string;
};

export const analyseMarket = (input: TMarketInput, over: number, under: number): TMarketScan => {
    const stats = calculateOverUnder(input.digits, over, under);
    const best_side: 'over' | 'under' = stats.over_edge >= stats.under_edge ? 'over' : 'under';
    const best_rate = best_side === 'over' ? stats.over_rate : stats.under_rate;
    const expected_rate = best_side === 'over' ? stats.expected_over : stats.expected_under;
    const edge = best_rate - expected_rate;
    const evidence = evidenceStrength(stats.sample_size, edge);
    const barrier = best_side === 'over' ? over : under;
    const times = input.times ?? [];

    return {
        symbol: input.symbol,
        name: input.name,
        market: input.market,
        submarket: input.submarket,
        sample_size: stats.sample_size,
        last_price: Number.isFinite(input.last_price) ? (input.last_price as number) : null,
        last_time: times.length ? times[times.length - 1] : null,
        over,
        under,
        over_rate: stats.over_rate,
        under_rate: stats.under_rate,
        expected_over: stats.expected_over,
        expected_under: stats.expected_under,
        best_side,
        best_rate,
        expected_rate,
        edge,
        evidence,
        suggested_contract: best_side === 'over' ? 'DIGITOVER' : 'DIGITUNDER',
        reason: `Digits ${best_side === 'over' ? 'over' : 'under'} ${barrier} appeared ${formatPercent(
            best_rate
        )} of the time in ${stats.sample_size} ticks. The even-chance rate is about ${formatPercent(expected_rate)}.`,
    };
};

/** Return the best market that meets both limits, or null. Never invents one. */
export const pickBestMarket = (scans: TMarketScan[], min_sample = 200, min_edge = 0.03): TMarketScan | null => {
    const valid = scans
        .filter(scan => scan.sample_size >= min_sample && scan.edge >= min_edge)
        .sort((a, b) => b.edge * (b.evidence + 1) - a.edge * (a.evidence + 1));
    return valid.length ? valid[0] : null;
};

export type TSignalType = {
    value: string;
    label: string;
    needs_barrier: boolean;
    expected: (barrier: number) => number;
    matches: (digit: number, barrier: number) => boolean;
    condition: (barrier: number) => string;
};

export const SIGNAL_TYPES: TSignalType[] = [
    {
        value: 'DIGITOVER',
        label: 'Over',
        needs_barrier: true,
        expected: barrier => expectedOverRate(barrier),
        matches: (digit, barrier) => digit > barrier,
        condition: barrier => `Buy Over ${barrier} when the last digit is above ${barrier}.`,
    },
    {
        value: 'DIGITUNDER',
        label: 'Under',
        needs_barrier: true,
        expected: barrier => expectedUnderRate(barrier),
        matches: (digit, barrier) => digit < barrier,
        condition: barrier => `Buy Under ${barrier} when the last digit is below ${barrier}.`,
    },
    {
        value: 'DIGITEVEN',
        label: 'Even',
        needs_barrier: false,
        expected: () => 0.5,
        matches: digit => digit % 2 === 0,
        condition: () => 'Buy Even when the last digit is even.',
    },
    {
        value: 'DIGITODD',
        label: 'Odd',
        needs_barrier: false,
        expected: () => 0.5,
        matches: digit => digit % 2 === 1,
        condition: () => 'Buy Odd when the last digit is odd.',
    },
    {
        value: 'DIGITMATCH',
        label: 'Matches',
        needs_barrier: true,
        expected: () => 0.1,
        matches: (digit, barrier) => digit === barrier,
        condition: barrier => `Buy Matches ${barrier} when the last digit is ${barrier}.`,
    },
    {
        value: 'DIGITDIFF',
        label: 'Differs',
        needs_barrier: true,
        expected: () => 0.9,
        matches: (digit, barrier) => digit !== barrier,
        condition: barrier => `Buy Differs ${barrier} when the last digit is not ${barrier}.`,
    },
];

export const getSignalType = (value: string): TSignalType | undefined =>
    SIGNAL_TYPES.find(item => item.value === value);

export type TSignalResult = {
    contract_type: string;
    label: string;
    barrier: number;
    entry_condition: string;
    observed_count: number;
    observed_rate: number;
    expected_rate: number;
    edge: number;
    sample_size: number;
    evidence: number;
    confidence: 'Strong' | 'Moderate' | 'Weak';
    duration_ticks: number;
    supporting: string[];
    limitations: string[];
};

export const evaluateSignal = ({
    digits,
    contract_type,
    barrier,
}: {
    digits: number[];
    contract_type: string;
    barrier: number;
}): TSignalResult | null => {
    const type = getSignalType(contract_type);
    if (!type || !digits.length) return null;

    const safe_barrier = Number.isFinite(barrier) ? Math.max(0, Math.min(9, Math.round(barrier))) : 0;
    const observed_count = digits.filter(digit => type.matches(digit, safe_barrier)).length;
    const observed_rate = observed_count / digits.length;
    const expected_rate = type.expected(safe_barrier);
    const edge = observed_rate - expected_rate;
    const evidence = evidenceStrength(digits.length, edge);

    return {
        contract_type,
        label: type.label,
        barrier: safe_barrier,
        entry_condition: type.condition(safe_barrier),
        observed_count,
        observed_rate,
        expected_rate,
        edge,
        sample_size: digits.length,
        evidence,
        confidence: evidenceLabel(evidence),
        duration_ticks: 5,
        supporting: [
            `${observed_count} of ${digits.length} recent ticks met this condition (${formatPercent(observed_rate)}).`,
            `The even-chance rate is about ${formatPercent(expected_rate)}.`,
            `The difference is ${edge >= 0 ? '+' : ''}${(edge * 100).toFixed(1)} percentage points.`,
        ],
        limitations: [
            'Past digit frequency does not predict the next digit.',
            'Each tick is independent in a fair random market.',
            'A short sample can look strong by chance.',
            'This is an observation, not a guarantee or financial advice.',
        ],
    };
};

export type TBotContractType =
    | 'DIGITOVER'
    | 'DIGITUNDER'
    | 'DIGITMATCH'
    | 'DIGITDIFF'
    | 'DIGITEVEN'
    | 'DIGITODD'
    | 'CALL'
    | 'PUT';

export type TBotConfig = {
    symbol: string;
    market: string;
    submarket: string;
    contract_type: TBotContractType;
    prediction: number;
    stake: number;
    duration: number;
    duration_unit: 't' | 'm';
    currency: string;
};

const blockId = (): string => Math.random().toString(36).slice(2, 12);

const escapeXml = (value: string): string =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const contractMapping = (contract_type: TBotContractType) => {
    if (contract_type === 'CALL' || contract_type === 'PUT') {
        return { contract: contract_type, category: 'callput', tradetype: 'callput', needs_prediction: false };
    }
    if (contract_type === 'DIGITEVEN' || contract_type === 'DIGITODD') {
        return { contract: contract_type, category: 'digits', tradetype: 'evenodd', needs_prediction: false };
    }
    if (contract_type === 'DIGITMATCH' || contract_type === 'DIGITDIFF') {
        return { contract: contract_type, category: 'digits', tradetype: 'matchesdiffers', needs_prediction: true };
    }
    return { contract: contract_type, category: 'digits', tradetype: 'overunder', needs_prediction: true };
};

/**
 * Build a valid DBot XML strategy with the real trade_definition blocks.
 * It buys the exact market, contract type, prediction, duration and stake.
 * The bot is loaded for preview or use in Bot Builder. Loading never starts it.
 */
export const buildDigitBotXml = (config: TBotConfig): string => {
    const stake = Number.isFinite(config.stake) && config.stake > 0 ? config.stake : 1;
    const duration = Number.isFinite(config.duration) && config.duration > 0 ? Math.round(config.duration) : 1;
    const prediction = Math.max(0, Math.min(9, Math.round(Number.isFinite(config.prediction) ? config.prediction : 0)));
    const duration_unit = config.duration_unit === 'm' ? 'm' : 't';
    const mapping = contractMapping(config.contract_type);
    const prediction_xml = mapping.needs_prediction
        ? `
        <value name="PREDICTION">
          <block type="math_number_positive" id="${blockId()}">
            <field name="NUM">${prediction}</field>
          </block>
        </value>`
        : '';

    return `<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true" collection="false">
  <block type="trade_definition" id="${blockId()}" deletable="false" x="0" y="0">
    <statement name="TRADE_OPTIONS">
      <block type="trade_definition_market" id="${blockId()}" deletable="false" movable="false">
        <field name="MARKET_LIST">${escapeXml(config.market)}</field>
        <field name="SUBMARKET_LIST">${escapeXml(config.submarket)}</field>
        <field name="SYMBOL_LIST">${escapeXml(config.symbol)}</field>
        <next>
          <block type="trade_definition_tradetype" id="${blockId()}" deletable="false" movable="false">
            <field name="TRADETYPECAT_LIST">${mapping.category}</field>
            <field name="TRADETYPE_LIST">${mapping.tradetype}</field>
            <next>
              <block type="trade_definition_contracttype" id="${blockId()}" deletable="false" movable="false">
                <field name="TYPE_LIST">${mapping.contract}</field>
                <next>
                  <block type="trade_definition_candleinterval" id="${blockId()}" deletable="false" movable="false">
                    <field name="CANDLEINTERVAL_LIST">60</field>
                    <next>
                      <block type="trade_definition_restartbuysell" id="${blockId()}" deletable="false" movable="false">
                        <field name="TIME_MACHINE_ENABLED">FALSE</field>
                        <next>
                          <block type="trade_definition_restartonerror" id="${blockId()}" deletable="false" movable="false">
                            <field name="RESTARTONERROR">FALSE</field>
                          </block>
                        </next>
                      </block>
                    </next>
                  </block>
                </next>
              </block>
            </next>
          </block>
        </next>
      </block>
    </statement>
    <statement name="SUBMARKET">
      <block type="trade_definition_tradeoptions" id="${blockId()}">
        <mutation has_first_barrier="false" has_second_barrier="false" has_prediction="${mapping.needs_prediction}"></mutation>
        <field name="DURATIONTYPE_LIST">${duration_unit}</field>
        <value name="DURATION">
          <block type="math_number" id="${blockId()}">
            <field name="NUM">${duration}</field>
          </block>
        </value>
        <value name="AMOUNT">
          <block type="math_number" id="${blockId()}">
            <field name="NUM">${stake}</field>
          </block>
        </value>${prediction_xml}
      </block>
    </statement>
  </block>
  <block type="before_purchase" id="${blockId()}" x="0" y="900">
    <statement name="BEFOREPURCHASE_STACK">
      <block type="purchase" id="${blockId()}">
        <field name="PURCHASE_LIST">${mapping.contract}</field>
      </block>
    </statement>
  </block>
  <block type="after_purchase" id="${blockId()}" x="0" y="1080">
    <statement name="AFTERPURCHASE_STACK">
      <block type="trade_again" id="${blockId()}"></block>
    </statement>
  </block>
</xml>`;
};

export const freshnessLabel = (time: number | null, now = Date.now()): string => {
    if (!time) return 'Unknown';
    const seconds = Math.max(0, Math.round(now / 1000 - time));
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    return `${Math.round(minutes / 60)}h ago`;
};
