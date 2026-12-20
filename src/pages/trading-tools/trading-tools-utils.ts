/**
 * Pure helpers for the Phase 7 trading tools.
 * No network calls and no storage live here, so the logic is easy to test.
 */

export type TDurationUnit = 't' | 's' | 'm' | 'h' | 'd';

export const DURATION_UNITS: Array<{ value: TDurationUnit; label: string }> = [
    { value: 't', label: 'Ticks' },
    { value: 's', label: 'Seconds' },
    { value: 'm', label: 'Minutes' },
    { value: 'h', label: 'Hours' },
    { value: 'd', label: 'Days' },
];

export const durationUnitLabel = (unit: string): string =>
    DURATION_UNITS.find(item => item.value === unit)?.label ?? unit;

export type TContractType = {
    value: string;
    label: string;
    category: string;
    duration_units: TDurationUnit[];
    needs_prediction: boolean;
};

/**
 * Only contract types that need no barrier input are listed.
 * Barrier trade types (Touch/No Touch and In/Out) are not available in these
 * tools yet. A user who needs them can use the Bot Builder.
 */
export const CONTRACT_TYPES: TContractType[] = [
    {
        value: 'CALL',
        label: 'Rise',
        category: 'Up/Down',
        duration_units: ['t', 's', 'm', 'h', 'd'],
        needs_prediction: false,
    },
    {
        value: 'PUT',
        label: 'Fall',
        category: 'Up/Down',
        duration_units: ['t', 's', 'm', 'h', 'd'],
        needs_prediction: false,
    },
    { value: 'DIGITEVEN', label: 'Even', category: 'Digits', duration_units: ['t', 'm'], needs_prediction: false },
    { value: 'DIGITODD', label: 'Odd', category: 'Digits', duration_units: ['t', 'm'], needs_prediction: false },
    { value: 'DIGITOVER', label: 'Over', category: 'Digits', duration_units: ['t', 'm'], needs_prediction: true },
    { value: 'DIGITUNDER', label: 'Under', category: 'Digits', duration_units: ['t', 'm'], needs_prediction: true },
    { value: 'DIGITMATCH', label: 'Matches', category: 'Digits', duration_units: ['t', 'm'], needs_prediction: true },
    { value: 'DIGITDIFF', label: 'Differs', category: 'Digits', duration_units: ['t', 'm'], needs_prediction: true },
    {
        value: 'ASIANU',
        label: 'Asian Up',
        category: 'Asians',
        duration_units: ['m', 'h', 'd'],
        needs_prediction: false,
    },
    {
        value: 'ASIAND',
        label: 'Asian Down',
        category: 'Asians',
        duration_units: ['m', 'h', 'd'],
        needs_prediction: false,
    },
];

export const getContractType = (value: string): TContractType | undefined =>
    CONTRACT_TYPES.find(item => item.value === value);

export const getDurationUnits = (contract_type: string): TDurationUnit[] =>
    getContractType(contract_type)?.duration_units ?? ['t', 's', 'm', 'h', 'd'];

export const needsPrediction = (contract_type: string): boolean =>
    getContractType(contract_type)?.needs_prediction === true;

export const MAX_BULK_TRADES = 20;

export const parseAmount = (value: string | number | undefined | null): number => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    if (typeof value !== 'string') return NaN;
    const text = value.trim();
    if (!text) return NaN;
    const number = Number(text);
    return Number.isFinite(number) ? number : NaN;
};

export const roundAmount = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

export const formatMoney = (value: number | null | undefined, currency = 'USD'): string => {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    try {
        return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(
            value
        );
    } catch {
        return `${roundAmount(value).toFixed(2)} ${currency}`;
    }
};

export const formatPercent = (value: number | null | undefined): string => {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    return `${Math.round(value * 100) / 100}%`;
};

export type TInstrument = {
    symbol: string;
    contract_type: string;
    stake: string;
    duration: string;
    duration_unit: TDurationUnit;
    prediction: string;
    /** Optional barrier for Higher/Lower contracts, for example +0.10. */
    barrier?: string;
};

