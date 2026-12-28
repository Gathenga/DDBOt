/**
 * Pure settings, contract selection, recovery math, limits and validation for
 * Speed Bot. No network calls and no Deriv writes live here.
 */
import {
    buildContractCatalog,
    defaultBarrierFor,
    durationBoundsFor,
    fitDuration,
    formatDecimal,
    formatDuration,
    formatMoney,
    getContractOption,
    parsePositive,
    parseWhole,
    REFERENCE_CONTRACTS,
    resolveOptionId,
    round2,
    TContractOption,
    TContractParamKind,
    TDurationBound,
    TDurationUnit,
    TOffer,
} from '@/pages/auto-hedger/hedger-model';

export type TSpeedStrategy = 'independent' | 'recovery' | 'both';
export type TSpeedExecutionMode = '1' | '2' | '3';
export type TBothRelation = 'together' | 'recovery';
export type TSpeedAccountMode = 'auto' | 'demo' | 'real';
export type TSpeedLegKey = 'initial' | 'recovery' | 'b';

export type TSpeedSettings = {
    symbol: string;
    strategy: TSpeedStrategy;
    contract_a: string;
    prediction_a: string;
    barrier_a: string;
    contract_b: string;
    prediction_b: string;
    barrier_b: string;
    both_relation: TBothRelation;
    initial_stake: string;
    recovery_stake: string;
    speed_mode: TSpeedExecutionMode;
    max_concurrent: string;
    duration: string;
    duration_unit: TDurationUnit;
    take_profit: string;
    stop_loss: string;
    daily_take_profit: string;
    daily_stop_loss: string;
    max_consecutive_losses: string;
    max_trades: string;
    max_total_exposure: string;
    martingale_enabled: boolean;
    recovery_multiplier: string;
    max_recovery_steps: string;
    max_recovery_stake: string;
    reset_after_win: boolean;
    fixed_recovery: boolean;
    continue_after_consecutive_losses: boolean;
    stop_after_max_steps: boolean;
    account_mode: TSpeedAccountMode;
    sound_enabled: boolean;
    win_sound: boolean;
    take_profit_sound: boolean;
    loss_sound: boolean;
    animations_enabled: boolean;
    volume: string;
    notification_duration: string;
    desktop_notifications: boolean;
};

export type TSpeedLeg = {
    key: TSpeedLegKey;
    option_id: string;
    contract_type: string;
    label: string;
    category: string;
    param_kind: TContractParamKind;
    second_barrier: boolean;
    barrier: string;
    prediction: string;
    duration: number;
    duration_unit: TDurationUnit;
    duration_bounds: TDurationBound[];
};

export type TSpeedOrderLeg = TSpeedLeg & { stake: number };

export type TRecoveryState = { step: number };

export type TRecoveryResult = {
    state: TRecoveryState;
    stop_reason: string | null;
    note: string;
};

export type TRecoveryRow = {
    step: number;
    label: string;
    contract_a: string;
    contract_b: string | null;
    stake_a: number;
    stake_b: number;
    total_stake: number;
    cumulative_exposure: number;
};

export const SPEED_BOT_SETTINGS_KEY = 'davies-speed-bot-settings-v1';
export const SPEED_BOT_DAILY_KEY = 'davies-speed-bot-daily-v1';
export const SPEED_BOT_RECENT_KEY = 'davies-speed-bot-recent-v1';

export type TSpeedStoredTrade = {
    id: string;
    contract_id: number;
    leg: TSpeedLegKey;
    label: string;
    contract_type: string;
    symbol: string;
    stake: number;
    payout: number;
    profit: number | null;
    status: 'won' | 'lost' | 'sold' | 'error';
    executed_at: number | null;
    settled_at: number | null;
};

/** Locally stored recent transaction records for one account. Display only. */
export const loadRecentTransactions = (loginid: string): TSpeedStoredTrade[] => {
    try {
        const raw = window.localStorage.getItem(SPEED_BOT_RECENT_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw) as { loginid?: string; trades?: unknown };
        if (!parsed || parsed.loginid !== loginid || !Array.isArray(parsed.trades)) return [];
        return (parsed.trades as TSpeedStoredTrade[]).filter(item => item && typeof item.contract_id === 'number').slice(0, 60);
    } catch {
        return [];
    }
};

export const saveRecentTransactions = (loginid: string, trades: TSpeedStoredTrade[]): void => {
    try {
        window.localStorage.setItem(SPEED_BOT_RECENT_KEY, JSON.stringify({ loginid, trades: trades.slice(0, 60) }));
    } catch {
        // The records still show for this session.
    }
};

export const clearRecentTransactionsStore = (): void => {
    try {
        window.localStorage.removeItem(SPEED_BOT_RECENT_KEY);
    } catch {
        // Local storage can be blocked. The in-memory reset still applies.
    }
};

