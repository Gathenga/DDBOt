/**
 * Pure settings, validation and math for the Auto Hedger.
 * No network calls and no storage writes to the Deriv API live here.
 */

export type TPairId = 'rise_fall' | 'higher_lower' | 'even_odd' | 'match_differ' | 'touch_notouch';
export type TRecoveryMode = 'fixed' | 'martingale' | 'combined' | 'independent';
export type TUnmatchedPolicy = 'stop' | 'retry';
export type THedgerMode = 'auto' | 'demo' | 'real';
export type TDurationUnit = 't' | 's' | 'm' | 'h' | 'd';

export type TSettings = {
    symbol: string;
    pair_id: TPairId;
    stake_a: string;
    stake_b: string;
    equal_stake: boolean;
    duration: string;
    duration_unit: TDurationUnit;
    barrier_a: string;
    barrier_b: string;
    prediction: string;
    cycles: string;
    take_profit: string;
    stop_loss: string;
    recovery_mode: TRecoveryMode;
    martingale_multiplier: string;
    max_martingale_steps: string;
    martingale_multiplier_a: string;
    martingale_multiplier_b: string;
    max_steps_a: string;
    max_steps_b: string;
    max_exposure: string;
    max_daily_loss: string;
    execution_timeout_ms: string;
    unmatched_policy: TUnmatchedPolicy;
    trading_mode: THedgerMode;
    sound: boolean;
    notifications: boolean;
};

export type TPairSide = {
    label: string;
    contract_type: string;
    needs_barrier?: boolean;
    needs_prediction?: boolean;
};

export type TPairDefinition = {
    id: TPairId;
    label: string;
    category: string;
    a: TPairSide;
    b: TPairSide;
    note: string;
};

export const HEDGER_SETTINGS_KEY = 'davies-auto-hedger-settings-v1';
export const HEDGER_DAILY_KEY = 'davies-auto-hedger-daily-v1';

export const PAIRS: TPairDefinition[] = [
    {
        id: 'rise_fall',
        label: 'Rise + Fall',
        category: 'Up/Down',
        a: { label: 'Rise', contract_type: 'CALL' },
        b: { label: 'Fall', contract_type: 'PUT' },
        note: 'The market moves up or down. One side wins unless the close price equals the entry price.',
    },
    {
        id: 'higher_lower',
        label: 'Higher + Lower',
        category: 'Up/Down with barrier',
        a: { label: 'Higher', contract_type: 'CALL', needs_barrier: true },
        b: { label: 'Lower', contract_type: 'PUT', needs_barrier: true },
        note: 'Needs a barrier for each side. Deriv checks both barriers with a live quote.',
    },
    {
        id: 'even_odd',
        label: 'Even + Odd',
        category: 'Digits',
        a: { label: 'Even', contract_type: 'DIGITEVEN' },
        b: { label: 'Odd', contract_type: 'DIGITODD' },
        note: 'The last digit is even or odd. Exactly one side wins.',
    },
    {
        id: 'match_differ',
        label: 'Matches + Differs',
        category: 'Digits',
        a: { label: 'Matches', contract_type: 'DIGITMATCH', needs_prediction: true },
        b: { label: 'Differs', contract_type: 'DIGITDIFF', needs_prediction: true },
        note: 'The last digit matches or differs from the selected digit. Exactly one side wins.',
    },
    {
        id: 'touch_notouch',
        label: 'Touch + No Touch',
        category: 'Touch/No Touch',
        a: { label: 'Touch', contract_type: 'ONETOUCH', needs_barrier: true },
        b: { label: 'No Touch', contract_type: 'NOTOUCH', needs_barrier: true },
        note: 'Needs the same barrier for both sides. One side wins when the barrier is touched or not touched.',
    },
];