export type TValidationOptions = {
    is_connected: boolean;
    is_logged_in: boolean;
    balance: number;
    currency: string;
};

const STAKE_PATTERN = /^\d+(\.\d{1,2})?$/;

export const validateInstrument = (instrument: TInstrument, options: TValidationOptions): string[] => {
    const errors: string[] = [];
    const contract = getContractType(instrument.contract_type);

    if (!instrument.symbol) errors.push('Select a market.');
    if (!contract) errors.push('Select a contract type.');

    if (contract && !contract.duration_units.includes(instrument.duration_unit)) {
        errors.push(`${contract.label} does not use ${durationUnitLabel(instrument.duration_unit).toLowerCase()}.`);
    }

    const stake = parseAmount(instrument.stake);
    if (!instrument.stake.trim() || !Number.isFinite(stake) || stake <= 0) {
        errors.push('Enter a stake greater than 0.');
    } else if (!STAKE_PATTERN.test(instrument.stake.trim())) {
        errors.push('Use a whole stake or at most 2 decimal places.');
    } else if (options.balance > 0 && stake > options.balance) {
        errors.push('The stake is more than the account balance.');
    }

    const duration = parseAmount(instrument.duration);
    if (!Number.isInteger(duration) || duration <= 0) {
        errors.push('Enter a whole duration greater than 0.');
    } else if (instrument.duration_unit === 't' && duration > 10) {
        errors.push('A tick duration must be from 1 to 10 ticks.');
    }

    if (contract?.needs_prediction) {
        const prediction = parseAmount(instrument.prediction);
        if (!Number.isInteger(prediction) || prediction < 0 || prediction > 9) {
            errors.push('Enter a last-digit prediction from 0 to 9.');
        }
    }

    if (!options.is_logged_in) errors.push('Log in to a Deriv account to trade.');
    if (!options.is_connected) errors.push('Deriv is not connected. No trade can be sent.');

    return errors;
};

export const buildProposalRequest = (instrument: TInstrument, currency: string): Record<string, string | number> => {
    const request: Record<string, string | number> = {
        proposal: 1,
        amount: roundAmount(parseAmount(instrument.stake)),
        basis: 'stake',
        contract_type: instrument.contract_type,
        currency,
        duration: Math.trunc(parseAmount(instrument.duration)),
        duration_unit: instrument.duration_unit,
        symbol: instrument.symbol,
    };
    if (needsPrediction(instrument.contract_type)) {
        request.barrier = String(Math.trunc(parseAmount(instrument.prediction)));
    } else if (instrument.barrier !== undefined && String(instrument.barrier).trim() !== '') {
        request.barrier = String(instrument.barrier).trim();
    }
    return request;
};

export type TBulkTrade = TInstrument & { id: string };

export const createBulkTrade = (index: number, overrides: Partial<TInstrument> = {}): TBulkTrade => ({
    id: `trade-${index}`,
    symbol: '',
    contract_type: 'CALL',
    stake: '10',
    duration: '5',
    duration_unit: 't',
    prediction: '5',
    ...overrides,
});

export const addBulkTrade = (trades: TBulkTrade[], defaults: Partial<TInstrument> = {}): TBulkTrade[] => {
    if (trades.length >= MAX_BULK_TRADES) return trades;
    let index = trades.length + 1;
    while (trades.some(trade => trade.id === `trade-${index}`)) index += 1;
    return [...trades, createBulkTrade(index, { ...defaults, symbol: defaults.symbol ?? trades[0]?.symbol ?? '' })];
};

export const duplicateBulkTrade = (trades: TBulkTrade[], id: string): TBulkTrade[] => {
    if (trades.length >= MAX_BULK_TRADES) return trades;
    const position = trades.findIndex(trade => trade.id === id);
    if (position === -1) return trades;
    let index = trades.length + 1;
    while (trades.some(trade => trade.id === `trade-${index}`)) index += 1;
    const copy: TBulkTrade = { ...trades[position], id: `trade-${index}` };
    return [...trades.slice(0, position + 1), copy, ...trades.slice(position + 1)];
};

