/**
 * Pure settings, contract discovery, compatibility, validation and math for
 * the Auto Hedger 2.0. No network calls and no Deriv writes live here.
 */

export type TExecutionMode = 'once' | 'continuous' | 'limited';
export type TRecoveryMode = 'fixed' | 'martingale' | 'combined' | 'independent';
export type TUnmatchedPolicy = 'stop' | 'retry';
export type THedgerMode = 'auto' | 'demo' | 'real';
export type TDurationUnit = 't' | 's' | 'm' | 'h' | 'd';
export type TContractParamKind = 'none' | 'barrier' | 'digit' | 'tick';
export type TPairRelation = 'opposing' | 'same' | 'mixed';

export type TSettings = {
    symbol: string;
    contract_a: string;
    contract_b: string;
    stake_a: string;
    stake_b: string;
    equal_stake: boolean;
    duration: string;
    duration_unit: TDurationUnit;
    same_duration: boolean;
    duration_b: string;
    duration_unit_b: TDurationUnit;
    barrier_a: string;
    barrier_b: string;
    prediction_a: string;
    prediction_b: string;
    execution_mode: TExecutionMode;
    cycles: string;
    cycle_delay_ms: string;
    take_profit: string;
    stop_loss: string;
    max_exposure: string;
    max_daily_loss: string;
    max_consecutive_losses: string;
    recovery_mode: TRecoveryMode;
    martingale_multiplier: string;
    max_martingale_steps: string;
    max_recovery_stake: string;
    martingale_multiplier_a: string;
    martingale_multiplier_b: string;
    max_steps_a: string;
    max_steps_b: string;
    reset_after_win: boolean;
    execution_timeout_ms: string;
    unmatched_policy: TUnmatchedPolicy;
    trading_mode: THedgerMode;
    sound: boolean;
    notifications: boolean;
};

/** One selectable contract discovered from the Deriv `contracts_for` response. */
export type TContractOption = {
    id: string;
    contract_type: string;
    label: string;
    category: string;
    contract_category?: string;
    barrier_category?: string;
    param_kind: TContractParamKind;
    second_barrier: boolean;
    duration_bounds: TDurationBound[];
};

export type TOffer = {
    contract_type: string;
    contract_category?: string;
    contract_display?: string;
    barrier_category?: string;
    min_duration?: string;
    max_duration?: string;
};

/** One duration range from `contracts_for`, for example 5t to 10t or 15s to 1d. */
export type TDurationBound = {
    min: number;
    min_unit: TDurationUnit;
    max: number;
    max_unit: TDurationUnit;
};

export type TContractSide = {
    option_id: string;
    contract_type: string;
    label: string;
    category: string;
    param_kind: TContractParamKind;
    second_barrier: boolean;
    barrier: string;
    prediction: string;
    stake: number;
    duration: number;
    duration_unit: TDurationUnit;
    duration_bounds: TDurationBound[];
};

export type TPairRuntime = {
    label: string;
    a: TContractSide;
    b: TContractSide;
    relation: TPairRelation;
    note: string;
};

export const HEDGER_SETTINGS_KEY = 'davies-auto-hedger-settings-v1';
export const HEDGER_DAILY_KEY = 'davies-auto-hedger-daily-v1';

export const DURATION_UNITS: Array<{ value: TDurationUnit; label: string }> = [
    { value: 't', label: 'Ticks' },
    { value: 's', label: 'Seconds' },
    { value: 'm', label: 'Minutes' },
    { value: 'h', label: 'Hours' },
    { value: 'd', label: 'Days' },
];

export const EXECUTION_MODES: Array<{ value: TExecutionMode; label: string; short: string; description: string }> = [
    {
        value: 'once',
        label: 'Mode A - Run once',
        short: 'Run once',
        description: 'Buy one pair, monitor both contracts and stop after the cycle is complete.',
    },
    {
        value: 'continuous',
        label: 'Mode B - Continuous',
        short: 'Continuous',
        description: 'Repeat paired cycles until STOP or a safety limit is reached. Cycles never overlap.',
    },
    {
        value: 'limited',
        label: 'Mode C - Limited cycles',
        short: 'Limited cycles',
        description: 'Run a set number of paired cycles, then stop automatically.',
    },
];

export const CYCLE_DELAYS: Array<{ value: string; label: string }> = [
    { value: '0', label: 'Immediate (next tick)' },
    { value: '1000', label: '1 second' },
    { value: '3000', label: '3 seconds' },
    { value: '5000', label: '5 seconds' },
    { value: '10000', label: '10 seconds' },
];

export const RECOVERY_MODES: Array<{ value: TRecoveryMode; label: string; description: string }> = [
    { value: 'fixed', label: 'A - Fixed stake', description: 'Both sides keep their configured stakes.' },
    {
        value: 'martingale',
        label: 'B - Martingale',
        description: 'Both stakes increase after a losing pair and reset after a winning pair.',
    },
    {
        value: 'combined',
        label: 'C - Combined recovery',
        description: 'Stakes scale from the real combined session loss. A win on one side does not always cover the other side.',
    },
    {
        value: 'independent',
        label: 'D - Independent recovery',
        description: 'Each side has its own multiplier and step limit.',
    },
];

/**
 * Display metadata only. This list never grants availability. The selectable
 * list always comes from the Deriv `contracts_for` response. Types from this
 * list that are missing from the response are shown as unavailable.
 */
export const REFERENCE_CONTRACTS: Array<{ contract_type: string; label: string; category: string }> = [
    { contract_type: 'CALL', label: 'Rise', category: 'Rise / Fall' },
    { contract_type: 'PUT', label: 'Fall', category: 'Rise / Fall' },
    { contract_type: 'HIGHER', label: 'Higher', category: 'Higher / Lower' },
    { contract_type: 'LOWER', label: 'Lower', category: 'Higher / Lower' },
    { contract_type: 'DIGITEVEN', label: 'Even', category: 'Digits' },
    { contract_type: 'DIGITODD', label: 'Odd', category: 'Digits' },
    { contract_type: 'DIGITOVER', label: 'Digit Over', category: 'Digits' },
    { contract_type: 'DIGITUNDER', label: 'Digit Under', category: 'Digits' },
    { contract_type: 'DIGITMATCH', label: 'Matches', category: 'Digits' },
    { contract_type: 'DIGITDIFF', label: 'Differs', category: 'Digits' },
    { contract_type: 'ONETOUCH', label: 'Touch', category: 'Touch / No Touch' },
    { contract_type: 'NOTOUCH', label: 'No Touch', category: 'Touch / No Touch' },
    { contract_type: 'EXPIRYMISS', label: 'Ends Out', category: 'Ends In / Ends Out' },
    { contract_type: 'EXPIRYRANGE', label: 'Ends In', category: 'Ends In / Ends Out' },
    { contract_type: 'RANGE', label: 'Stays In', category: 'Range' },
    { contract_type: 'UPORDOWN', label: 'Goes Out', category: 'Range' },
    { contract_type: 'TICKHIGH', label: 'High Tick', category: 'Tick Contracts' },
    { contract_type: 'TICKLOW', label: 'Low Tick', category: 'Tick Contracts' },
];

