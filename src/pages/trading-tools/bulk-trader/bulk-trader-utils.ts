import type { TContractOffer } from '../trading-api';
import type { TInstrument } from '../trading-tools-utils';

export const BULK_MAX_TRADES = 100;
export const BULK_TRADE_PRESETS = [1, 5, 10, 25] as const;
export const BULK_MAX_CONCURRENT = 20;
export const BULK_DEFAULT_CONCURRENT = 20;
export const BULK_CONCURRENT_STORAGE_KEY = 'dt_bulk_max_concurrent';

export const clampBulkConcurrency = (value: unknown): number => {
    const number = Math.trunc(Number(value));
    if (!Number.isFinite(number)) return BULK_DEFAULT_CONCURRENT;
    return Math.max(1, Math.min(BULK_MAX_CONCURRENT, number));
};

export const readStoredBulkConcurrency = (): number => {
    try {
        if (typeof window === 'undefined') return BULK_DEFAULT_CONCURRENT;
        const stored = window.localStorage.getItem(BULK_CONCURRENT_STORAGE_KEY);
        return stored === null ? BULK_DEFAULT_CONCURRENT : clampBulkConcurrency(stored);
    } catch {
        return BULK_DEFAULT_CONCURRENT;
    }
};

export const saveBulkConcurrency = (value: number): void => {
    try {
        if (typeof window !== 'undefined') {
            window.localStorage.setItem(BULK_CONCURRENT_STORAGE_KEY, String(clampBulkConcurrency(value)));
        }
    } catch {
        // Storage can be blocked. The in-memory value still works.
    }
};

export type TBulkItemStatus = 'pending' | 'quoting' | 'quoted' | 'submitting' | 'bought' | 'failed' | 'cancelled';

export type TBulkSummaryItem = {
    status: TBulkItemStatus;
    purchase?: { contract_id: number; buy_price: number };
    buy_attempts?: number;
    confirmed_at?: number;
};

export type TBulkContractStatus = {
    is_sold: boolean;
    status: string;
    payout: number;
    profit: number;
};

export type TBulkBatchSummary = {
    requested: number;
    submitted: number;
    bought: number;
    failed: number;
    cancelled: number;
    pending: number;
    settled: number;
    open: number;
    won: number;
    lost: number;
    total_stake: number;
    total_payout: number;
    total_profit: number;
};

export const summariseBulkBatch = (
    items: TBulkSummaryItem[],
    statuses: Record<number, TBulkContractStatus> = {}
): TBulkBatchSummary => {
    let total_stake = 0;
    let total_payout = 0;
    let total_profit = 0;
    let won = 0;
    let lost = 0;
    let settled = 0;
    let open = 0;
    let submitted = 0;
    items.forEach(item => {
        if (item.status === 'submitting' || (item.status === 'failed' && (item.buy_attempts ?? 0) > 0)) {
            submitted += 1;
        }
        if (item.status !== 'bought' || !item.purchase) return;
        submitted += 1;
        total_stake += Number(item.purchase.buy_price) || 0;
        const status = statuses[item.purchase.contract_id];
        if (status?.is_sold) {
            settled += 1;
            total_payout += Number(status.payout) || 0;
            total_profit += Number(status.profit) || 0;
            if (status.status === 'won') won += 1;
            else if (status.status === 'lost') lost += 1;
        } else {
            open += 1;
        }
    });
    return {
        requested: items.length,
        submitted,
        bought: items.filter(item => item.status === 'bought').length,
        failed: items.filter(item => item.status === 'failed').length,
        cancelled: items.filter(item => item.status === 'cancelled').length,
        pending: items.filter(
            item =>
                item.status === 'pending' ||
                item.status === 'quoting' ||
                item.status === 'quoted' ||
                item.status === 'submitting'
        ).length,
        settled,
        open,
        won,
        lost,
        total_stake,
        total_payout,
        total_profit,
    };
};

export const bulkConfirmationSpanMs = (items: Array<{ confirmed_at?: number }>): number | null => {
    const times = items
        .map(item => item.confirmed_at)
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
        .sort((a, b) => a - b);
    if (times.length < 2) return null;
    return times[times.length - 1] - times[0];
};

export type TBulkPredictionMode = 'none' | 'digit' | 'over' | 'under' | 'barrier';

export type TBulkContractMeta = {
    value: string;
    label: string;
    group: 'Digits' | 'Up/Down';
    prediction: TBulkPredictionMode;
    description: string;
};