export const SPEED_STRATEGIES: Array<{ value: TSpeedStrategy; label: string; short: string; description: string }> = [
    {
        value: 'independent',
        label: 'Mode A - Independent trading',
        short: 'Independent',
        description: 'Trade one contract type only. The same contract and stake are used on every eligible tick.',
    },
    {
        value: 'recovery',
        label: 'Mode B - Over / Under recovery',
        short: 'Recovery',
        description:
            'Start with the initial contract. After a loss, switch to the recovery contract. After a recovery win, return to the initial contract and stake.',
    },
    {
        value: 'both',
        label: 'Mode C - Both-direction strategy',
        short: 'Both directions',
        description:
            'Configure two directions. You choose if both are bought together on the same tick, or if the second direction is the recovery contract after a loss.',
    },
];

export const SPEED_MODES: Array<{ value: TSpeedExecutionMode; label: string; short: string; description: string }> = [
    {
        value: '1',
        label: '1 Tick',
        short: 'Skip 1 tick',
        description:
            'Fastest mode. Skip one incoming tick, then evaluate the next tick at once. If the conditions and limits allow, the purchase starts on that tick with no timer.',
    },
    {
        value: '2',
        label: '2 Ticks',
        short: 'Skip 2 ticks',
        description: 'Skip two incoming ticks, then evaluate the next tick at once. This is slower than 1 Tick.',
    },
    {
        value: '3',
        label: '3 Ticks',
        short: 'Skip 3 ticks',
        description: 'Skip three incoming ticks, then evaluate the next tick at once. This is the slowest mode.',
    },
];

/** Number of ticks the engine skips before it evaluates the next tick. */
export const executionSkipTicks = (mode: TSpeedExecutionMode): number => {
    const skip = Number(mode);
    return skip === 2 || skip === 3 ? skip : 1;
};

export const MULTIPLIER_PRESETS = ['1.5', '2', '2.5', '3'];

export const SPEED_DURATION_UNITS: Array<{ value: TDurationUnit; label: string }> = [
    { value: 't', label: 'Ticks' },
    { value: 's', label: 'Seconds' },
    { value: 'm', label: 'Minutes' },
    { value: 'h', label: 'Hours' },
    { value: 'd', label: 'Days' },
];

export const DEFAULT_SPEED_SETTINGS: TSpeedSettings = {
    symbol: '',
    strategy: 'recovery',
    contract_a: 'DIGITOVER',
    prediction_a: '2',
    barrier_a: '',
    contract_b: 'DIGITUNDER',
    prediction_b: '8',
    barrier_b: '',
    both_relation: 'together',
    initial_stake: '1',
    recovery_stake: '1',
    speed_mode: '1',
    max_concurrent: '3',
    duration: '5',
    duration_unit: 't',
    take_profit: '10',
    stop_loss: '10',
    daily_take_profit: '50',
    daily_stop_loss: '50',
    max_consecutive_losses: '5',
    max_trades: '100',
    max_total_exposure: '20',
    martingale_enabled: true,
    recovery_multiplier: '2',
    max_recovery_steps: '3',
    // Empty or 0 means no application cap. Only broker balance, Deriv limits
    // and the configured maximum total exposure apply.
    max_recovery_stake: '0',
    reset_after_win: true,
    fixed_recovery: false,
    continue_after_consecutive_losses: true,
    stop_after_max_steps: true,
    account_mode: 'auto',
    sound_enabled: true,
    win_sound: true,
    take_profit_sound: true,
    loss_sound: true,
    animations_enabled: true,
    volume: '0.5',
    notification_duration: '5',
    desktop_notifications: false,
};

export type TDailySpeedRecord = {
    date: string;
    account: string;
    realized_pnl: number;
    trades: number;
};