export const DEFAULT_SETTINGS: TSettings = {
    symbol: '',
    contract_a: 'CALL',
    contract_b: 'PUT',
    stake_a: '1',
    stake_b: '1',
    equal_stake: true,
    duration: '5',
    duration_unit: 't',
    same_duration: true,
    duration_b: '5',
    duration_unit_b: 't',
    barrier_a: '',
    barrier_b: '',
    prediction_a: '5',
    prediction_b: '5',
    execution_mode: 'limited',
    cycles: '10',
    cycle_delay_ms: '0',
    take_profit: '5',
    stop_loss: '5',
    max_exposure: '20',
    max_daily_loss: '20',
    max_consecutive_losses: '0',
    recovery_mode: 'fixed',
    martingale_multiplier: '2',
    max_martingale_steps: '3',
    max_recovery_stake: '10',
    martingale_multiplier_a: '2',
    martingale_multiplier_b: '2',
    max_steps_a: '3',
    max_steps_b: '3',
    reset_after_win: true,
    execution_timeout_ms: '15000',
    unmatched_policy: 'stop',
    trading_mode: 'auto',
    sound: true,
    notifications: false,
};

export type TValidationContext = {
    is_connected: boolean;
    is_logged_in: boolean;
    balance: number;
    is_virtual: boolean;
    catalog: TContractOption[];
};

export const parsePositive = (value: string | number | undefined | null): number => {
    const number = typeof value === 'number' ? value : Number(String(value ?? '').trim());
    return Number.isFinite(number) && number > 0 ? number : NaN;
};

export const parseWhole = (value: string | number | undefined | null): number => {
    const number = Number(String(value ?? '').trim());
    return Number.isInteger(number) && number >= 0 ? number : NaN;
};

export const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

export const formatMoney = (value: number | null | undefined, currency = 'USD'): string => {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    try {
        return new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency,
            maximumFractionDigits: 2,
        }).format(value);
    } catch {
        return `${round2(value).toFixed(2)} ${currency}`;
    }
};

export const formatDecimal = (value: number | null | undefined, digits = 4): string => {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    return value.toFixed(digits);
};

const UNIT_LABEL: Record<TDurationUnit, [string, string]> = {
    t: ['tick', 'ticks'],
    s: ['second', 'seconds'],
    m: ['minute', 'minutes'],
    h: ['hour', 'hours'],
    d: ['day', 'days'],
};

export const formatDuration = (duration: number | null | undefined, unit: TDurationUnit): string => {
    if (duration === null || duration === undefined || !Number.isFinite(duration)) return '—';
    const [one, many] = UNIT_LABEL[unit] ?? ['tick', 'ticks'];
    return `${duration} ${duration === 1 ? one : many}`;
};

/* ------------------------------------------------------------------ */
/* Deriv contract discovery                                            */
/* ------------------------------------------------------------------ */

export const contractParamKind = (
    contract_type: string,
    barrier_category?: string
): { param_kind: TContractParamKind; second_barrier: boolean } => {
    const type = contract_type.toUpperCase();
    if (['DIGITMATCH', 'DIGITDIFF', 'DIGITOVER', 'DIGITUNDER'].includes(type)) {
        return { param_kind: 'digit', second_barrier: false };
    }
    if (['TICKHIGH', 'TICKLOW'].includes(type)) {
        return { param_kind: 'tick', second_barrier: false };
    }
    if (['RANGE', 'UPORDOWN'].includes(type)) {
        return { param_kind: 'barrier', second_barrier: true };
    }
    if (['HIGHER', 'LOWER', 'ONETOUCH', 'NOTOUCH', 'EXPIRYMISS', 'EXPIRYRANGE'].includes(type)) {
        return { param_kind: 'barrier', second_barrier: false };
    }
    if ((type === 'CALL' || type === 'PUT') && /non_atm/i.test(barrier_category ?? '')) {
        return { param_kind: 'barrier', second_barrier: false };
    }
    return { param_kind: 'none', second_barrier: false };
};

const CATEGORY_NAMES: Record<string, string> = {
    callput: 'Rise / Fall',
    higherlower: 'Higher / Lower',
    digits: 'Digits',
    touchnotouch: 'Touch / No Touch',
    endsinout: 'Ends In / Ends Out',
    staysinout: 'Range',
    range: 'Range',
    highlowticks: 'Tick Contracts',
    asian: 'Asian',
    reset: 'Reset',
    callspread: 'Spreads',
    putspread: 'Spreads',
    multiplier: 'Multipliers',
    accumulator: 'Accumulators',
    vanilla: 'Vanilla',
    turbos: 'Turbo',
};

const TYPE_LABELS: Record<string, string> = {
    CALL: 'Rise',
    PUT: 'Fall',
    HIGHER: 'Higher',
    LOWER: 'Lower',
    DIGITEVEN: 'Even',
    DIGITODD: 'Odd',
    DIGITOVER: 'Digit Over',
    DIGITUNDER: 'Digit Under',
    DIGITMATCH: 'Matches',
    DIGITDIFF: 'Differs',
    ONETOUCH: 'Touch',
    NOTOUCH: 'No Touch',
    EXPIRYMISS: 'Ends Out',
    EXPIRYRANGE: 'Ends In',
    RANGE: 'Stays In',
    UPORDOWN: 'Goes Out',
    TICKHIGH: 'High Tick',
    TICKLOW: 'Low Tick',
};

const categoryFor = (offer: TOffer, contract_type: string): string => {
    const type = contract_type.toUpperCase();
    if (type === 'HIGHER' || type === 'LOWER') return 'Higher / Lower';
    if (type === 'EXPIRYMISS' || type === 'EXPIRYRANGE') return 'Ends In / Ends Out';
    if (type === 'RANGE' || type === 'UPORDOWN') return 'Range';
    if (type === 'TICKHIGH' || type === 'TICKLOW') return 'Tick Contracts';
    if (type === 'ONETOUCH' || type === 'NOTOUCH') return 'Touch / No Touch';
    if (type.startsWith('DIGIT')) return 'Digits';
    if (offer.contract_category && CATEGORY_NAMES[offer.contract_category.toLowerCase()]) {
        return CATEGORY_NAMES[offer.contract_category.toLowerCase()];
    }
    return offer.contract_category || 'Other';
};

/**
 * Deriv's Options API expects HIGHER/LOWER for barrier Rise/Fall contracts.
 * Older responses list the same products as CALL/PUT with a non-ATM barrier
 * category. Map both shapes to the same option id and API contract type.
 */