/**
 * Contract types the Bulk Trader can configure. A type is shown only when
 * Deriv's contracts_for response says the selected market offers it.
 */
export const BULK_CONTRACTS: TBulkContractMeta[] = [
    {
        value: 'DIGITOVER',
        label: 'Over',
        group: 'Digits',
        prediction: 'over',
        description: 'Exit digit is higher than the barrier.',
    },
    {
        value: 'DIGITUNDER',
        label: 'Under',
        group: 'Digits',
        prediction: 'under',
        description: 'Exit digit is lower than the barrier.',
    },
    {
        value: 'DIGITEVEN',
        label: 'Even',
        group: 'Digits',
        prediction: 'none',
        description: 'Exit digit is even (0, 2, 4, 6, 8).',
    },
    {
        value: 'DIGITODD',
        label: 'Odd',
        group: 'Digits',
        prediction: 'none',
        description: 'Exit digit is odd (1, 3, 5, 7, 9).',
    },
    {
        value: 'DIGITMATCH',
        label: 'Matches',
        group: 'Digits',
        prediction: 'digit',
        description: 'Exit digit matches your digit.',
    },
    {
        value: 'DIGITDIFF',
        label: 'Differs',
        group: 'Digits',
        prediction: 'digit',
        description: 'Exit digit differs from your digit.',
    },
    {
        value: 'CALL',
        label: 'Rise',
        group: 'Up/Down',
        prediction: 'none',
        description: 'Exit spot is higher than the entry spot.',
    },
    {
        value: 'PUT',
        label: 'Fall',
        group: 'Up/Down',
        prediction: 'none',
        description: 'Exit spot is lower than the entry spot.',
    },
    {
        value: 'HIGHER',
        label: 'Higher',
        group: 'Up/Down',
        prediction: 'barrier',
        description: 'Exit spot is higher than the barrier.',
    },
    {
        value: 'LOWER',
        label: 'Lower',
        group: 'Up/Down',
        prediction: 'barrier',
        description: 'Exit spot is lower than the barrier.',
    },
];

export const getBulkContract = (value: string): TBulkContractMeta | undefined =>
    BULK_CONTRACTS.find(item => item.value === value);

export type TBulkSetup = {
    symbol: string;
    contract_type: string;
    prediction: string;
    barrier: string;
    ticks: string;
    stake_display: string;
    trades: number;
};

const tickRange = (value?: string): { min: number; max: number } | null => {
    const match = /^(\d+)t$/.exec(String(value ?? '').trim());
    return match ? { min: Number(match[1]), max: Number(match[1]) } : null;
};

/** Only offer a contract when Deriv says it exists and accepts a tick duration. */
export const offeredBulkContracts = (offers: TContractOffer[]): TBulkContractMeta[] => {
    const offered = new Set<string>();
    offers.forEach(offer => {
        const type = String(offer.contract_type || '').toUpperCase();
        if (!getBulkContract(type)) return;
        const min_tick = tickRange(offer.min_duration);
        const max_tick = tickRange(offer.max_duration);
        // Keep contracts that Deriv offers for ticks. If Deriv reports no tick
        // bounds at all, keep the type so the quote response can decide.
        if (min_tick && max_tick) {
            if (min_tick.min > 10 || max_tick.max < 1) return;
        }
        offered.add(type);
    });
    return BULK_CONTRACTS.filter(item => offered.has(item.value));
};

export const defaultPredictionFor = (contract_type: string): string => {
    const meta = getBulkContract(contract_type);
    if (!meta) return '';
    if (meta.prediction === 'over') return '2';
    if (meta.prediction === 'under') return '7';
    if (meta.prediction === 'digit') return '5';
    if (meta.prediction === 'barrier') return '+0.10';
    return '';
};

export const predictionLabel = (contract_type: string): string => {
    const meta = getBulkContract(contract_type);
    if (!meta) return 'Prediction';
    if (meta.prediction === 'over') return 'Over barrier (0–8)';
    if (meta.prediction === 'under') return 'Under barrier (1–9)';
    if (meta.prediction === 'digit') return 'Digit (0–9)';
    if (meta.prediction === 'barrier') return 'Barrier offset (for example +0.10)';
    return 'Prediction';
};