export const removeBulkTrade = (trades: TBulkTrade[], id: string): TBulkTrade[] =>
    trades.filter(trade => trade.id !== id);

export const clampBulkTradeCount = (value: string | number): number => {
    const parsed = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(parsed)) return 1;
    return Math.min(MAX_BULK_TRADES, Math.max(1, Math.trunc(parsed)));
};

export const setBulkTradeCount = (trades: TBulkTrade[], count: string | number): TBulkTrade[] => {
    const target = clampBulkTradeCount(count);
    if (trades.length === target) return trades;
    if (trades.length > target) return trades.slice(0, target);

    let next = [...trades];
    if (!next.length) next = [createBulkTrade(1)];
    while (next.length < target) {
        const template = next[next.length - 1];
        next = addBulkTrade(next, {
            symbol: template.symbol,
            contract_type: template.contract_type,
            stake: template.stake,
            duration: template.duration,
            duration_unit: template.duration_unit,
            prediction: template.prediction,
        });
    }
    return next;
};

export const updateBulkTrade = (trades: TBulkTrade[], id: string, patch: Partial<TInstrument>): TBulkTrade[] =>
    trades.map(trade => (trade.id === id ? { ...trade, ...patch } : trade));

export type TBulkSummary = {
    count: number;
    ready_count: number;
    invalid_count: number;
    total_stake: number;
    max_exposure: number;
};

export const summariseBulkTrades = (trades: TBulkTrade[], options: TValidationOptions): TBulkSummary => {
    let total_stake = 0;
    let ready_count = 0;
    let invalid_count = 0;
    trades.forEach(trade => {
        const errors = validateInstrument(trade, options);
        if (errors.length) invalid_count += 1;
        else ready_count += 1;
        const stake = parseAmount(trade.stake);
        if (Number.isFinite(stake) && stake > 0) total_stake += stake;
    });
    // Every entry is a fixed-stake option: the most that can be lost per trade
    // is its stake. This figure is an estimate, not a Deriv quote.
    return {
        count: trades.length,
        ready_count,
        invalid_count,
        total_stake: roundAmount(total_stake),
        max_exposure: roundAmount(total_stake),
    };
};

export type TBulkValidation = {
    ok: boolean;
    errors: string[];
    trade_errors: Record<string, string[]>;
    total_stake: number;
    balance_after: number | null;
};

export const validateBulkTrades = (trades: TBulkTrade[], options: TValidationOptions): TBulkValidation => {
    const errors: string[] = [];
    const trade_errors: Record<string, string[]> = {};
    let total_stake = 0;

    if (!trades.length) errors.push('Add at least one trade configuration.');
    if (trades.length > MAX_BULK_TRADES) errors.push(`Use at most ${MAX_BULK_TRADES} trade configurations.`);
    if (!options.is_logged_in) errors.push('Log in to a Deriv account to trade.');
    if (!options.is_connected) errors.push('Deriv is not connected. No trade can be sent.');

    trades.forEach(trade => {
        const trade_issues = validateInstrument(trade, {
            ...options,
            // The connection and login state are reported once for the batch.
            is_connected: true,
            is_logged_in: true,
        });
        if (trade_issues.length) trade_errors[trade.id] = trade_issues;
        const stake = parseAmount(trade.stake);
        if (Number.isFinite(stake) && stake > 0) total_stake += stake;
    });

    total_stake = roundAmount(total_stake);
    if (Object.keys(trade_errors).length) {
        errors.push(`${Object.keys(trade_errors).length} trade configuration has a problem.`);
    }
    if (options.balance > 0 && total_stake > options.balance) {
        errors.push('The total stake is more than the account balance.');
    }

    return {
        ok: errors.length === 0,
        errors,
        trade_errors,
        total_stake,
        balance_after: options.balance > 0 && errors.length === 0 ? roundAmount(options.balance - total_stake) : null,
    };
};