const optionIdFor = (offer: TOffer): string => {
    const type = offer.contract_type.toUpperCase();
    const { param_kind } = contractParamKind(type, offer.barrier_category);
    if ((type === 'CALL' || type === 'PUT') && param_kind === 'barrier') {
        return type === 'CALL' ? 'HIGHER' : 'LOWER';
    }
    return type;
};

/**
 * Build the selectable contract list from real `contracts_for` offers.
 * CALL/PUT keep separate ids for at-the-money (Rise/Fall) and out-of-the-money
 * (Higher/Lower) offers so the barrier requirement stays clear.
 */
const DURATION_TOKEN = /^(\d+)([tsmhd])$/i;

const parseDurationBound = (offer: TOffer): TDurationBound | null => {
    const min_match = DURATION_TOKEN.exec((offer.min_duration ?? '').trim());
    const max_match = DURATION_TOKEN.exec((offer.max_duration ?? '').trim());
    if (!min_match || !max_match) return null;
    return {
        min: Number(min_match[1]),
        min_unit: min_match[2].toLowerCase() as TDurationUnit,
        max: Number(max_match[1]),
        max_unit: max_match[2].toLowerCase() as TDurationUnit,
    };
};

export const buildContractCatalog = (offers: TOffer[]): TContractOption[] => {
    const by_id = new Map<string, TContractOption>();
    for (const offer of offers) {
        const raw_type = (offer.contract_type ?? '').toUpperCase();
        if (!raw_type) continue;
        const id = optionIdFor({ ...offer, contract_type: raw_type });
        const bound = parseDurationBound(offer);
        const existing = by_id.get(id);
        if (existing) {
            // The API returns one offer per duration range. Merge all ranges.
            if (bound) existing.duration_bounds.push(bound);
            continue;
        }
        const { param_kind, second_barrier } = contractParamKind(raw_type, offer.barrier_category);
        const is_barrier_call = (raw_type === 'CALL' || raw_type === 'PUT') && param_kind === 'barrier';
        const contract_type = is_barrier_call ? (raw_type === 'CALL' ? 'HIGHER' : 'LOWER') : raw_type;
        const label = is_barrier_call
            ? contract_type === 'HIGHER'
                ? 'Higher'
                : 'Lower'
            : offer.contract_display?.trim() || TYPE_LABELS[contract_type] || contract_type;
        let category = categoryFor(offer, raw_type);
        if (is_barrier_call) category = 'Higher / Lower';
        by_id.set(id, {
            id,
            contract_type,
            label,
            category,
            contract_category: offer.contract_category,
            barrier_category: offer.barrier_category,
            param_kind,
            second_barrier,
            duration_bounds: bound ? [bound] : [],
        });
    }
    return Array.from(by_id.values());
};

const boundSeconds = (value: number, unit: TDurationUnit): number | null =>
    unit === 't' ? null : value * UNIT_SECONDS[unit];

const tickDurationBounds = (bounds: TDurationBound[]): { min: number; max: number } | null => {
    const ticks = bounds.filter(bound => bound.min_unit === 't' && bound.max_unit === 't');
    if (!ticks.length) return null;
    return {
        min: Math.min(...ticks.map(bound => bound.min)),
        max: Math.max(...ticks.map(bound => bound.max)),
    };
};

const timeDurationBounds = (bounds: TDurationBound[]): { min: number; max: number } | null => {
    const times = bounds.filter(bound => bound.min_unit !== 't' && bound.max_unit !== 't');
    if (!times.length) return null;
    const mins = times.map(bound => boundSeconds(bound.min, bound.min_unit)).filter((v): v is number => v !== null);
    const maxs = times.map(bound => boundSeconds(bound.max, bound.max_unit)).filter((v): v is number => v !== null);
    if (!mins.length || !maxs.length) return null;
    return { min: Math.min(...mins), max: Math.max(...maxs) };
};

/** True when Deriv reports no duration ranges, so the check is skipped. */
export const durationBoundsFor = (
    option: Pick<TContractOption, 'duration_bounds'>,
    unit: TDurationUnit
): { min: number; max: number; label: string } | null => {
    const bounds = option.duration_bounds ?? [];
    if (!bounds.length) return null;
    if (unit === 't') {
        const ticks = tickDurationBounds(bounds);
        if (!ticks) return { min: NaN, max: NaN, label: 'ticks' };
        return {
            min: ticks.min,
            max: ticks.max,
            label: `${ticks.min} to ${ticks.max} ticks`,
        };
    }
    const times = timeDurationBounds(bounds);
    if (!times) return { min: NaN, max: NaN, label: 'time units' };
    return {
        min: Math.ceil(times.min / UNIT_SECONDS[unit]),
        max: Math.floor(times.max / UNIT_SECONDS[unit]),
        label: `${times.min} seconds to ${times.max} seconds`,
    };
};

/** First valid duration for this contract, or null when the current one already fits. */
export const fitDuration = (
    option: Pick<TContractOption, 'duration_bounds'>,
    duration: number,
    unit: TDurationUnit
): number | null => {
    const range = durationBoundsFor(option, unit);
    if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return null;
    if (Number.isFinite(duration) && duration >= range.min && duration <= range.max) return null;
    if (Number.isFinite(duration) && duration > range.max) return Math.max(1, range.max);
    return Math.max(1, range.min);
};

/** Reference types that the selected market does not offer. Shown disabled. */
export const unavailableReferenceContracts = (catalog: TContractOption[]): Array<{ contract_type: string; label: string; category: string }> => {
    if (!catalog.length) return [];
    const types = new Set(catalog.map(option => option.contract_type));
    return REFERENCE_CONTRACTS.filter(item => !types.has(item.contract_type));
};

/** Move old CALL/PUT non-ATM ids to HIGHER/LOWER when the market offers them. */
export const resolveOptionId = (option_id: string, catalog: TContractOption[]): string => {
    if (catalog.some(option => option.id === option_id)) return option_id;
    const type = option_id.split('|')[0].toUpperCase();
    if (/non_atm/i.test(option_id) && type === 'CALL') {
        const higher = catalog.find(option => option.contract_type === 'HIGHER');
        if (higher) return higher.id;
    }
    if (/non_atm/i.test(option_id) && type === 'PUT') {
        const lower = catalog.find(option => option.contract_type === 'LOWER');
        if (lower) return lower.id;
    }
    return option_id;
};

