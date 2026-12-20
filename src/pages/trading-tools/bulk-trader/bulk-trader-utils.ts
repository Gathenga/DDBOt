import type { TContractOffer } from '../trading-api';
import type { TInstrument } from '../trading-tools-utils';

export const BULK_MAX_TRADES = 100;
export const BULK_TRADE_PRESETS = [1, 5, 10, 25] as const;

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
    if (!Number.isFinite(display_stake) || display_stake <= 0) errors.push('Enter a stake greater than 0.');
    else if (Math.round(display_stake * 100) !== display_stake * 100)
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