export const normalisePrediction = (contract_type: string, value: string): string => {
    const meta = getBulkContract(contract_type);
    if (!meta || meta.prediction === 'none') return '';
    if (meta.prediction === 'barrier') return value.trim() || '+0.10';
    const number = Number(value);
    if (!Number.isFinite(number)) return defaultPredictionFor(contract_type);
    const whole = Math.trunc(number);
    if (meta.prediction === 'over') return String(Math.max(0, Math.min(8, whole)));
    if (meta.prediction === 'under') return String(Math.max(1, Math.min(9, whole)));
    return String(Math.max(0, Math.min(9, whole)));
};

export const validateBulkSetup = (
    setup: TBulkSetup,
    options: {
        balance_native: number;
        native_currency: string;
        stake_native: number | null;
        is_logged_in: boolean;
        is_connected: boolean;
    }
): string[] => {
    const errors: string[] = [];
    const meta = getBulkContract(setup.contract_type);
    if (!setup.symbol) errors.push('Select a market.');
    if (!meta) errors.push('Select a supported contract type.');
    if (!Number.isInteger(setup.trades) || setup.trades < 1 || setup.trades > BULK_MAX_TRADES) {
        errors.push(`Number of trades must be from 1 to ${BULK_MAX_TRADES}.`);
    }
    const ticks = Number(setup.ticks);
    if (!Number.isInteger(ticks) || ticks < 1 || ticks > 10)
        errors.push('Number of ticks must be a whole number from 1 to 10.');
    const display_stake = Number(setup.stake_display);
    const scaled_stake = display_stake * 100;
    if (!Number.isFinite(display_stake) || display_stake <= 0) errors.push('Enter a stake greater than 0.');
    else if (Math.abs(scaled_stake - Math.round(scaled_stake)) > 1e-6)
        errors.push('Use at most 2 decimal places for the stake.');
    if (meta) {
        if (meta.prediction === 'over') {
            const n = Number(setup.prediction);
            if (!Number.isInteger(n) || n < 0 || n > 8) errors.push('Over needs a barrier from 0 to 8.');
        } else if (meta.prediction === 'under') {
            const n = Number(setup.prediction);
            if (!Number.isInteger(n) || n < 1 || n > 9) errors.push('Under needs a barrier from 1 to 9.');
        } else if (meta.prediction === 'digit') {
            const n = Number(setup.prediction);
            if (!Number.isInteger(n) || n < 0 || n > 9) errors.push('Matches and Differs need a digit from 0 to 9.');
        } else if (meta.prediction === 'barrier') {
            if (!/^[+-]\d+(\.\d+)?$/.test(setup.barrier.trim())) {
                errors.push('Higher and Lower need a barrier offset such as +0.10 or -0.10.');
            }
        }
    }
    if (options.stake_native === null) {
        errors.push('The exchange rate is not available. Wait for the rate before starting.');
    } else if (options.stake_native <= 0) {
        errors.push('The stake is too small after conversion to the account currency.');
    } else if (options.is_logged_in && (!Number.isFinite(options.balance_native) || options.balance_native <= 0)) {
        errors.push('Your Deriv account balance must be greater than 0 before trading.');
    } else if (Number.isFinite(options.balance_native) && options.balance_native > 0) {
        const total = options.stake_native * (Number.isFinite(setup.trades) ? setup.trades : 0);
        if (options.stake_native > options.balance_native) {
            errors.push(
                `One stake (${options.stake_native.toFixed(2)} ${options.native_currency}) is more than the account balance.`
            );
        } else if (total > options.balance_native + 1e-9) {
            errors.push(
                `Total exposure (${total.toFixed(2)} ${options.native_currency}) is more than the account balance (${options.balance_native.toFixed(2)} ${options.native_currency}).`
            );
        }
    }
    if (!options.is_logged_in) errors.push('Sign in to a Deriv account to trade.');
    if (!options.is_connected) errors.push('Deriv is not connected. No trade can be sent.');
    return errors;
};

export const buildBulkInstrument = (setup: TBulkSetup, stake_native: number): TInstrument => {
    const meta = getBulkContract(setup.contract_type);
    return {
        symbol: setup.symbol,
        contract_type: setup.contract_type,
        stake: String(stake_native),
        duration: String(Math.trunc(Number(setup.ticks))),
        duration_unit: 't',
        prediction: meta?.prediction === 'barrier' ? '' : setup.prediction,
        barrier: meta?.prediction === 'barrier' ? setup.barrier.trim() : undefined,
    };
};

export const BULK_STAKE_CURRENCY_NOTE =
    'Stake is entered in your display currency and converted to the Deriv account currency before quoting.';