export const getContractOption = (option_id: string, catalog: TContractOption[]): TContractOption | null => {
    const exact = catalog.find(option => option.id === option_id);
    if (exact) return exact;
    const type = option_id.split('|')[0].toUpperCase();
    const is_non_atm = /non_atm/i.test(option_id);
    const mapped_type = is_non_atm && type === 'CALL' ? 'HIGHER' : is_non_atm && type === 'PUT' ? 'LOWER' : type;
    const by_type = catalog.find(option => option.contract_type === mapped_type);
    if (by_type) return by_type;
    const ref = REFERENCE_CONTRACTS.find(item => item.contract_type === mapped_type);
    if (!ref) return null;
    const { param_kind, second_barrier } = contractParamKind(mapped_type);
    return {
        id: option_id,
        contract_type: mapped_type,
        label: ref.label,
        category: ref.category,
        param_kind,
        second_barrier,
        duration_bounds: [],
    };
};

/** A safe starting barrier for a barrier contract, based on the contract type. */
export const defaultBarrierFor = (option: Pick<TContractOption, 'contract_type' | 'second_barrier'>): string => {
    if (option.second_barrier) return '-0.10, +0.10';
    if (option.contract_type.toUpperCase() === 'LOWER') return '-0.10';
    return '+0.10';
};

/* ------------------------------------------------------------------ */
/* Settings helpers                                                    */
/* ------------------------------------------------------------------ */

export const effectiveStakes = (settings: TSettings): { stake_a: number; stake_b: number } => {
    const stake_a = parsePositive(settings.stake_a);
    const stake_b = settings.equal_stake ? stake_a : parsePositive(settings.stake_b);
    return { stake_a, stake_b };
};

export const effectiveDurations = (
    settings: TSettings
): { duration_a: number; unit_a: TDurationUnit; duration_b: number; unit_b: TDurationUnit } => {
    const duration_a = parsePositive(settings.duration);
    const unit_a = settings.duration_unit;
    const duration_b = settings.same_duration ? duration_a : parsePositive(settings.duration_b);
    const unit_b = settings.same_duration ? unit_a : settings.duration_unit_b;
    return { duration_a, unit_a, duration_b, unit_b };
};

const UNIT_SECONDS: Record<Exclude<TDurationUnit, 't'>, number> = { s: 1, m: 60, h: 3600, d: 86400 };

/** Settlement length in seconds. Tick contracts return null (counted in ticks). */
export const settlementSeconds = (duration: number, unit: TDurationUnit): number | null => {
    if (!Number.isFinite(duration) || duration <= 0) return null;
    if (unit === 't') return null;
    return duration * UNIT_SECONDS[unit];
};

export const durationsMatch = (
    duration_a: number,
    unit_a: TDurationUnit,
    duration_b: number,
    unit_b: TDurationUnit
): boolean => {
    if (!Number.isFinite(duration_a) || !Number.isFinite(duration_b)) return false;
    if (unit_a === unit_b) return duration_a === duration_b;
    const sec_a = settlementSeconds(duration_a, unit_a);
    const sec_b = settlementSeconds(duration_b, unit_b);
    return sec_a !== null && sec_b !== null && sec_a === sec_b;
};

export const maxCycles = (settings: TSettings): number => {
    if (settings.execution_mode === 'once') return 1;
    if (settings.execution_mode === 'continuous') return 0;
    const cycles = parseWhole(settings.cycles);
    return Number.isFinite(cycles) ? cycles : 0;
};

export const getSide = (settings: TSettings, side: 'A' | 'B', catalog: TContractOption[]): TContractSide => {
    const option_id = side === 'A' ? settings.contract_a : settings.contract_b;
    const option = getContractOption(option_id, catalog) ?? {
        id: option_id,
        contract_type: option_id.split('|')[0].toUpperCase() || 'CALL',
        label: TYPE_LABELS[option_id.split('|')[0].toUpperCase()] || option_id,
        category: 'Other',
        param_kind: 'none' as TContractParamKind,
        second_barrier: false,
        duration_bounds: [],
    };
    const durations = effectiveDurations(settings);
    const stakes = effectiveStakes(settings);
    return {
        option_id: option.id,
        contract_type: option.contract_type,
        label: option.label,
        category: option.category,
        param_kind: option.param_kind,
        second_barrier: option.second_barrier,
        barrier: (side === 'A' ? settings.barrier_a : settings.barrier_b).trim(),
        prediction: (side === 'A' ? settings.prediction_a : settings.prediction_b).trim(),
        stake: side === 'A' ? stakes.stake_a : stakes.stake_b,
        duration: side === 'A' ? durations.duration_a : durations.duration_b,
        duration_unit: side === 'A' ? durations.unit_a : durations.unit_b,
        duration_bounds: option.duration_bounds ?? [],
    };
};

/* ------------------------------------------------------------------ */
/* Pair compatibility                                                  */
/* ------------------------------------------------------------------ */

export type TOutcomeKey = 'a_wins' | 'b_wins' | 'both_win' | 'both_lose';

export type TPairCompatibility = {
    errors: string[];
    warnings: string[];
    relation: TPairRelation;
    note: string;
    timing: {
        compatible: boolean;
        duration_a: number;
        unit_a: TDurationUnit;
        duration_b: number;
        unit_b: TDurationUnit;
        note: string;
    };
    outcomes: Array<{ key: TOutcomeKey; label: string; possible: boolean }>;
};

const sameBarrier = (a: TContractSide, b: TContractSide): boolean =>
    a.barrier.replace(/\s+/g, '') === b.barrier.replace(/\s+/g, '') && a.barrier.length > 0;

