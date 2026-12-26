/**
 * Pure settings, contract helpers, winner detection, recovery and validation
 * for Adaptive Hedge AI. No network calls and no Deriv writes live here.
 */
import {
    buildContractCatalog,
    computePairMath,
    defaultBarrierFor,
    durationBoundsFor,
    fitDuration,
    formatDecimal,
    formatDuration,
    formatMoney,
    getContractOption,
    getPair,
    parsePositive,
    parseWhole,
    resolveOptionId,
    round2,
    TContractOption,
    TContractSide,
    TDurationUnit,
    TOffer,
    TPairMath,
    TSettings as THedgerSettings,
} from '@/pages/auto-hedger/hedger-model';

export type TAdaptiveMode = 'discovery' | 'winner_follow' | 'rehedge' | 'switching' | 'autonomous';
export type TAmbiguityRule = 'repeat_discovery' | 'follow_a' | 'follow_b' | 'follow_previous' | 'stop';
export type TAdaptiveAccountMode = 'auto' | 'demo' | 'real';
export type TDirection = 'A' | 'B';

export type TAdaptiveSettings = {
    symbol: string;
    contract_a: string;
    contract_b: string;
    stake_a: string;
    stake_b: string;
    duration: string;
    duration_unit: TDurationUnit;
    barrier_a: string;
    barrier_b: string;
    prediction_a: string;
    prediction_b: string;
    mode: TAdaptiveMode;
    follow_trades: string;
    switch_after_losses: string;
    ambiguity_rule: TAmbiguityRule;
    win_filter: boolean;
    martingale_enabled: boolean;
    multiplier: string;
    max_steps: string;
    max_stake: string;
    reset_after_win: boolean;
    recovery_after_loss: boolean;
    reassess_after_consecutive_losses: boolean;
    take_profit: string;
    stop_loss: string;
    max_exposure: string;
    max_trades: string;
    account_mode: TAdaptiveAccountMode;
    sound: boolean;
    notifications: boolean;
};

export const ADAPTIVE_SETTINGS_KEY = 'davies-adaptive-hedge-settings-v2';
export const ADAPTIVE_HISTORY_KEY = 'davies-adaptive-hedge-history-v1';
const LEGACY_ADAPTIVE_SETTINGS_KEY = 'davies-adaptive-hedge-settings-v1';

export const ADAPTIVE_MODES: Array<{ value: TAdaptiveMode; label: string; short: string; description: string }> = [
    {
        value: 'discovery',
        label: 'Mode A - Probe only',
        short: 'Probe only',
        description: 'Buy Contract A and Contract B together once. Read both settled results and name the winning side. Stop after the probe.',
    },
    {
        value: 'winner_follow',
        label: 'Mode B - Win-only follow',
        short: 'Win-only',
        description: 'One dual probe first. Then leave the losing side alone and buy only the winning side. A buy is sent only when the win filter sees live ticks in favour of the winning side.',
    },
    {
        value: 'rehedge',
        label: 'Mode C - Win-only + periodic probe',
        short: 'Periodic probe',
        description: 'Win-only buying. After the set number of winning-side buys, run a new paired probe to confirm the winner. The new winner becomes the only active side, and the other side is left alone.',
    },
    {
        value: 'switching',
        label: 'Mode D - Win-only + rotate on losses',
        short: 'Rotate on loss',
        description: 'Win-only buying. After the set number of losses on the active side, pause that side and run a new paired probe. The new winner becomes the only active side.',
    },
    {
        value: 'autonomous',
        label: 'Mode E - Win-only autonomous',
        short: 'Autonomous',
        description: 'Win-only buying with the win filter, periodic confirmation probe, rotation after losses, recovery and all session stop limits in one loop.',
    },
];

export const AMBIGUITY_RULES: Array<{ value: TAmbiguityRule; label: string; description: string }> = [
    { value: 'repeat_discovery', label: 'Repeat discovery', description: 'Buy both contracts again. After three unclear results, stop safely.' },
    { value: 'follow_a', label: 'Follow Contract A', description: 'Use Contract A direction when the paired result is unclear.' },
    { value: 'follow_b', label: 'Follow Contract B', description: 'Use Contract B direction when the paired result is unclear.' },
    {
        value: 'follow_previous',
        label: 'Keep previous winner',
        description: 'Keep the current direction. On the first discovery, repeat discovery instead.',
    },
    { value: 'stop', label: 'Stop safely', description: 'Stop the bot and wait for a new manual start.' },
];