export const formatApiError = (error: unknown): string => {
    if (!error) return 'The request failed. The server gave no reason.';
    if (typeof error === 'string') return error;
    if (typeof error === 'object') {
        const record = error as {
            message?: unknown;
            code?: unknown;
            error?: { message?: unknown; code?: unknown };
        };
        if (record.error && typeof record.error.message === 'string' && record.error.message)
            return record.error.message;
        if (typeof record.message === 'string' && record.message) return record.message;
        if (record.error && typeof record.error.code === 'string' && record.error.code) return record.error.code;
        if (typeof record.code === 'string' && record.code) return record.code;
    }
    return 'The request failed. Check the connection and the trade details.';
};

/** Stops one trade from being submitted twice by a fast double click. */
export class PurchaseGuard {
    private locked = new Set<string>();

    tryLock(id: string): boolean {
        if (!id || this.locked.has(id)) return false;
        this.locked.add(id);
        return true;
    }

    isLocked(id: string): boolean {
        return this.locked.has(id);
    }

    release(id: string): void {
        this.locked.delete(id);
    }

    clear(): void {
        this.locked.clear();
    }
}

export type TRiskProfileId = 'conservative' | 'moderate' | 'aggressive' | 'custom';

export const RISK_PROFILES: Array<{
    id: TRiskProfileId;
    label: string;
    risk_percentage: number | null;
    description: string;
}> = [
    {
        id: 'conservative',
        label: 'Conservative',
        risk_percentage: 1,
        description: 'Caps the stake at 1% of the balance. Not a guarantee of safety.',
    },
    {
        id: 'moderate',
        label: 'Moderate',
        risk_percentage: 2,
        description: 'Caps the stake at 2% of the balance. Not a guarantee of safety.',
    },
    {
        id: 'aggressive',
        label: 'Aggressive',
        risk_percentage: 5,
        description: 'Caps the stake at 5% of the balance. This is a high risk level, not a guarantee of safety.',
    },
    {
        id: 'custom',
        label: 'Custom',
        risk_percentage: null,
        description: 'You set the risk percentage.',
    },
];

export type TStakeMode = 'fixed' | 'percent';

export type TRiskInput = {
    balance: string | number;
    available_amount: string | number;
    risk_percentage: string | number;
    desired_stake: string | number;
    stake_mode: TStakeMode;
    payout?: string | number;
    take_profit?: string | number;
    max_loss?: string | number;
};

export type TRiskResult = {
    valid: boolean;
    errors: string[];
    warnings: string[];
    suggested_stake: number | null;
    risk_amount: number | null;
    potential_payout: number | null;
    potential_profit: number | null;
    potential_loss: number | null;
    risk_reward: number | null;
    losses_tolerated: number | null;
    account_exposure: number | null;
    has_payout_quote: boolean;
    risk_budget: number | null;
};