export const validatePairCompatibility = (
    settings: TSettings,
    catalog: TContractOption[]
): TPairCompatibility => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const side_a = getSide(settings, 'A', catalog);
    const side_b = getSide(settings, 'B', catalog);
    const durations = effectiveDurations(settings);

    if (catalog.length) {
        const available = new Set(catalog.map(option => option.id));
        if (!available.has(resolveOptionId(settings.contract_a, catalog))) {
            errors.push(`Contract A (${side_a.label}) is not offered for this market. Choose another contract or market.`);
        }
        if (!available.has(resolveOptionId(settings.contract_b, catalog))) {
            errors.push(`Contract B (${side_b.label}) is not offered for this market. Choose another contract or market.`);
        }
    }

    const checkParam = (side: TContractSide, key: 'A' | 'B') => {
        if (side.param_kind === 'barrier') {
            if (!side.barrier) {
                errors.push(`Enter a barrier for Contract ${key}.`);
            } else if (!side.second_barrier && side.barrier.includes(',')) {
                errors.push(`Contract ${key} needs one barrier only (for example +0.10).`);
            } else if (side.second_barrier) {
                const parts = side.barrier.split(',').map(part => part.trim());
                if (parts.length !== 2 || !parts[0] || !parts[1]) {
                    errors.push(`Contract ${key} needs two barriers as "low, high".`);
                }
            }
        }
        if (side.param_kind === 'digit') {
            const digit = Number(side.prediction);
            if (!Number.isInteger(digit) || digit < 0 || digit > 9) {
                errors.push(`Contract ${key} prediction digit must be from 0 to 9.`);
            }
        }
        if (side.param_kind === 'tick') {
            const tick = Number(side.prediction);
            if (!Number.isInteger(tick) || tick < 1 || tick > 10) {
                errors.push(`Contract ${key} selected tick must be from 1 to 10.`);
            }
        }
    };
    checkParam(side_a, 'A');
    checkParam(side_b, 'B');

    if (!settings.same_duration && !durationsMatch(durations.duration_a, durations.unit_a, durations.duration_b, durations.unit_b)) {
        errors.push(
            'Contract A and Contract B end at different times. A matched hedge needs the same duration for both sides.'
        );
    }

    // Duration limits from the live Derive contract list (for example Higher/Lower ticks need 5 to 10).
    const checkDurationBounds = (side: TContractSide, key: 'A' | 'B') => {
        const range = durationBoundsFor(side, side.duration_unit);
        if (!range || !Number.isFinite(side.duration)) return;
        if (!Number.isFinite(range.min) || !Number.isFinite(range.max)) {
            errors.push(`Contract ${key} (${side.label}) is not offered with this duration unit. Choose another unit.`);
            return;
        }
        if (side.duration < range.min || side.duration > range.max) {
            errors.push(`Contract ${key} (${side.label}) duration must be from ${range.label}.`);
        }
    };
    checkDurationBounds(side_a, 'A');
    if (!settings.same_duration) checkDurationBounds(side_b, 'B');
    else if (side_a.option_id !== side_b.option_id || side_a.duration_bounds !== side_b.duration_bounds) {
        // Same duration value, but the second contract can have tighter limits.
        const range = durationBoundsFor(side_b, side_b.duration_unit);
        if (range && Number.isFinite(side_b.duration) && Number.isFinite(range.min) && Number.isFinite(range.max)) {
            if (side_b.duration < range.min || side_b.duration > range.max) {
                errors.push(`Contract B (${side_b.label}) duration must be from ${range.label}.`);
            }
        } else if (range && Number.isFinite(side_b.duration) && (!Number.isFinite(range.min) || !Number.isFinite(range.max))) {
            errors.push(`Contract B (${side_b.label}) is not offered with this duration unit. Choose another unit.`);
        }
    }

    // Settlement relationship.
    const type_a = side_a.contract_type;
    const type_b = side_b.contract_type;
    const pair_key = [type_a, type_b].sort().join('+');
    let relation: TPairRelation = 'mixed';
    let note = 'The two contracts have different settlement conditions. Check the outcome table before you start.';
    let strict_complement = false;

    if (
        (type_a === 'CALL' && type_b === 'PUT' && side_a.param_kind === 'none' && side_b.param_kind === 'none') ||
        (type_a === 'PUT' && type_b === 'CALL' && side_a.param_kind === 'none' && side_b.param_kind === 'none')
    ) {
        relation = 'opposing';
        note = 'Rise and Fall oppose each other. If the exit price equals the entry price, both sides can lose.';
    } else if (pair_key === 'HIGHER+LOWER' && sameBarrier(side_a, side_b)) {
        relation = 'opposing';
        note = 'Higher and Lower use the same barrier. One side wins unless the exit spot equals the barrier, then both sides lose.';
    } else if (pair_key === 'HIGHER+LOWER') {
        relation = 'mixed';
        note = 'Higher and Lower use different barriers. The contracts can both win, and both can lose.';
    } else if (pair_key === 'DIGITEVEN+DIGITODD') {
        relation = 'opposing';
        strict_complement = true;
        note = 'Even and Odd oppose each other. The last digit is even or odd, so exactly one side wins.';
    } else if (pair_key === 'DIGITDIFF+DIGITMATCH' && side_a.prediction === side_b.prediction) {
        relation = 'opposing';
        strict_complement = true;
        note = 'Matches and Differs use the same digit. Exactly one side wins.';
    } else if (pair_key === 'DIGITDIFF+DIGITMATCH') {
        relation = 'mixed';
        note = 'Matches and Differs use different digits. They can win or lose together, and both can lose.';
    } else if (pair_key === 'DIGITOVER+DIGITUNDER') {
        relation = 'mixed';
        note =
            side_a.prediction === side_b.prediction
                ? 'Digit Over and Digit Under with the same digit: the exact digit loses both sides. Both can lose.'
                : 'Digit Over and Digit Under use different digits. Settlement conditions differ. Both can lose.';
    } else if (
        pair_key === 'NOTOUCH+ONETOUCH' &&
        sameBarrier(side_a, side_b)
    ) {
        relation = 'opposing';
        strict_complement = true;
        note = 'Touch and No Touch use the same barrier. Exactly one side wins when the contract ends.';
    } else if (pair_key === 'NOTOUCH+ONETOUCH') {
        relation = 'mixed';
        note = 'Touch and No Touch use different barriers. The contracts can both win, and both can lose.';
    } else if (side_a.option_id === side_b.option_id) {
        const same_params =
            side_a.param_kind === 'none' ||
            (side_a.param_kind === 'digit' && side_a.prediction === side_b.prediction) ||
            (side_a.param_kind === 'barrier' && side_a.barrier === side_b.barrier);
        if (same_params) {
            relation = 'same';
            note = 'Both contracts are the same type with the same parameters. They win or lose together. This is not an opposing hedge.';
        } else {
            relation = 'mixed';
            note = 'Both contracts are the same type with different parameters. Both can win, and both can lose.';
        }
    } else if (type_a === type_b) {
        relation = 'mixed';
        note = 'Both contracts are the same family with different settings. Both can win, and both can lose.';
    }

    if (relation === 'same') {
        warnings.push('Both sides are the same contract. The pair will not offset itself.');
    }

    // Timing compatibility note.
    const timing_match = durationsMatch(durations.duration_a, durations.unit_a, durations.duration_b, durations.unit_b);
    const timing = {
        compatible: timing_match,
        duration_a: durations.duration_a,
        unit_a: durations.unit_a,
        duration_b: durations.duration_b,
        unit_b: durations.unit_b,
        note: timing_match
            ? `Both contracts end after ${formatDuration(durations.duration_a, durations.unit_a)}.`
            : `Contract A ends after ${formatDuration(durations.duration_a, durations.unit_a)} and Contract B ends after ${formatDuration(durations.duration_b, durations.unit_b)}.`,
    };

    const label_a = side_a.label;
    const label_b = side_b.label;
    const outcomes: TPairCompatibility['outcomes'] = [
        {
            key: 'a_wins',
            label: `${label_a} wins, ${label_b} loses`,
            possible: relation !== 'same',
        },
        {
            key: 'b_wins',
            label: `${label_b} wins, ${label_a} loses`,
            possible: relation !== 'same',
        },
        {
            key: 'both_win',
            label: 'Both contracts win',
            possible: relation === 'same' || relation === 'mixed',
        },
        {
            key: 'both_lose',
            label: 'Both contracts lose',
            possible: !strict_complement,
        },
    ];

    return { errors, warnings, relation, note, timing, outcomes };
};