export const DEFAULT_ADAPTIVE_SETTINGS: TAdaptiveSettings = {
    symbol: '',
    contract_a: 'CALL',
    contract_b: 'PUT',
    stake_a: '1',
    stake_b: '1',
    duration: '5',
    duration_unit: 't',
    barrier_a: '',
    barrier_b: '',
    prediction_a: '5',
    prediction_b: '5',
    mode: 'winner_follow',
    follow_trades: '3',
    switch_after_losses: '2',
    ambiguity_rule: 'repeat_discovery',
    win_filter: true,
    martingale_enabled: true,
    multiplier: '2',
    max_steps: '3',
    max_stake: '10',
    reset_after_win: true,
    recovery_after_loss: true,
    reassess_after_consecutive_losses: true,
    take_profit: '10',
    stop_loss: '10',
    max_exposure: '20',
    max_trades: '50',
    account_mode: 'auto',
    sound: true,
    notifications: false,
};

export const loadAdaptiveSettings = (): TAdaptiveSettings => {
    try {
        let raw = window.localStorage.getItem(ADAPTIVE_SETTINGS_KEY);
        let legacy = false;
        if (!raw) {
            raw = window.localStorage.getItem(LEGACY_ADAPTIVE_SETTINGS_KEY);
            legacy = Boolean(raw);
        }
        if (!raw) return { ...DEFAULT_ADAPTIVE_SETTINGS };
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_ADAPTIVE_SETTINGS };
        const next: TAdaptiveSettings = { ...DEFAULT_ADAPTIVE_SETTINGS };
        const target = next as unknown as Record<string, unknown>;
        for (const key of Object.keys(DEFAULT_ADAPTIVE_SETTINGS)) {
            const value = parsed[key];
            if (value === undefined || value === null) continue;
            if (typeof DEFAULT_ADAPTIVE_SETTINGS[key as keyof TAdaptiveSettings] === 'boolean') {
                if (typeof value === 'boolean') target[key] = value;
            } else {
                target[key] = String(value);
            }
        }
        // Saved v1 settings used the old hedging-bot modes. Start them on the
        // new win-only default and turn the win filter on.
        if (legacy) {
            next.mode = DEFAULT_ADAPTIVE_SETTINGS.mode;
            next.win_filter = DEFAULT_ADAPTIVE_SETTINGS.win_filter;
        }
        return next;
    } catch {
        return { ...DEFAULT_ADAPTIVE_SETTINGS };
    }
};