const todayKey = (now = new Date()): string => {
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

export const loadDailySpeedRecord = (account: string): TDailySpeedRecord => {
    const empty: TDailySpeedRecord = { date: todayKey(), account, realized_pnl: 0, trades: 0 };
    try {
        const raw = window.localStorage.getItem(SPEED_BOT_DAILY_KEY);
        if (!raw) return empty;
        const parsed = JSON.parse(raw) as Partial<TDailySpeedRecord>;
        if (parsed.account !== account || parsed.date !== todayKey()) return empty;
        return {
            date: todayKey(),
            account,
            realized_pnl: Number(parsed.realized_pnl) || 0,
            trades: Number(parsed.trades) || 0,
        };
    } catch {
        return empty;
    }
};

export const saveDailySpeedRecord = (record: TDailySpeedRecord): void => {
    try {
        window.localStorage.setItem(SPEED_BOT_DAILY_KEY, JSON.stringify(record));
    } catch {
        // The record still lasts for this session.
    }
};

export const migrateSpeedSettings = (raw: Record<string, unknown>): TSpeedSettings => {
    const next: TSpeedSettings = { ...DEFAULT_SPEED_SETTINGS };
    const target = next as unknown as Record<string, unknown>;
    for (const key of Object.keys(DEFAULT_SPEED_SETTINGS)) {
        const value = raw[key];
        if (value === undefined || value === null) continue;
        if (typeof DEFAULT_SPEED_SETTINGS[key as keyof TSpeedSettings] === 'boolean') {
            if (typeof value === 'boolean') target[key] = value;
        } else {
            target[key] = String(value);
        }
    }
    // Older saved settings had one sound switch. Carry it into the new
    // win, Take Profit and loss switches when they are not saved yet.
    if (typeof raw.sound_enabled === 'boolean') {
        if (raw.win_sound === undefined) next.win_sound = raw.sound_enabled;
        if (raw.loss_sound === undefined) next.loss_sound = raw.sound_enabled;
        if (raw.take_profit_sound === undefined) next.take_profit_sound = raw.sound_enabled;
    }
    // Legacy saved modes: "continuous" and "alternating" now use the fastest
    // real tick mode (1 Tick). Only 1, 2 or 3 are valid speed modes.
    if (raw.speed_mode !== undefined) {
        const raw_mode = String(raw.speed_mode);
        next.speed_mode = raw_mode === '2' || raw_mode === '3' ? raw_mode : '1';
    }
    const duration = Number(next.notification_duration);
    next.notification_duration = Number.isFinite(duration)
        ? String(Math.min(20, Math.max(2, Math.round(duration))))
        : DEFAULT_SPEED_SETTINGS.notification_duration;
    next.sound_enabled = next.win_sound || next.take_profit_sound || next.loss_sound;
    return next;
};

export const loadSpeedSettings = (): TSpeedSettings => {
    try {
        const raw = window.localStorage.getItem(SPEED_BOT_SETTINGS_KEY);
        if (!raw) return { ...DEFAULT_SPEED_SETTINGS };
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SPEED_SETTINGS };
        return migrateSpeedSettings(parsed);
    } catch {
        return { ...DEFAULT_SPEED_SETTINGS };
    }
};