/**
 * Move the duration into the valid range of the selected contracts.
 * Used when a contract or unit changes, or when a saved session loads.
 */
export const optionDurationFit = (settings: TSettings, catalog: TContractOption[]): Partial<TSettings> => {
    const patch: Partial<TSettings> = {};
    const durations = effectiveDurations(settings);
    const option_a = getContractOption(resolveOptionId(settings.contract_a, catalog), catalog);
    const option_b = getContractOption(resolveOptionId(settings.contract_b, catalog), catalog);
    const fit_a = option_a ? fitDuration(option_a, durations.duration_a, durations.unit_a) : null;
    const fit_b = option_b ? fitDuration(option_b, durations.duration_b, durations.unit_b) : null;
    if (settings.same_duration) {
        const target = fit_a ?? fit_b;
        if (target !== null) {
            patch.duration = String(target);
            patch.duration_b = String(target);
        }
    } else {
        if (fit_a !== null) patch.duration = String(fit_a);
        if (fit_b !== null) patch.duration_b = String(fit_b);
    }
    return patch;
};

export const getPair = (
    settings: TSettings,
    catalog: TContractOption[]
): TPairRuntime => {
    const side_a = getSide(settings, 'A', catalog);
    const side_b = getSide(settings, 'B', catalog);
    const compatibility = validatePairCompatibility(settings, catalog);
    return {
        label: `${side_a.label} + ${side_b.label}`,
        a: side_a,
        b: side_b,
        relation: compatibility.relation,
        note: compatibility.note,
    };
};

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export const validateSettings = (settings: TSettings, ctx: TValidationContext): string[] => {
    const errors: string[] = [];

    if (!ctx.is_logged_in) errors.push('Log in to a Deriv account to trade.');
    if (!ctx.is_connected) errors.push('Deriv is not connected. No trade can be sent.');
    if (settings.trading_mode === 'demo' && ctx.is_logged_in && !ctx.is_virtual) {
        errors.push('Demo mode is selected, but the active account is a real account. Switch to a demo account.');
    }
    if (settings.trading_mode === 'real' && ctx.is_logged_in && ctx.is_virtual) {
        errors.push('Real mode is selected, but the active account is a demo account. Switch to a real account.');
    }
    if (!settings.symbol) errors.push('Select a market.');

    if (ctx.catalog.length) {
        errors.push(...validatePairCompatibility(settings, ctx.catalog).errors);
    } else {
        // Before contract discovery completes, still check parameter fields.
        errors.push(...validatePairCompatibility(settings, []).errors);
    }

    const stakes = effectiveStakes(settings);
    if (!Number.isFinite(stakes.stake_a) || stakes.stake_a <= 0) errors.push('Contract A stake must be greater than 0.');
    if (!Number.isFinite(stakes.stake_b) || stakes.stake_b <= 0) errors.push('Contract B stake must be greater than 0.');

    const durations = effectiveDurations(settings);
    const checkDuration = (duration: number, unit: TDurationUnit, key: string) => {
        if (!Number.isFinite(duration) || !Number.isInteger(duration)) {
            errors.push(`Contract ${key} duration must be a whole number greater than 0.`);
        } else if (unit === 't' && duration > 10) {
            errors.push(`Contract ${key} tick duration must be from 1 to 10 ticks.`);
        }
    };
    checkDuration(durations.duration_a, durations.unit_a, 'A');
    if (!settings.same_duration) checkDuration(durations.duration_b, durations.unit_b, 'B');

    const side_a = getSide(settings, 'A', ctx.catalog);
    const side_b = getSide(settings, 'B', ctx.catalog);
    const needs_barrier = side_a.param_kind === 'barrier' || side_b.param_kind === 'barrier';
    const needs_digit = side_a.param_kind === 'digit' || side_b.param_kind === 'digit';
    const needs_tick = side_a.param_kind === 'tick' || side_b.param_kind === 'tick';
    // Only repeat parameter checks here when the catalog is not loaded yet.
    if (!ctx.catalog.length) {
        if (needs_barrier) {
            if (side_a.param_kind === 'barrier' && !settings.barrier_a.trim()) errors.push('Enter a barrier for Contract A.');
            if (side_b.param_kind === 'barrier' && !settings.barrier_b.trim()) errors.push('Enter a barrier for Contract B.');
        }
        if (needs_digit) {
            const digit_a = Number(settings.prediction_a);
            const digit_b = Number(settings.prediction_b);
            if (side_a.param_kind === 'digit' && (!Number.isInteger(digit_a) || digit_a < 0 || digit_a > 9)) {
                errors.push('Contract A prediction digit must be from 0 to 9.');
            }
            if (side_b.param_kind === 'digit' && (!Number.isInteger(digit_b) || digit_b < 0 || digit_b > 9)) {
                errors.push('Contract B prediction digit must be from 0 to 9.');
            }
        }
        if (needs_tick) {
            const tick_a = Number(settings.prediction_a);
            const tick_b = Number(settings.prediction_b);
            if (side_a.param_kind === 'tick' && (!Number.isInteger(tick_a) || tick_a < 1 || tick_a > 10)) {
                errors.push('Contract A selected tick must be from 1 to 10.');
            }
            if (side_b.param_kind === 'tick' && (!Number.isInteger(tick_b) || tick_b < 1 || tick_b > 10)) {
                errors.push('Contract B selected tick must be from 1 to 10.');
            }
        }
    }

    const total = (Number.isFinite(stakes.stake_a) ? stakes.stake_a : 0) + (Number.isFinite(stakes.stake_b) ? stakes.stake_b : 0);
    const max_exposure = parsePositive(settings.max_exposure);
    if (!Number.isFinite(max_exposure)) errors.push('Maximum total exposure must be greater than 0.');
    else if (total > max_exposure) errors.push('The pair stake is more than the maximum total exposure.');

    if (ctx.balance > 0 && total > ctx.balance) errors.push('The pair stake is more than the account balance.');

    if (settings.execution_mode === 'limited') {
        const cycles = parseWhole(settings.cycles);
        if (!Number.isFinite(cycles) || cycles < 1) errors.push('Maximum number of cycles must be a whole number from 1.');
    }
    const delay = parseWhole(settings.cycle_delay_ms);
    if (!Number.isFinite(delay) || delay > 600000) {
        errors.push('Cycle delay must be a whole number from 0 to 600000 milliseconds.');
    }

    const tp = Number(settings.take_profit);
    if (!Number.isFinite(tp) || tp < 0) errors.push('Take profit must be 0 or more.');
    if (!Number.isFinite(parsePositive(settings.stop_loss))) errors.push('Stop loss must be greater than 0.');
    if (!Number.isFinite(parsePositive(settings.max_daily_loss))) errors.push('Maximum daily loss must be greater than 0.');
    const max_consecutive = parseWhole(settings.max_consecutive_losses);
    if (!Number.isFinite(max_consecutive)) errors.push('Maximum consecutive losing cycles must be a whole number from 0.');

    if (settings.recovery_mode === 'martingale' || settings.recovery_mode === 'combined') {
        const multiplier = parsePositive(settings.martingale_multiplier);
        if (!Number.isFinite(multiplier) || multiplier < 1) errors.push('Martingale multiplier must be 1 or more.');
        if (!Number.isFinite(parseWhole(settings.max_martingale_steps))) {
            errors.push('Maximum martingale steps must be a whole number.');
        }
    }
    if (settings.recovery_mode === 'independent') {
        if (!Number.isFinite(parsePositive(settings.martingale_multiplier_a)) || Number(settings.martingale_multiplier_a) < 1)
            errors.push('Contract A multiplier must be 1 or more.');
        if (!Number.isFinite(parsePositive(settings.martingale_multiplier_b)) || Number(settings.martingale_multiplier_b) < 1)
            errors.push('Contract B multiplier must be 1 or more.');
        if (!Number.isFinite(parseWhole(settings.max_steps_a))) errors.push('Contract A max steps must be a whole number.');
        if (!Number.isFinite(parseWhole(settings.max_steps_b))) errors.push('Contract B max steps must be a whole number.');
    }

    const max_recovery_stake = parsePositive(settings.max_recovery_stake);
    if (!Number.isFinite(max_recovery_stake)) errors.push('Maximum recovery stake must be greater than 0.');

    const timeout = parsePositive(settings.execution_timeout_ms);
    if (!Number.isFinite(timeout) || timeout < 2000 || timeout > 60000) {
        errors.push('Execution timeout must be from 2000 to 60000 milliseconds.');
    }

    return Array.from(new Set(errors));
};