export const calculateRisk = (input: TRiskInput): TRiskResult => {
    const errors: string[] = [];
    const warnings: string[] = [];

    const balance = parseAmount(input.balance);
    const available_input = parseAmount(input.available_amount);
    const risk_percentage = parseAmount(input.risk_percentage);
    const desired_stake = parseAmount(input.desired_stake);
    const payout = input.payout === undefined || input.payout === '' ? NaN : parseAmount(input.payout);
    const take_profit =
        input.take_profit === undefined || input.take_profit === '' ? NaN : parseAmount(input.take_profit);
    const max_loss = input.max_loss === undefined || input.max_loss === '' ? NaN : parseAmount(input.max_loss);

    if (!Number.isFinite(balance) || balance <= 0) errors.push('Enter an account balance greater than 0.');
    if (!Number.isFinite(available_input) || available_input <= 0) {
        errors.push('Enter an amount available for trading greater than 0.');
    }
    if (!Number.isFinite(risk_percentage) || risk_percentage <= 0 || risk_percentage > 100) {
        errors.push('Enter a risk percentage from 0.01% to 100%.');
    }
    if (input.stake_mode === 'fixed' && (!Number.isFinite(desired_stake) || desired_stake <= 0)) {
        errors.push('Enter a desired stake greater than 0.');
    }
    if (Number.isFinite(max_loss) && max_loss < 0) errors.push('The maximum loss cannot be negative.');
    if (Number.isFinite(take_profit) && take_profit < 0) errors.push('The take-profit target cannot be negative.');

    let available = available_input;
    if (Number.isFinite(balance) && balance > 0 && Number.isFinite(available_input) && available_input > balance) {
        available = balance;
        warnings.push('The amount available is more than the balance. The balance is used.');
    }

    if (errors.length) {
        return {
            valid: false,
            errors,
            warnings,
            suggested_stake: null,
            risk_amount: null,
            potential_payout: null,
            potential_profit: null,
            potential_loss: null,
            risk_reward: null,
            losses_tolerated: null,
            account_exposure: null,
            has_payout_quote: false,
            risk_budget: null,
        };
    }

    const risk_budget = roundAmount((balance * risk_percentage) / 100);
    let base_stake = input.stake_mode === 'percent' ? risk_budget : desired_stake;
    if (!Number.isFinite(base_stake) || base_stake <= 0) base_stake = risk_budget;

    const caps = [base_stake, available];
    if (Number.isFinite(max_loss) && max_loss > 0) caps.push(max_loss);
    const suggested_stake = roundAmount(Math.min(...caps));

    if (suggested_stake <= 0) {
        return {
            valid: false,
            errors: ['The limits leave no stake to trade.'],
            warnings,
            suggested_stake: null,
            risk_amount: null,
            potential_payout: null,
            potential_profit: null,
            potential_loss: null,
            risk_reward: null,
            losses_tolerated: null,
            account_exposure: null,
            has_payout_quote: false,
            risk_budget,
        };
    }

    if (suggested_stake > risk_budget) {
        warnings.push(
            `The stake is more than the ${formatPercent(risk_percentage)} risk limit of ${roundAmount(risk_budget).toFixed(2)}.`
        );
    }
    if (suggested_stake < base_stake) {
        warnings.push('A limit reduced the stake. The stake is never increased.');
    }

    const loss_limit = Number.isFinite(max_loss) && max_loss > 0 ? Math.min(available, max_loss) : available;
    const losses_tolerated = Math.floor(loss_limit / suggested_stake);

    const has_payout_quote = Number.isFinite(payout) && payout > 0;
    const potential_payout = has_payout_quote ? roundAmount(payout) : null;
    const potential_profit = has_payout_quote ? roundAmount(payout - suggested_stake) : null;
    if (has_payout_quote && (potential_profit ?? 0) <= 0) {
        warnings.push('The payout is not more than the stake. There is no profit at this price.');
    }
    if (
        Number.isFinite(take_profit) &&
        take_profit > 0 &&
        potential_profit !== null &&
        potential_profit < take_profit
    ) {
        warnings.push('One win does not reach the take-profit target.');
    }

    return {
        valid: true,
        errors,
        warnings,
        suggested_stake,
        risk_amount: suggested_stake,
        potential_payout,
        potential_profit,
        potential_loss: suggested_stake,
        risk_reward:
            has_payout_quote && (potential_profit ?? 0) > 0
                ? roundAmount((potential_profit as number) / suggested_stake)
                : null,
        losses_tolerated,
        account_exposure: roundAmount((suggested_stake / balance) * 100),
        has_payout_quote,
        risk_budget,
    };
};

export type TToolTab = 'bulk' | 'risk' | 'manual';

export const TOOL_TABS: Array<{ id: TToolTab; label: string; description: string }> = [
    { id: 'bulk', label: 'Bulk Trader', description: 'Prepare and review many trades, then confirm them one by one.' },
    { id: 'risk', label: 'Risk Calculator', description: 'Plan the stake, the loss limit and the payout target.' },
    { id: 'manual', label: 'Manual Trader', description: 'Get a Deriv quote and buy a single contract.' },
];