export const DURATION_UNITS: Array<{ value: TDurationUnit; label: string }> = [
    { value: 't', label: 'Ticks' },
    { value: 's', label: 'Seconds' },
    { value: 'm', label: 'Minutes' },
    { value: 'h', label: 'Hours' },
    { value: 'd', label: 'Days' },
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

export const DEFAULT_SETTINGS: TSettings = {
    symbol: '',
    pair_id: 'rise_fall',
    stake_a: '1',
    stake_b: '1',
    equal_stake: true,
    duration: '5',
    duration_unit: 't',
    barrier_a: '',
    barrier_b: '',
    prediction: '5',
    cycles: '10',
    take_profit: '5',
    stop_loss: '5',
    recovery_mode: 'fixed',
    martingale_multiplier: '2',
    max_martingale_steps: '3',
    martingale_multiplier_a: '2',
    martingale_multiplier_b: '2',
    max_steps_a: '3',
    max_steps_b: '3',
    max_exposure: '20',
    max_daily_loss: '20',
    execution_timeout_ms: '15000',
    unmatched_policy: 'stop',
    trading_mode: 'auto',
    sound: true,
    notifications: false,
};

export type TOffer = {
    contract_type: string;
    contract_category?: string;
    contract_display?: string;
    barrier_category?: string;
};

export const getPair = (pair_id: TPairId): TPairDefinition => PAIRS.find(pair => pair.id === pair_id) ?? PAIRS[0];

export const currentPair = (settings: TSettings): TPairDefinition => getPair(settings.pair_id);

export const isPairAvailable = (pair: TPairDefinition, offers: TOffer[]): boolean => {
    if (!offers.length) return false;
    const types = new Set(offers.map(offer => offer.contract_type.toUpperCase()));
    if (!types.has(pair.a.contract_type) || !types.has(pair.b.contract_type)) return false;
    // Higher/Lower needs non-atm CALL/PUT quotes. Deriv marks those as
    // barrier_category euro_non_atm when the category data is present.
    if (pair.id === 'higher_lower') {
        const has_non_atm = offers.some(
            offer =>
                (offer.contract_type.toUpperCase() === 'CALL' || offer.contract_type.toUpperCase() === 'PUT') &&
                (!offer.barrier_category || offer.barrier_category === 'euro_non_atm')
        );
        return has_non_atm;
    }
    return true;
};

export const availablePairs = (offers: TOffer[]): TPairDefinition[] => PAIRS.filter(pair => isPairAvailable(pair, offers));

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

export type TValidationContext = {
    is_connected: boolean;
    is_logged_in: boolean;
    balance: number;
    is_virtual: boolean;
    offers: TOffer[];
};

export const effectiveStakes = (settings: TSettings): { stake_a: number; stake_b: number } => {
    const stake_a = parsePositive(settings.stake_a);
    const stake_b = settings.equal_stake ? stake_a : parsePositive(settings.stake_b);
    return { stake_a, stake_b };
};

export const validateSettings = (settings: TSettings, ctx: TValidationContext): string[] => {
    const errors: string[] = [];
    const pair = currentPair(settings);

    if (!ctx.is_logged_in) errors.push('Log in to a Deriv account to trade.');
    if (!ctx.is_connected) errors.push('Deriv is not connected. No trade can be sent.');
    if (settings.trading_mode === 'demo' && ctx.is_logged_in && !ctx.is_virtual) {
        errors.push('Demo mode is selected, but the active account is a real account. Switch to a demo account.');
    }
    if (settings.trading_mode === 'real' && ctx.is_logged_in && ctx.is_virtual) {
        errors.push('Real mode is selected, but the active account is a demo account. Switch to a real account.');
    }
    if (!settings.symbol) errors.push('Select a market.');
    if (ctx.offers.length && !isPairAvailable(pair, ctx.offers)) {
        errors.push(`${pair.label} is not offered for this market. Choose another pair or market.`);
    }

    const stake_a = parsePositive(settings.stake_a);
    const stake_b = settings.equal_stake ? stake_a : parsePositive(settings.stake_b);
    if (!Number.isFinite(stake_a) || stake_a <= 0) errors.push('Contract A stake must be greater than 0.');
    if (!Number.isFinite(stake_b) || stake_b <= 0) errors.push('Contract B stake must be greater than 0.');

    const duration = parsePositive(settings.duration);
    if (!Number.isFinite(duration) || !Number.isInteger(duration)) {
        errors.push('Duration must be a whole number greater than 0.');
    } else if (settings.duration_unit === 't' && duration > 10) {
        errors.push('A tick duration must be from 1 to 10 ticks.');
    }

    if (pair.a.needs_barrier || pair.b.needs_barrier) {
        if (!settings.barrier_a.trim()) errors.push('Enter a barrier for Contract A.');
        if (!settings.barrier_b.trim()) errors.push('Enter a barrier for Contract B.');
    }
    if (pair.a.needs_prediction || pair.b.needs_prediction) {
        const digit = Number(settings.prediction);
        if (!Number.isInteger(digit) || digit < 0 || digit > 9) errors.push('Prediction digit must be from 0 to 9.');
    }

    const total = (Number.isFinite(stake_a) ? stake_a : 0) + (Number.isFinite(stake_b) ? stake_b : 0);
    const max_exposure = parsePositive(settings.max_exposure);
    if (!Number.isFinite(max_exposure)) errors.push('Maximum total exposure must be greater than 0.');
    else if (total > max_exposure) errors.push('The pair stake is more than the maximum total exposure.');

    if (ctx.balance > 0 && total > ctx.balance) errors.push('The pair stake is more than the account balance.');

    const cycles = parseWhole(settings.cycles);
    if (!Number.isFinite(cycles) || cycles < 1) errors.push('Number of cycles must be a whole number from 1.');

    const tp = Number(settings.take_profit);
    if (!Number.isFinite(tp) || tp < 0) errors.push('Take profit must be 0 or more.');
    const sl = parsePositive(settings.stop_loss);
    if (!Number.isFinite(sl)) errors.push('Stop loss must be greater than 0.');
    if (!Number.isFinite(parsePositive(settings.max_daily_loss))) errors.push('Maximum daily loss must be greater than 0.');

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

    const timeout = parsePositive(settings.execution_timeout_ms);
    if (!Number.isFinite(timeout) || timeout < 2000 || timeout > 60000) {
        errors.push('Execution timeout must be from 2000 to 60000 milliseconds.');
    }

    return errors;
};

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

    if (settings.recovery_mode === 'fixed') {
        return { stake_a: safe_a, stake_b: safe_b, steps: 0, streak_a: 0, streak_b: 0, note: 'Fixed stake' };
    }

    if (settings.recovery_mode === 'martingale') {
        const steps = lost ? Math.min(max_steps, previous.steps + 1) : 0;
        return {
            stake_a: capStake(safe_a, multiplier, steps),
            stake_b: capStake(safe_b, multiplier, steps),
            steps,
            streak_a: 0,
            streak_b: 0,
            note: lost ? `Martingale step ${steps} of ${max_steps}` : 'Reset after a non-losing pair',
        };
    }

    if (settings.recovery_mode === 'combined') {
        const base_cost = safe_a + safe_b;
        const in_loss = lost || result.session_pnl < 0;
        if (!in_loss || base_cost <= 0) {
            return { stake_a: safe_a, stake_b: safe_b, steps: 0, streak_a: 0, streak_b: 0, note: 'Recovered to base stake' };
        }
        const steps = Math.min(max_steps, previous.steps + 1);
        const loss_to_cover = Math.max(Math.abs(result.session_pnl), Math.abs(result.pnl));
        const factor = Math.min(100, 1 + loss_to_cover / base_cost);
        return {
            stake_a: round2(safe_a * factor),
            stake_b: round2(safe_b * factor),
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
    const streak_a = result.a_won ? 0 : Math.min(max_a, previous.streak_a + 1);
    const streak_b = result.b_won ? 0 : Math.min(max_b, previous.streak_b + 1);
    return {
        stake_a: capStake(safe_a, mult_a, streak_a),
        stake_b: capStake(safe_b, mult_b, streak_b),
        steps: Math.max(streak_a, streak_b),
        streak_a,
        streak_b,
        note: `A step ${streak_a}/${max_a}, B step ${streak_b}/${max_b}`,
    };
};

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

export const loadSettings = (): TSettings => {
    try {
        const raw = window.localStorage.getItem(HEDGER_SETTINGS_KEY);
        if (!raw) return { ...DEFAULT_SETTINGS };
        const parsed = JSON.parse(raw) as Partial<TSettings>;
        return { ...DEFAULT_SETTINGS, ...parsed };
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