/* ------------------------------------------------------------------ */
/* Pair math                                                           */
/* ------------------------------------------------------------------ */

export type TProposalLite = {
    id?: string;
    ask_price: number;
    payout: number;
    spot?: number;
    longcode?: string;
    contract_type?: string;
};

export type TPairMath = {
    stake_a: number;
    stake_b: number;
    total_cost: number;
    payout_a: number;
    payout_b: number;
    combined_payout: number;
    a_wins: number;
    b_wins: number;
    both_win: number;
    both_lose: number;
    best_outcome: number;
    worst_outcome: number;
};

/**
 * Combined result for every possible settlement outcome.
 * A contract that wins pays `payout - stake`; a contract that loses pays `-stake`.
 * This never assumes that one winning contract covers the losing contract.
 */
export const computePairMath = (
    stake_a: number,
    stake_b: number,
    payout_a: number,
    payout_b: number
): TPairMath => {
    const a_profit = payout_a - stake_a;
    const b_profit = payout_b - stake_b;
    const a_wins = round2(a_profit - stake_b);
    const b_wins = round2(b_profit - stake_a);
    const both_win = round2(a_profit + b_profit);
    const both_lose = round2(-stake_a - stake_b);
    const outcomes = [a_wins, b_wins, both_win, both_lose];
    return {
        stake_a,
        stake_b,
        total_cost: round2(stake_a + stake_b),
        payout_a: round2(payout_a),
        payout_b: round2(payout_b),
        combined_payout: round2(payout_a + payout_b),
        a_wins,
        b_wins,
        both_win,
        both_lose,
        best_outcome: Math.max(...outcomes),
        worst_outcome: Math.min(...outcomes),
    };
};

/* ------------------------------------------------------------------ */
/* Recovery                                                            */
/* ------------------------------------------------------------------ */

export type TRecoveryState = {
    steps: number;
    streak_a: number;
    streak_b: number;
};

export const initialRecoveryState = (): TRecoveryState => ({ steps: 0, streak_a: 0, streak_b: 0 });

export type TCycleResult = {
    pnl: number;
    session_pnl: number;
    a_won: boolean;
    b_won: boolean;
};

export type TRecoveryResult = TRecoveryState & {
    stake_a: number;
    stake_b: number;
    note: string;
};

const capStake = (base: number, multiplier: number, steps: number): number => round2(base * multiplier ** steps);

/**
 * Calculate the next cycle stakes from the real combined result.
 * Every branch is capped by the step limit; the engine also checks the
 * result against the max exposure and balance before it places an order.
 */
export const computeNextStakes = (
    settings: TSettings,
    result: TCycleResult,
    previous: TRecoveryState
): TRecoveryResult => {
    const { stake_a: base_a, stake_b: base_b } = effectiveStakes(settings);
    const safe_a = Number.isFinite(base_a) ? base_a : 0;
    const safe_b = Number.isFinite(base_b) ? base_b : 0;
    const max_steps = Math.max(0, Math.trunc(parsePositive(settings.max_martingale_steps) || 0));
    const multiplier = Math.max(1, parsePositive(settings.martingale_multiplier) || 1);
    const lost = result.pnl < 0;
    const keep_on_win = settings.reset_after_win === false;
    // Cap every recovery stake at the configured maximum recovery stake.
    const recovery_cap = parsePositive(settings.max_recovery_stake);
    const capped = (value: number, step: number): number => {
        const rounded = round2(value);
        if (step > 0 && Number.isFinite(recovery_cap) && recovery_cap > 0) return Math.min(rounded, round2(recovery_cap));
        return rounded;
    };

    if (settings.recovery_mode === 'fixed') {
        return { stake_a: safe_a, stake_b: safe_b, steps: 0, streak_a: 0, streak_b: 0, note: 'Fixed stake' };
    }

    if (settings.recovery_mode === 'martingale') {
        const steps = lost ? Math.min(max_steps, previous.steps + 1) : keep_on_win ? previous.steps : 0;
        return {
            stake_a: capped(capStake(safe_a, multiplier, steps), steps),
            stake_b: capped(capStake(safe_b, multiplier, steps), steps),
            steps,
            streak_a: 0,
            streak_b: 0,
            note: lost
                ? `Martingale step ${steps} of ${max_steps}`
                : keep_on_win
                  ? `Step ${steps} kept after a non-losing pair`
                  : 'Reset after a non-losing pair',
        };
    }

    if (settings.recovery_mode === 'combined') {
        const base_cost = safe_a + safe_b;
        const in_loss = lost || result.session_pnl < 0;
        if (!in_loss || base_cost <= 0) {
            if (keep_on_win && previous.steps > 0) {
                const keep_steps = Math.min(max_steps, previous.steps);
                const factor_keep = multiplier ** keep_steps;
                return {
                    stake_a: capped(safe_a * factor_keep, keep_steps),
                    stake_b: capped(safe_b * factor_keep, keep_steps),
                    steps: keep_steps,
                    streak_a: 0,
                    streak_b: 0,
                    note: `Recovery steps kept after a non-losing pair (step ${keep_steps})`,
                };
            }
            return { stake_a: safe_a, stake_b: safe_b, steps: 0, streak_a: 0, streak_b: 0, note: 'Recovered to base stake' };
        }
        const steps = Math.min(max_steps, previous.steps + 1);
        const loss_to_cover = Math.max(Math.abs(result.session_pnl), Math.abs(result.pnl));
        const factor = Math.min(100, 1 + loss_to_cover / base_cost);
        return {
            stake_a: capped(safe_a * factor, steps),
            stake_b: capped(safe_b * factor, steps),
            steps,
            streak_a: 0,
            streak_b: 0,
            note: `Combined recovery step ${steps} of ${max_steps} (factor ${factor.toFixed(2)}x)`,
        };
    }

    // Independent recovery: each side grows only when that side loses.
    const max_a = Math.max(0, Math.trunc(parsePositive(settings.max_steps_a) || 0));
    const max_b = Math.max(0, Math.trunc(parsePositive(settings.max_steps_b) || 0));
    const mult_a = Math.max(1, parsePositive(settings.martingale_multiplier_a) || 1);
    const mult_b = Math.max(1, parsePositive(settings.martingale_multiplier_b) || 1);
    const streak_a = result.a_won ? (keep_on_win ? previous.streak_a : 0) : Math.min(max_a, previous.streak_a + 1);
    const streak_b = result.b_won ? (keep_on_win ? previous.streak_b : 0) : Math.min(max_b, previous.streak_b + 1);
    return {
        stake_a: capped(capStake(safe_a, mult_a, streak_a), streak_a),
        stake_b: capped(capStake(safe_b, mult_b, streak_b), streak_b),
        steps: Math.max(streak_a, streak_b),
        streak_a,
        streak_b,
        note: `A step ${streak_a}/${max_a}, B step ${streak_b}/${max_b}`,
    };
};

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