export const saveSpeedSettings = (settings: TSpeedSettings): void => {
    try {
        window.localStorage.setItem(SPEED_BOT_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
        // Settings still last for this session.
    }
};

/** Build the live contract catalog from Deriv `contracts_for` offers. */
export const buildSpeedCatalog = (offers: TOffer[]): TContractOption[] => buildContractCatalog(offers);

export const unavailableSpeedContracts = (
    catalog: TContractOption[]
): Array<{ contract_type: string; label: string; category: string }> => {
    if (!catalog.length) return [];
    const types = new Set(catalog.map(option => option.contract_type));
    return REFERENCE_CONTRACTS.filter(item => !types.has(item.contract_type));
};

export const groupSpeedContracts = (
    catalog: TContractOption[]
): Array<{ category: string; options: TContractOption[] }> => {
    const groups = new Map<string, TContractOption[]>();
    for (const option of catalog) {
        const list = groups.get(option.category) ?? [];
        list.push(option);
        groups.set(option.category, list);
    }
    return Array.from(groups.entries()).map(([category, options]) => ({
        category,
        options: [...options].sort((x, y) => x.label.localeCompare(y.label)),
    }));
};

/** True when the strategy uses the second configured contract (B). */
export const usesSecondContract = (settings: TSpeedSettings): boolean =>
    settings.strategy === 'recovery' || (settings.strategy === 'both' && Boolean(settings.contract_b));

/** True when the strategy can switch to a recovery contract after a loss. */
export const usesRecoveryContract = (settings: TSpeedSettings): boolean =>
    settings.strategy === 'recovery' || (settings.strategy === 'both' && settings.both_relation === 'recovery');

const fallbackLabels: Record<string, string> = {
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

const legFromOption = (settings: TSpeedSettings, key: TSpeedLegKey, option_id: string): TSpeedLeg => {
    const option = getContractOption(option_id, []) ?? {
        id: option_id,
        contract_type: option_id.split('|')[0].toUpperCase() || 'CALL',
        label: fallbackLabels[option_id.split('|')[0].toUpperCase()] || option_id,
        category: 'Other',
        param_kind: 'none' as TContractParamKind,
        second_barrier: false,
        duration_bounds: [],
    };
    const duration = Math.max(1, Math.trunc(parsePositive(settings.duration) || 1));
    const is_a = key === 'initial';
    return {
        key,
        option_id: option.id,
        contract_type: option.contract_type,
        label: option.label,
        category: option.category,
        param_kind: option.param_kind,
        second_barrier: option.second_barrier,
        barrier: (is_a ? settings.barrier_a : settings.barrier_b).trim(),
        prediction: (is_a ? settings.prediction_a : settings.prediction_b).trim(),
        duration,
        duration_unit: settings.duration_unit,
        duration_bounds: option.duration_bounds ?? [],
    };
};

/** Resolve one configured leg against the live catalog when possible. */
export const getSpeedLeg = (
    settings: TSpeedSettings,
    key: TSpeedLegKey,
    catalog: TContractOption[] = []
): TSpeedLeg => {
    const raw_id = key === 'initial' ? settings.contract_a : settings.contract_b;
    const resolved = resolveOptionId(raw_id, catalog);
    const option = catalog.find(item => item.id === resolved);
    const base = legFromOption(settings, key, option?.id ?? resolved);
    if (!option) return base;
    return {
        ...base,
        contract_type: option.contract_type,
        label: option.label,
        category: option.category,
        param_kind: option.param_kind,
        second_barrier: option.second_barrier,
        duration_bounds: option.duration_bounds ?? [],
    };
};

export const bothRelation = (settings: TSpeedSettings): TBothRelation =>
    settings.strategy === 'both' && settings.both_relation === 'recovery' ? 'recovery' : 'together';

/** Which contract(s) the next trade uses for a given recovery step. */
export const nextLegKeys = (settings: TSpeedSettings, step: number): TSpeedLegKey[] => {
    if (settings.strategy === 'independent') return ['initial'];
    if (settings.strategy === 'both' && bothRelation(settings) === 'together') return ['initial', 'recovery'];
    return step > 0 ? ['recovery'] : ['initial'];
};

const safeNum = (value: string, fallback = 0): number => {
    const number = Number(String(value ?? '').trim());
    return Number.isFinite(number) ? number : fallback;
};

/**
 * Optional recovery stake cap. Empty, 0 or a value not above the initial
 * stake means no application cap. A real cap must be above the initial stake.
 */
export const maxRecoveryStakeCap = (settings: TSpeedSettings): number | null => {
    const raw = String(settings.max_recovery_stake ?? '').trim();
    if (!raw || Number(raw) === 0) return null;
    const cap = parsePositive(raw);
    if (!Number.isFinite(cap) || cap <= 0) return null;
    const initial = parsePositive(settings.initial_stake);
    if (Number.isFinite(initial) && cap <= initial) return null;
    return cap;
};

/** True when the configured multiplier grows the stake after a settled loss. */
export const martingaleActive = (settings: TSpeedSettings): boolean =>
    settings.martingale_enabled && !settings.fixed_recovery && (parsePositive(settings.recovery_multiplier) || 0) >= 1;

/** Multiplier applied to the stake after each settled loss (1 when off). */
export const martingaleMultiplier = (settings: TSpeedSettings): number => {
    const raw = Math.max(1, parsePositive(settings.recovery_multiplier) || 1);
    return martingaleActive(settings) ? raw : 1;
};

/**
 * Stake for one leg at a recovery step. Steps are capped by the caller.
 *
 * When Martingale is active, the next stake is the initial stake multiplied by
 * the configured multiplier for each settled loss (1, 2, 4, 8 for a 1 stake
 * and a 2x multiplier). When Martingale is off, a recovery leg uses the fixed
 * recovery stake.
 */
export const stakeForLeg = (settings: TSpeedSettings, key: TSpeedLegKey, step: number): number => {
    const initial = parsePositive(settings.initial_stake);
    const base_initial = Number.isFinite(initial) ? round2(initial) : 0;
    const recovery_base_raw = parsePositive(settings.recovery_stake);
    const base_recovery = Number.isFinite(recovery_base_raw) ? round2(recovery_base_raw) : base_initial;
    const multiplier = martingaleMultiplier(settings);
    const safe_step = Math.max(0, Math.trunc(step));
    const together = settings.strategy === 'both' && bothRelation(settings) === 'together';
    if (safe_step <= 0) return key === 'recovery' ? base_recovery : base_initial;
    if (settings.martingale_enabled && !settings.fixed_recovery) {
        // Both-together keeps direction B on its own recovery base stake.
        const base = key === 'recovery' && together ? base_recovery : base_initial;
        return round2(base * multiplier ** safe_step);
    }
    return key === 'recovery' ? base_recovery : base_initial;
};

/** Orders for the next trade at a given recovery step. */
export const nextTradeLegs = (
    settings: TSpeedSettings,
    step: number,
    catalog: TContractOption[] = []
): TSpeedOrderLeg[] =>
    nextLegKeys(settings, step).map(key => {
        const leg = getSpeedLeg(settings, key, catalog);
        return { ...leg, stake: stakeForLeg(settings, key, step) };
    });

export const nextTradeStake = (settings: TSpeedSettings, step: number, catalog: TContractOption[] = []): number =>
    round2(nextTradeLegs(settings, step, catalog).reduce((sum, leg) => sum + leg.stake, 0));

/** Live martingale progression for the calculator. */
export const recoveryProgression = (settings: TSpeedSettings, catalog: TContractOption[] = []): TRecoveryRow[] => {
    const steps_raw = parseWhole(settings.max_recovery_steps);
    const max_steps = Number.isFinite(steps_raw) ? Math.min(20, Math.max(1, steps_raw)) : 3;
    const rows: TRecoveryRow[] = [];
    let cumulative = 0;
    const can_recover = settings.strategy !== 'independent' || martingaleActive(settings);
    for (let step = 0; step <= (can_recover ? max_steps : 0); step += 1) {
        const legs = nextTradeLegs(settings, step, catalog);
        const stake_a = legs[0]?.stake ?? 0;
        const stake_b = legs[1]?.stake ?? 0;
        const total = round2(stake_a + stake_b);
        cumulative = round2(cumulative + total);
        rows.push({
            step,
            label: step === 0 ? 'Initial trade' : `Recovery step ${step}`,
            contract_a: legs[0] ? `${legs[0].label}${legs[0].param_kind === 'digit' ? ` ${legs[0].prediction}` : ''}` : '—',
            contract_b: legs[1] ? `${legs[1].label}${legs[1].param_kind === 'digit' ? ` ${legs[1].prediction}` : ''}` : null,
            stake_a,
            stake_b,
            total_stake: total,
            cumulative_exposure: cumulative,
        });
    }
    return rows;
};

/** Update the recovery state from a real settled cycle result. */
export const recoveryAfterResult = (
    settings: TSpeedSettings,
    previous: TRecoveryState,
    pnl: number
): TRecoveryResult => {
    const can_recover =
        usesRecoveryContract(settings) ||
        (settings.strategy === 'both' && bothRelation(settings) === 'together') ||
        martingaleActive(settings);
    const configured_martingale = can_recover;
    if (!can_recover) {
        return {
            state: { step: 0 },
            stop_reason: null,
            note: settings.strategy === 'independent' ? 'Independent trading. Fixed stake and contract.' : 'Fixed stake.',
        };
    }
    if (pnl >= 0) {
        if (settings.reset_after_win) {
            return {
                state: { step: 0 },
                stop_reason: null,
                note: martingaleActive(settings)
                    ? 'Win settled. Martingale reset. Next trade uses the initial stake.'
                    : 'Recovery reset. Next trade uses the initial contract and stake.',
            };
        }
        return {
            state: { step: previous.step },
            stop_reason: null,
            note:
                previous.step > 0
                    ? `Recovery step ${previous.step} kept after a winning trade.`
                    : 'Initial contract. No recovery step is active.',
        };
    }

    if (!settings.continue_after_consecutive_losses && previous.step >= 1) {
        return {
            state: { step: previous.step },
            stop_reason: 'Recovery trade lost again and "Continue recovery after consecutive losses" is off.',
            note: 'Recovery stopped after a second consecutive loss.',
        };
    }

    const max_steps_raw = parseWhole(settings.max_recovery_steps);
    const max_steps = Number.isFinite(max_steps_raw) ? Math.trunc(max_steps_raw) : 0;
    const step_wanted = previous.step + 1;
    if (configured_martingale && step_wanted > max_steps) {
        if (settings.stop_after_max_steps) {
            return {
                state: { step: max_steps },
                stop_reason: max_steps > 0
                    ? `Maximum recovery steps reached (${max_steps}).`
                    : 'Maximum recovery steps is 0. The bot cannot open a recovery trade.',
                note: 'Stopped at the maximum recovery step.',
            };
        }
        return {
            state: { step: Math.max(0, max_steps) },
            stop_reason: null,
            note:
                max_steps > 0
                    ? `Maximum recovery steps reached (${max_steps}). The stake stays at the step ${max_steps} level.`
                    : 'Recovery steps are off. The next trade uses the initial stake.',
        };
    }
    return {
        state: { step: step_wanted },
        stop_reason: null,
        note: martingaleActive(settings)
            ? `Settled loss. Martingale step ${step_wanted} of ${max_steps} is active.`
            : `Loss detected. Recovery step ${step_wanted} of ${max_steps} is active.`,
    };
};

/**
 * 1-based position in the current skip/evaluate cycle. Position 1..skip is
 * skipped. Position skip+1 is evaluated. The cycle then starts again.
 */
export const tickDecision = (
    mode: TSpeedExecutionMode,
    cycle_tick: number
): { evaluate: boolean; skipped: boolean } => {
    const skip = executionSkipTicks(mode);
    if (cycle_tick <= skip) return { evaluate: false, skipped: true };
    return { evaluate: true, skipped: false };
};

export type TLimitContext = {
    session_pnl: number;
    daily_pnl: number;
    consecutive_losses: number;
    trades_opened: number;
    open_exposure: number;
    new_exposure: number;
    balance: number;
    pending_contracts?: number;
    pending_exposure?: number;
};

/** Returns a clear reason when opening another trade must stop. */
export const limitBreach = (settings: TSpeedSettings, ctx: TLimitContext): string | null => {
    const tp = safeNum(settings.take_profit);
    const sl = safeNum(settings.stop_loss);
    const daily_tp = safeNum(settings.daily_take_profit);
    const daily_sl = safeNum(settings.daily_stop_loss);
    const max_losses = parseWhole(settings.max_consecutive_losses);
    const max_trades = parseWhole(settings.max_trades);
    const max_exposure = parsePositive(settings.max_total_exposure);
    const pending_contracts = ctx.pending_contracts ?? 0;
    const pending_exposure = ctx.pending_exposure ?? 0;

    if (tp > 0 && ctx.session_pnl >= tp) return `Session take profit reached (${round2(ctx.session_pnl)}).`;
    if (sl > 0 && ctx.session_pnl <= -sl) return `Session stop loss reached (${round2(ctx.session_pnl)}).`;
    if (daily_tp > 0 && ctx.daily_pnl >= daily_tp) return `Daily take profit reached (${round2(ctx.daily_pnl)}).`;
    if (daily_sl > 0 && ctx.daily_pnl <= -daily_sl) return `Daily stop loss reached (${round2(ctx.daily_pnl)}).`;
    if (Number.isFinite(max_losses) && max_losses > 0 && ctx.consecutive_losses >= max_losses) {
        return `Maximum consecutive losses reached (${max_losses}).`;
    }
    if (Number.isFinite(max_trades) && max_trades > 0 && ctx.trades_opened + pending_contracts >= max_trades) {
        return `Maximum trades reached (${max_trades}).`;
    }
    if (Number.isFinite(max_exposure) && ctx.open_exposure + pending_exposure + ctx.new_exposure > max_exposure + 0.0001) {
        return `Maximum total exposure would be exceeded (${round2(ctx.open_exposure + pending_exposure + ctx.new_exposure)} > ${max_exposure}).`;
    }
    if (ctx.balance > 0 && ctx.open_exposure + pending_exposure + ctx.new_exposure > ctx.balance + 0.0001) {
        return `The next trade is more than the account balance (${round2(ctx.balance)}).`;
    }
    return null;
};

const checkLegParams = (leg: TSpeedLeg, title: string, errors: string[]) => {
    if (leg.param_kind === 'barrier') {
        if (!leg.barrier) errors.push(`Enter a barrier for ${title}.`);
        else if (!leg.second_barrier && leg.barrier.includes(',')) {
            errors.push(`${title} needs one barrier only (for example +0.10).`);
        } else if (leg.second_barrier) {
            const parts = leg.barrier.split(',').map(part => part.trim());
            if (parts.length !== 2 || !parts[0] || !parts[1]) errors.push(`${title} needs two barriers as "low, high".`);
        }
    }
    if (leg.param_kind === 'digit') {
        const digit = Number(leg.prediction);
        if (!Number.isInteger(digit) || digit < 0 || digit > 9) {
            errors.push(`${title} prediction digit must be from 0 to 9.`);
        }
    }
    if (leg.param_kind === 'tick') {
        const tick = Number(leg.prediction);
        if (!Number.isInteger(tick) || tick < 1 || tick > 10) errors.push(`${title} selected tick must be from 1 to 10.`);
    }
};

const checkLegDuration = (leg: TSpeedLeg, title: string, errors: string[]) => {
    const range = durationBoundsFor(leg, leg.duration_unit);
    if (!range || !Number.isFinite(leg.duration)) return;
    if (!Number.isFinite(range.min) || !Number.isFinite(range.max)) {
        errors.push(`${title} (${leg.label}) is not offered with this duration unit. Choose another unit.`);
        return;
    }
    if (leg.duration < range.min || leg.duration > range.max) {
        errors.push(`${title} (${leg.label}) duration must be from ${range.label}.`);
    }
};

export type TSpeedValidationContext = {
    is_connected: boolean;
    is_logged_in: boolean;
    balance: number;
    is_virtual: boolean;
    catalog: TContractOption[];
};

export const validateSpeedSettings = (settings: TSpeedSettings, ctx: TSpeedValidationContext): string[] => {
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

    const leg_a = getSpeedLeg(settings, 'initial', ctx.catalog);
    const leg_b = getSpeedLeg(settings, 'recovery', ctx.catalog);
    const need_a = true;
    const need_b = usesSecondContract(settings);

    if (ctx.catalog.length) {
        const ids = new Set(ctx.catalog.map(option => option.id));
        if (need_a && !ids.has(resolveOptionId(settings.contract_a, ctx.catalog))) {
            errors.push(`Initial contract (${leg_a.label}) is not offered for this market. Choose another contract or market.`);
        }
        if (need_b && !ids.has(resolveOptionId(settings.contract_b, ctx.catalog))) {
            errors.push(`Second contract (${leg_b.label}) is not offered for this market. Choose another contract or market.`);
        }
    }
    checkLegParams(leg_a, 'Initial contract', errors);
    if (need_b) checkLegParams(leg_b, settings.strategy === 'recovery' ? 'Recovery contract' : 'Contract B', errors);
    checkLegDuration(leg_a, 'Initial contract', errors);
    if (need_b) checkLegDuration(leg_b, settings.strategy === 'recovery' ? 'Recovery contract' : 'Contract B', errors);

    const initial = parsePositive(settings.initial_stake);
    if (!Number.isFinite(initial)) errors.push('Initial stake must be greater than 0.');
    const recovery = parsePositive(settings.recovery_stake);
    if (need_b && !Number.isFinite(recovery)) errors.push('Recovery stake must be greater than 0.');

    const exposure = parsePositive(settings.max_total_exposure);
    if (!Number.isFinite(exposure)) errors.push('Maximum total exposure must be greater than 0.');
    // Maximum recovery stake is optional: empty or 0 turns it off. The initial
    // stake is never blocked by a recovery cap.
    const raw_max_stake = String(settings.max_recovery_stake ?? '').trim();
    if (raw_max_stake && raw_max_stake !== '0') {
        const max_stake = Number(raw_max_stake);
        if (!Number.isFinite(max_stake) || max_stake < 0) {
            errors.push('Maximum recovery stake must be 0 or more. Use 0 for no cap.');
        }
    }
    if (Number.isFinite(initial) && Number.isFinite(exposure) && initial > exposure) {
        errors.push('Initial stake is more than the maximum total exposure.');
    }

    const duration = parsePositive(settings.duration);
    if (!Number.isFinite(duration) || !Number.isInteger(duration)) {
        errors.push('Duration must be a whole number greater than 0.');
    } else if (settings.duration_unit === 't' && duration > 10) {
        errors.push('Tick duration must be from 1 to 10 ticks.');
    }

    const cap = parseWhole(settings.max_concurrent);
    if (!Number.isFinite(cap) || cap < 1) errors.push('Maximum concurrent contracts must be a whole number from 1.');
    else if (cap > 50) errors.push('Maximum concurrent contracts must be 50 or less.');
    if (settings.strategy === 'both' && bothRelation(settings) === 'together' && Number.isFinite(cap) && cap < 2) {
        errors.push('Both-direction together mode needs Maximum concurrent contracts of at least 2.');
    }

    const multiplier = parsePositive(settings.recovery_multiplier);
    if (!Number.isFinite(multiplier) || multiplier < 1) errors.push('Recovery multiplier must be 1 or more.');
    if (Number.isFinite(multiplier) && multiplier > 20) errors.push('Recovery multiplier must be 20 or less.');
    const max_steps = parseWhole(settings.max_recovery_steps);
    if (!Number.isFinite(max_steps)) errors.push('Maximum recovery steps must be a whole number from 0.');
    if (settings.strategy !== 'independent' && Number.isFinite(max_steps) && max_steps < 1) {
        errors.push('Maximum recovery steps must be at least 1 for a recovery strategy.');
    }

    const tp = Number(settings.take_profit);
    if (!Number.isFinite(tp) || tp < 0) errors.push('Session take profit must be 0 or more.');
    const sl = Number(settings.stop_loss);
    if (!Number.isFinite(sl) || sl < 0) errors.push('Session stop loss must be 0 or more.');
    const daily_tp = Number(settings.daily_take_profit);
    if (!Number.isFinite(daily_tp) || daily_tp < 0) errors.push('Daily take profit must be 0 or more.');
    const daily_sl = Number(settings.daily_stop_loss);
    if (!Number.isFinite(daily_sl) || daily_sl < 0) errors.push('Daily stop loss must be 0 or more.');
    if (!Number.isFinite(parseWhole(settings.max_consecutive_losses))) {
        errors.push('Maximum consecutive losses must be a whole number from 0.');
    }
    if (!Number.isFinite(parseWhole(settings.max_trades))) errors.push('Maximum trades must be a whole number from 0.');

    const volume = Number(settings.volume);
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) errors.push('Notification volume must be from 0 to 100.');

    return Array.from(new Set(errors));
};

/** Move duration into the live range of the selected contracts. */
export const fitSpeedDuration = (settings: TSpeedSettings, catalog: TContractOption[]): Partial<TSpeedSettings> => {
    if (!catalog.length) return {};
    const duration = parsePositive(settings.duration);
    const unit = settings.duration_unit;
    const keys: TSpeedLegKey[] = ['initial'];
    if (usesSecondContract(settings)) keys.push('recovery');
    for (const key of keys) {
        const leg = getSpeedLeg(settings, key, catalog);
        const fit = fitDuration(leg, Number.isFinite(duration) ? duration : 0, unit);
        if (fit !== null) return { duration: String(fit) };
    }
    return {};
};

/** Default parameter for a newly selected contract. */
export const speedDefaultsForOption = (
    option: TContractOption
): { barrier: string; prediction: string } => {
    if (option.param_kind === 'barrier') {
        return { barrier: defaultBarrierFor(option), prediction: '5' };
    }
    if (option.param_kind === 'tick') return { barrier: '', prediction: '5' };
    return { barrier: '', prediction: '5' };
};

export type TAssistantInput = {
    is_running: boolean;
    ws_status: string;
    last_tick_at: number | null;
    now: number;
    consecutive_losses: number;
    max_consecutive_losses: number;
    recovery_step: number;
    max_recovery_steps: number;
    session_pnl: number;
    take_profit: number;
    stop_loss: number;
    daily_pnl: number;
    daily_take_profit: number;
    daily_stop_loss: number;
    active_contracts: number;
    max_concurrent: number;
    total_trades: number;
    winning_trades: number;
    losing_trades: number;
    last_execution_ms: number | null;
    recovery_active: boolean;
};

export type TAssistantNote = { tone: 'info' | 'good' | 'warn' | 'danger'; text: string };

/** Build honest status notes from real engine data. No predictions or signals. */
export const assistantNotes = (input: TAssistantInput): TAssistantNote[] => {
    const notes: TAssistantNote[] = [];
    if (input.is_running) {
        const age = input.last_tick_at ? input.now - input.last_tick_at : null;
        if (input.ws_status !== 'live' || age === null || age > 5000) {
            notes.push({
                tone: 'danger',
                text:
                    age === null
                        ? 'No market tick has arrived yet. The bot will not trade without live data.'
                        : `No new tick for ${Math.round(age / 1000)} seconds. Check the market feed. The bot does not trade on stale data.`,
            });
        }
        if (input.last_execution_ms !== null && input.last_execution_ms > 3000) {
            notes.push({
                tone: 'warn',
                text: `The last purchase took ${(input.last_execution_ms / 1000).toFixed(1)} seconds. Execution is slower than usual.`,
            });
        }
    }
    if (input.consecutive_losses > 0) {
        notes.push({
            tone: 'warn',
            text: `Current losing streak: ${input.consecutive_losses}. Recovery step ${input.recovery_step} of ${input.max_recovery_steps}.`,
        });
    }
    if (input.recovery_active) {
        notes.push({
            tone: 'warn',
            text: `Recovery strategy is active${input.recovery_step > 0 ? ` at step ${input.recovery_step}` : ''}. Stakes follow your configured limits.`,
        });
    }
    const loss_use = input.stop_loss > 0 ? Math.min(100, Math.round((Math.max(0, -input.session_pnl) / input.stop_loss) * 100)) : 0;
    if (input.stop_loss > 0 && loss_use >= 70) {
        notes.push({ tone: 'warn', text: `Session loss is at ${loss_use}% of the session stop loss.` });
    }
    const tp_use = input.take_profit > 0 ? Math.min(100, Math.round((Math.max(0, input.session_pnl) / input.take_profit) * 100)) : 0;
    if (input.take_profit > 0 && tp_use >= 70) {
        notes.push({ tone: 'good', text: `Session profit is at ${tp_use}% of the session take profit.` });
    }
    const daily_loss_use =
        input.daily_stop_loss > 0 ? Math.min(100, Math.round((Math.max(0, -input.daily_pnl) / input.daily_stop_loss) * 100)) : 0;
    if (input.daily_stop_loss > 0 && daily_loss_use >= 70) {
        notes.push({ tone: 'warn', text: `Daily loss is at ${daily_loss_use}% of the daily stop loss.` });
    }
    const daily_tp_use =
        input.daily_take_profit > 0 ? Math.min(100, Math.round((Math.max(0, input.daily_pnl) / input.daily_take_profit) * 100)) : 0;
    if (input.daily_take_profit > 0 && daily_tp_use >= 70) {
        notes.push({ tone: 'good', text: `Daily profit is at ${daily_tp_use}% of the daily take profit.` });
    }
    if (input.max_consecutive_losses > 0 && input.consecutive_losses >= input.max_consecutive_losses - 1 && input.consecutive_losses > 0) {
        notes.push({
            tone: 'warn',
            text: `One more losing cycle reaches the maximum consecutive losses (${input.max_consecutive_losses}).`,
        });
    }
    if (input.max_concurrent > 0 && input.active_contracts >= input.max_concurrent) {
        notes.push({
            tone: 'info',
            text: `Active contracts are at the concurrency limit (${input.active_contracts} of ${input.max_concurrent}). New opportunities wait for a free slot.`,
        });
    }
    const settled = input.winning_trades + input.losing_trades;
    if (settled > 0) {
        const rate = Math.round((input.winning_trades / settled) * 100);
        notes.push({
            tone: 'info',
            text: `Performance summary: ${input.total_trades} trades bought, ${input.winning_trades} wins, ${input.losing_trades} losses, ${rate}% win rate, session P/L ${round2(input.session_pnl)}.`,
        });
    }
    if (!notes.length) {
        notes.push({
            tone: 'info',
            text: 'Assistant is watching ticks, execution time and risk limits. It does not predict digits or guarantee wins.',
        });
    }
    return notes.slice(0, 8);
};

/** Export helpers so the page and tests share one format. */
export { formatDecimal, formatDuration, formatMoney, resolveOptionId };