export const saveAdaptiveSettings = (settings: TAdaptiveSettings): void => {
    try {
        window.localStorage.setItem(ADAPTIVE_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
        // Settings still last for this session.
    }
};

export const buildAdaptiveCatalog = (offers: TOffer[]): TContractOption[] => buildContractCatalog(offers);

/** Convert Adaptive settings into the shared hedger settings shape for shared helpers. */
export const toHedgerSettings = (settings: TAdaptiveSettings): THedgerSettings => ({
    symbol: settings.symbol,
    contract_a: settings.contract_a,
    contract_b: settings.contract_b,
    stake_a: settings.stake_a,
    stake_b: settings.stake_b,
    equal_stake: false,
    duration: settings.duration,
    duration_unit: settings.duration_unit,
    same_duration: true,
    duration_b: settings.duration,
    duration_unit_b: settings.duration_unit,
    barrier_a: settings.barrier_a,
    barrier_b: settings.barrier_b,
    prediction_a: settings.prediction_a,
    prediction_b: settings.prediction_b,
    execution_mode: 'once',
    cycles: '1',
    cycle_delay_ms: '0',
    take_profit: settings.take_profit,
    stop_loss: settings.stop_loss,
    max_exposure: settings.max_exposure,
    max_daily_loss: '0',
    max_consecutive_losses: '0',
    recovery_mode: 'fixed',
    martingale_multiplier: settings.multiplier,
    max_martingale_steps: '0',
    max_recovery_stake: settings.max_stake,
    martingale_multiplier_a: '1',
    martingale_multiplier_b: '1',
    max_steps_a: '0',
    max_steps_b: '0',
    reset_after_win: true,
    execution_timeout_ms: '15000',
    unmatched_policy: 'stop',
    trading_mode: 'auto',
    sound: settings.sound,
    notifications: settings.notifications,
});

/** Resolve Contract A or B against the live contract catalog. */
export const adaptiveSide = (
    settings: TAdaptiveSettings,
    side: TDirection,
    catalog: TContractOption[] = []
): TContractSide => {
    const hedger = toHedgerSettings(settings);
    const raw = side === 'A' ? settings.contract_a : settings.contract_b;
    const resolved = resolveOptionId(raw, catalog);
    const option = getContractOption(resolved, catalog);
    const pair = getPair(hedger, option ? catalog : []);
    return side === 'A' ? pair.a : pair.b;
};

export const adaptivePairMath = (
    stake_a: number,
    stake_b: number,
    payout_a: number,
    payout_b: number
): TPairMath => computePairMath(stake_a, stake_b, payout_a, payout_b);

export const fitAdaptiveDuration = (settings: TAdaptiveSettings, catalog: TContractOption[]): Partial<TAdaptiveSettings> => {
    if (!catalog.length) return {};
    const duration = parsePositive(settings.duration);
    for (const side of ['A', 'B'] as TDirection[]) {
        const option_id = resolveOptionId(side === 'A' ? settings.contract_a : settings.contract_b, catalog);
        const option = catalog.find(item => item.id === option_id);
        if (!option) continue;
        const fit = fitDuration(option, Number.isFinite(duration) ? duration : 0, settings.duration_unit);
        if (fit !== null) return { duration: String(fit) };
    }
    return {};
};

export const adaptiveDefaultsForOption = (option: TContractOption): { barrier: string; prediction: string } => {
    if (option.param_kind === 'barrier') return { barrier: defaultBarrierFor(option), prediction: '5' };
    return { barrier: '', prediction: '5' };
};

/* ------------------------------------------------------------------ */
/* Winner detection                                                    */
/* ------------------------------------------------------------------ */

export type TWinnerOutcome = {
    /** A, B, or none when the result is unclear. */
    winner: TDirection | 'none';
    /** What the engine must do next. */
    action: 'follow' | 'repeat' | 'stop';
    ambiguous: boolean;
    reason: string;
};

export const MAX_DISCOVERY_ATTEMPTS = 3;

/**
 * Decide the winning side from real settled results only.
 * - A won and B lost: A wins.
 * - B won and A lost: B wins.
 * - Both won, both lost, or one side was not filled without a clear win: unclear.
 *   The configured ambiguity rule is used instead of picking a winner by guess.
 */
export const identifyWinner = (
    result: {
        a_bought: boolean;
        b_bought: boolean;
        a_won: boolean;
        b_won: boolean;
        attempts: number;
    },
    rule: TAmbiguityRule,
    previous: TDirection | null
): TWinnerOutcome => {
    const a_clear = result.a_bought && result.a_won && !(result.b_bought && result.b_won);
    const b_clear = result.b_bought && result.b_won && !(result.a_bought && result.a_won);
    if (a_clear && !(result.b_bought && result.b_won)) {
        return {
            winner: 'A',
            action: 'follow',
            ambiguous: false,
            reason: 'Contract A produced the clear paired win.',
        };
    }
    if (b_clear && !(result.a_bought && result.a_won)) {
        return { winner: 'B', action: 'follow', ambiguous: false, reason: 'Contract B produced the clear paired win.' };
    }

    const why = result.a_won && result.b_won
        ? 'Both discovery contracts won. The result shows no single winning side.'
        : !result.a_won && !result.b_won
          ? 'Both discovery contracts lost. The result shows no winning side.'
          : 'The discovery result is not clear.';

    if (rule === 'follow_a') {
        return { winner: 'A', action: 'follow', ambiguous: true, reason: `${why} Rule: follow Contract A.` };
    }
    if (rule === 'follow_b') {
        return { winner: 'B', action: 'follow', ambiguous: true, reason: `${why} Rule: follow Contract B.` };
    }
    if (rule === 'follow_previous' && previous) {
        return {
            winner: previous,
            action: 'follow',
            ambiguous: true,
            reason: `${why} Rule: keep the previous winner (${previous === 'A' ? 'Contract A' : 'Contract B'}).`,
        };
    }
    if (rule === 'stop') {
        return { winner: 'none', action: 'stop', ambiguous: true, reason: `${why} Rule: stop safely.` };
    }
    // repeat_discovery, and follow_previous on the first discovery.
    if (result.attempts < MAX_DISCOVERY_ATTEMPTS) {
        return {
            winner: 'none',
            action: 'repeat',
            ambiguous: true,
            reason: `${why} Next step: run discovery again (attempt ${result.attempts + 1} of ${MAX_DISCOVERY_ATTEMPTS}).`,
        };
    }
    if (previous) {
        return {
            winner: previous,
            action: 'follow',
            ambiguous: true,
            reason: `${why} After ${MAX_DISCOVERY_ATTEMPTS} unclear attempts, keep the previous winner.`,
        };
    }
    return {
        winner: 'none',
        action: 'stop',
        ambiguous: true,
        reason: `${why} No winning side was found after ${MAX_DISCOVERY_ATTEMPTS} attempts. The bot stops safely.`,
    };
};

/* ------------------------------------------------------------------ */
/* Win filter: buy the winning side only when live ticks support it     */
/* ------------------------------------------------------------------ */

export type TPriceBias = 'up' | 'down' | 'neutral';

/** Price direction that helps a contract type win. Digits and other non-directional types are neutral. */
export const contractPriceBias = (contract_type: string): TPriceBias => {
    const type = String(contract_type || '').toUpperCase();
    if (['CALL', 'HIGHER', 'RISE', 'ABOVE', 'RUNHIGH', 'TICKHIGH'].includes(type)) return 'up';
    if (['PUT', 'LOWER', 'FALL', 'BELOW', 'RUNLOW', 'TICKLOW'].includes(type)) return 'down';
    return 'neutral';
};

export type TWinSetup = {
    pass: boolean;
    bias: TPriceBias;
    reason: string;
};

/**
 * Check the live win filter for the active contract type from real tick prices.
 * - CALL / HIGHER types pass only when the last three ticks are strictly rising.
 * - PUT / LOWER types pass only when the last three ticks are strictly falling.
 * - Non-directional types (digits, even/odd, over/under) have no price bias, so they pass.
 */
export const evaluateWinSetup = (contract_type: string, prices: number[]): TWinSetup => {
    const bias = contractPriceBias(contract_type);
    if (bias === 'neutral') {
        return {
            pass: true,
            bias,
            reason: 'Win filter: this contract type has no price direction, so no direction gate applies.',
        };
    }
    const recent = prices.slice(-3).filter(value => Number.isFinite(value));
    if (recent.length < 3) {
        return {
            pass: false,
            bias,
            reason: `Win filter: collecting ticks (${recent.length} of 3). No purchase is sent yet.`,
        };
    }
    const [older, middle, latest] = recent;
    const rising = latest > middle && middle > older;
    const falling = latest < middle && middle < older;
    if (bias === 'up' && rising) {
        return { pass: true, bias, reason: 'Win filter passed: the last two tick moves point up for the winning side.' };
    }
    if (bias === 'down' && falling) {
        return { pass: true, bias, reason: 'Win filter passed: the last two tick moves point down for the winning side.' };
    }
    return {
        pass: false,
        bias,
        reason:
            bias === 'up'
                ? 'Win filter waiting: price is not moving up for the winning side. No purchase is sent.'
                : 'Win filter waiting: price is not moving down for the winning side. No purchase is sent.',
    };
};

/** A follow loss needs this many passing win-filter ticks before the next real purchase. */
export const WIN_RECONFIRM_TICKS = 2;

/* ------------------------------------------------------------------ */
/* Martingale for winner-following trades                              */
/* ------------------------------------------------------------------ */

export const adaptiveBaseStake = (settings: TAdaptiveSettings, side: TDirection): number => {
    const value = parsePositive(side === 'A' ? settings.stake_a : settings.stake_b);
    return Number.isFinite(value) ? round2(value) : 0;
};

/** Stake for a winner-following trade at a recovery step. Discovery always uses base stakes. */
export const stakeForSide = (settings: TAdaptiveSettings, side: TDirection, step: number): number => {
    const base = adaptiveBaseStake(settings, side);
    const safe_step = Math.max(0, Math.trunc(step));
    if (!settings.martingale_enabled || safe_step <= 0) return base;
    const multiplier = Math.max(1, parsePositive(settings.multiplier) || 1);
    const raw = round2(base * multiplier ** safe_step);
    const cap = parsePositive(settings.max_stake);
    return Number.isFinite(cap) && cap > 0 ? Math.min(raw, round2(cap)) : raw;
};

export type TRecoveryResult = {
    step: number;
    stop_reason: string | null;
    note: string;
};

/** Update the winner-following recovery step from the real settled result. */
export const recoveryAfterFollow = (
    settings: TAdaptiveSettings,
    previous_step: number,
    pnl: number
): TRecoveryResult => {
    if (!settings.martingale_enabled) {
        return { step: 0, stop_reason: null, note: 'Martingale is off. Fixed stake on the winning side.' };
    }
    if (pnl >= 0) {
        if (settings.reset_after_win) {
            return { step: 0, stop_reason: null, note: 'Winner-following trade won. Recovery reset to the base stake.' };
        }
        return {
            step: previous_step,
            stop_reason: null,
            note: previous_step > 0 ? `Recovery step ${previous_step} kept after a win.` : 'Base stake kept after a win.',
        };
    }
    if (!settings.recovery_after_loss) {
        return { step: previous_step, stop_reason: null, note: 'Loss recorded. Recovery after a loss is off.' };
    }
    const max_steps_raw = parseWhole(settings.max_steps);
    const max_steps = Number.isFinite(max_steps_raw) ? Math.trunc(max_steps_raw) : 0;
    const wanted = previous_step + 1;
    if (wanted > max_steps) {
        return {
            step: max_steps,
            stop_reason: `Maximum recovery steps reached (${max_steps}).`,
            note: 'Recovery limit reached. The bot stops opening trades.',
        };
    }
    return {
        step: wanted,
        stop_reason: null,
        note: `Winner-following trade lost. Recovery step ${wanted} of ${max_steps} is active.`,
    };
};

/** True when the current mode should run a new paired discovery for reassessment. */
export const shouldReassess = (
    settings: TAdaptiveSettings,
    context: { follow_since_discovery: number; consecutive_follow_losses: number; pending_reassess: boolean }
): string | null => {
    if (settings.mode === 'rehedge' || settings.mode === 'autonomous') {
        const every_raw = parseWhole(settings.follow_trades);
        const every = Number.isFinite(every_raw) ? Math.trunc(every_raw) : 0;
        if (context.pending_reassess || (every > 0 && context.follow_since_discovery >= every)) {
            return `Reassessment due after ${context.follow_since_discovery} winner-following trade(s).`;
        }
    }
    if (settings.mode === 'switching' || settings.mode === 'autonomous') {
        const limit_raw = parseWhole(settings.switch_after_losses);
        const limit = Number.isFinite(limit_raw) ? Math.trunc(limit_raw) : 0;
        if (limit > 0 && context.consecutive_follow_losses >= limit) {
            return `Winner switching triggered after ${limit} consecutive winner-following loss(es).`;
        }
    }
    return null;
};

export const progressiveRecoveryRows = (
    settings: TAdaptiveSettings,
    side: TDirection
): Array<{ step: number; label: string; stake: number }> => {
    const max_raw = parseWhole(settings.max_steps);
    const max_steps = Number.isFinite(max_raw) ? Math.min(20, Math.max(0, max_raw)) : 3;
    const rows: Array<{ step: number; label: string; stake: number }> = [];
    for (let step = 0; step <= max_steps; step += 1) {
        rows.push({ step, label: step === 0 ? 'Base' : `Step ${step}`, stake: stakeForSide(settings, side, step) });
    }
    return rows;
};

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export type TAdaptiveValidationContext = {
    is_connected: boolean;
    is_logged_in: boolean;
    balance: number;
    is_virtual: boolean;
    catalog: TContractOption[];
};

const checkSideParams = (side: TContractSide, key: 'A' | 'B', errors: string[]) => {
    if (side.param_kind === 'barrier') {
        if (!side.barrier) errors.push(`Enter a barrier for Contract ${key}.`);
        else if (!side.second_barrier && side.barrier.includes(',')) {
            errors.push(`Contract ${key} needs one barrier only (for example +0.10).`);
        } else if (side.second_barrier) {
            const parts = side.barrier.split(',').map(part => part.trim());
            if (parts.length !== 2 || !parts[0] || !parts[1]) errors.push(`Contract ${key} needs two barriers as "low, high".`);
        }
    }
    if (side.param_kind === 'digit') {
        const digit = Number(side.prediction);
        if (!Number.isInteger(digit) || digit < 0 || digit > 9) errors.push(`Contract ${key} prediction digit must be from 0 to 9.`);
    }
    if (side.param_kind === 'tick') {
        const tick = Number(side.prediction);
        if (!Number.isInteger(tick) || tick < 1 || tick > 10) errors.push(`Contract ${key} selected tick must be from 1 to 10.`);
    }
};

const checkSideDuration = (side: TContractSide, key: 'A' | 'B', errors: string[]) => {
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

export const validateAdaptiveSettings = (
    settings: TAdaptiveSettings,
    ctx: TAdaptiveValidationContext
): string[] => {
    const errors: string[] = [];
    if (!ctx.is_logged_in) errors.push('Log in to a Deriv account to trade.');
    if (!ctx.is_connected) errors.push('Deriv is not connected. No trade can be sent.');
    if (settings.account_mode === 'demo' && ctx.is_logged_in && !ctx.is_virtual) {
        errors.push('Demo mode is selected, but the active account is a real account. Switch to a demo account.');
    }
    if (settings.account_mode === 'real' && ctx.is_logged_in && ctx.is_virtual) {
        errors.push('Real mode is selected, but the active account is a demo account. Switch to a real account.');
    }
    if (!settings.symbol) errors.push('Select a market.');

    const side_a = adaptiveSide(settings, 'A', ctx.catalog);
    const side_b = adaptiveSide(settings, 'B', ctx.catalog);
    if (ctx.catalog.length) {
        const ids = new Set(ctx.catalog.map(option => option.id));
        if (!ids.has(resolveOptionId(settings.contract_a, ctx.catalog))) {
            errors.push(`Contract A (${side_a.label}) is not offered for this market. Choose another contract or market.`);
        }
        if (!ids.has(resolveOptionId(settings.contract_b, ctx.catalog))) {
            errors.push(`Contract B (${side_b.label}) is not offered for this market. Choose another contract or market.`);
        }
    }
    checkSideParams(side_a, 'A', errors);
    checkSideParams(side_b, 'B', errors);
    checkSideDuration(side_a, 'A', errors);
    checkSideDuration(side_b, 'B', errors);

    const stake_a = parsePositive(settings.stake_a);
    const stake_b = parsePositive(settings.stake_b);
    if (!Number.isFinite(stake_a)) errors.push('Contract A stake must be greater than 0.');
    if (!Number.isFinite(stake_b)) errors.push('Contract B stake must be greater than 0.');

    const duration = parsePositive(settings.duration);
    if (!Number.isFinite(duration) || !Number.isInteger(duration)) {
        errors.push('Duration must be a whole number greater than 0.');
    } else if (settings.duration_unit === 't' && duration > 10) {
        errors.push('Tick duration must be from 1 to 10 ticks.');
    }

    const total = (Number.isFinite(stake_a) ? stake_a : 0) + (Number.isFinite(stake_b) ? stake_b : 0);
    const max_exposure = parsePositive(settings.max_exposure);
    if (!Number.isFinite(max_exposure)) errors.push('Maximum total exposure must be greater than 0.');
    else if (total > max_exposure) errors.push('The pair stake is more than the maximum total exposure.');
    if (ctx.balance > 0 && total > ctx.balance) errors.push('The pair stake is more than the account balance.');

    const follow_raw = parseWhole(settings.follow_trades);
    if (!Number.isFinite(follow_raw) || follow_raw < 1) errors.push('Winner-following trades before reassessment must be a whole number from 1.');
    const switch_raw = parseWhole(settings.switch_after_losses);
    if (!Number.isFinite(switch_raw) || switch_raw < 1) {
        errors.push('Consecutive losses before winner switching must be a whole number from 1.');
    }

    if (settings.martingale_enabled) {
        const multiplier = parsePositive(settings.multiplier);
        if (!Number.isFinite(multiplier) || multiplier < 1) errors.push('Martingale multiplier must be 1 or more.');
        if (Number.isFinite(multiplier) && multiplier > 20) errors.push('Martingale multiplier must be 20 or less.');
        if (!Number.isFinite(parseWhole(settings.max_steps))) errors.push('Maximum recovery steps must be a whole number from 0.');
        const max_stake = parsePositive(settings.max_stake);
        if (!Number.isFinite(max_stake)) errors.push('Maximum stake must be greater than 0.');
    }

    const tp = Number(settings.take_profit);
    if (!Number.isFinite(tp) || tp < 0) errors.push('Take profit must be 0 or more.');
    const sl = Number(settings.stop_loss);
    if (!Number.isFinite(sl) || sl < 0) errors.push('Stop loss must be 0 or more.');
    if (!Number.isFinite(parseWhole(settings.max_trades)) || Number(settings.max_trades) < 1) {
        errors.push('Maximum trades must be a whole number from 1.');
    }

    return Array.from(new Set(errors));
};

export { formatDecimal, formatDuration, formatMoney, round2 };