export type TDailyRecord = {
    date: string;
    account: string;
    realized_pnl: number;
    paired_trades: number;
};

const todayKey = (now = new Date()): string => {
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

export const loadDailyRecord = (account: string): TDailyRecord => {
    const empty: TDailyRecord = { date: todayKey(), account, realized_pnl: 0, paired_trades: 0 };
    try {
        const raw = window.localStorage.getItem(HEDGER_DAILY_KEY);
        if (!raw) return empty;
        const parsed = JSON.parse(raw) as Partial<TDailyRecord>;
        if (parsed.account !== account || parsed.date !== todayKey()) return empty;
        return {
            date: todayKey(),
            account,
            realized_pnl: Number(parsed.realized_pnl) || 0,
            paired_trades: Number(parsed.paired_trades) || 0,
        };
    } catch {
        return empty;
    }
};

export const saveDailyRecord = (record: TDailyRecord): void => {
    try {
        window.localStorage.setItem(HEDGER_DAILY_KEY, JSON.stringify(record));
    } catch {
        // The record still lasts for this session.
    }
};

const LEGACY_PAIR_MAP: Record<string, [string, string]> = {
    rise_fall: ['CALL', 'PUT'],
    higher_lower: ['HIGHER', 'LOWER'],
    even_odd: ['DIGITEVEN', 'DIGITODD'],
    match_differ: ['DIGITMATCH', 'DIGITDIFF'],
    touch_notouch: ['ONETOUCH', 'NOTOUCH'],
};

/** Upgrade older saved settings without losing the user's values. */
export const migrateSettings = (raw: Record<string, unknown>): TSettings => {
    const next: TSettings = { ...DEFAULT_SETTINGS };
    const target = next as unknown as Record<string, unknown>;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        const value = raw[key];
        if (value === undefined || value === null) continue;
        if (typeof DEFAULT_SETTINGS[key as keyof TSettings] === 'boolean') {
            if (typeof value === 'boolean') target[key] = value;
        } else if (value !== undefined) {
            target[key] = String(value);
        }
    }
    if (!raw.contract_a || !raw.contract_b) {
        const legacy_pair = typeof raw.pair_id === 'string' ? raw.pair_id : '';
        const mapped = LEGACY_PAIR_MAP[legacy_pair];
        if (mapped) {
            next.contract_a = mapped[0];
            next.contract_b = mapped[1];
        }
        if (typeof raw.prediction === 'string' && raw.prediction) {
            next.prediction_a = raw.prediction;
            next.prediction_b = raw.prediction;
        }
    }
    // Older saves used CALL|euro_non_atm / PUT|euro_non_atm for Higher/Lower.
    const legacy_contract = (id: string): string =>
        /^CALL\|.*non_atm/i.test(id) ? 'HIGHER' : /^PUT\|.*non_atm/i.test(id) ? 'LOWER' : id;
    next.contract_a = legacy_contract(next.contract_a);
    next.contract_b = legacy_contract(next.contract_b);
    if (!raw.execution_mode) {
        // v1 settings always ran a fixed number of cycles.
        next.execution_mode = 'limited';
    }
    if (raw.reset_after_win === undefined) next.reset_after_win = true;
    if (raw.same_duration === undefined) next.same_duration = true;
    if (raw.max_consecutive_losses === undefined) next.max_consecutive_losses = DEFAULT_SETTINGS.max_consecutive_losses;
    return next;
};

/**
 * One-time upgrade for saves made before v2. The old default of 3 losing
 * cycles silently stopped Continuous mode after about three paired cycles.
 * Continuous now has no cycle cap until the user sets one.
 */
const LIMIT_MIGRATION_KEY = 'davies-auto-hedger-limit-migration-v2';

const migrateLimitDefault = (settings: TSettings): TSettings => {
    try {
        if (window.localStorage.getItem(LIMIT_MIGRATION_KEY)) return settings;
        window.localStorage.setItem(LIMIT_MIGRATION_KEY, '1');
        if (settings.max_consecutive_losses === '3') return { ...settings, max_consecutive_losses: '0' };
    } catch {
        // Migration is best effort only.
    }
    return settings;
};

export const loadSettings = (): TSettings => {
    try {
        const raw = window.localStorage.getItem(HEDGER_SETTINGS_KEY);
        if (!raw) return { ...DEFAULT_SETTINGS };
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SETTINGS };
        return migrateLimitDefault(migrateSettings(parsed));
    } catch {
        return { ...DEFAULT_SETTINGS };
    }
};

export const saveSettings = (settings: TSettings): void => {
    try {
        window.localStorage.setItem(HEDGER_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
        // Settings still last for this session.
    }
};
