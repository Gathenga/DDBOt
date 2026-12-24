/**
 * K-FORCE strict contract-type filter.
 *
 * A Bot Builder purchase block only says which contract type the strategy
 * wants. K-FORCE never buys on that alone. It checks that the signal contract
 * type equals the selected contract type, and it confirms the observed last
 * digit against that contract type's own rule.
 *
 *   EVEN  -> only 0, 2, 4, 6, 8      (odd digits are skipped completely)
 *   ODD   -> only 1, 3, 5, 7, 9
 *   OVER n  -> digit > n
 *   UNDER n -> digit < n
 *   MATCH n -> digit === n
 *   DIFF n  -> digit !== n
 */
import {
    KFORCE_BARRIER_CONTRACTS,
    KFORCE_CONTRACT_LABELS,
    KFORCE_DIGIT_CONTRACT_TYPES,
    type TKforceDigitContractType,
} from './kforce-types';

export const normaliseContractType = (value: unknown): string => String(value ?? '').trim().toUpperCase();

export const isSupportedDigitContract = (value: unknown): value is TKforceDigitContractType =>
    KFORCE_DIGIT_CONTRACT_TYPES.includes(normaliseContractType(value) as TKforceDigitContractType);

export const contractNeedsBarrier = (contract_type: unknown): boolean =>
    KFORCE_BARRIER_CONTRACTS.has(normaliseContractType(contract_type));

/**
 * The Bot Builder stores pip size as a decimal count (2 for 0.01, 4 for
 * 0.0001). Some helpers return the place value instead. Both are accepted.
 */
export const normalisePipDecimals = (raw: unknown): number => {
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) return 2;
    if (value === 0) return 0;
    if (value >= 1) return Math.max(0, Math.min(8, Math.round(value)));
    return Math.max(0, Math.min(8, Math.round(-Math.log10(value))));
};

/**
 * Last digit of a quote with the same rounding rule the Bot Builder uses
 * (`getLastDigit(tick.toFixed(pipSize))`). pip_decimals is a decimal count
 * (for example 2 for 0.01 and 4 for 0.0001).
 */
export const extractLastDigit = (quote: number, pip_decimals: number): number => {
    const decimals = Math.max(0, Math.min(8, Math.round(Number(pip_decimals) || 0)));
    const text = Number(quote).toFixed(decimals);
    const last = text.replace('-', '').replace('.', '').slice(-1);
    return Number(last);
};

export const contractDisplayLabel = (contract_type: unknown, barrier: number | null = null): string => {
    const type = normaliseContractType(contract_type) as TKforceDigitContractType;
    const label = KFORCE_CONTRACT_LABELS[type] ?? type;
    return contractNeedsBarrier(type) && barrier !== null && Number.isFinite(barrier) ? `${label} ${barrier}` : label;
};

/** Does this digit confirm the contract type's own rule? */
export const digitConfirmsContract = (
    contract_type: unknown,
    digit: number,
    barrier: number | null = null
): boolean => {
    if (!isSupportedDigitContract(contract_type)) return false;
    if (!Number.isInteger(digit) || digit < 0 || digit > 9) return false;
    const type = normaliseContractType(contract_type) as TKforceDigitContractType;
    const needs_barrier = contractNeedsBarrier(type);
    // `Number(null)` is 0, so a missing barrier must be checked before conversion.
    const raw_point = needs_barrier ? barrier : null;
    const point = raw_point === null || raw_point === undefined || (raw_point as unknown) === '' ? null : Number(raw_point);
    if (needs_barrier && (point === null || !Number.isInteger(point) || point < 0 || point > 9)) return false;
    switch (type) {
        case 'DIGITEVEN':
            return digit % 2 === 0;
        case 'DIGITODD':
            return digit % 2 === 1;
        case 'DIGITOVER':
            return digit > (point as number);
        case 'DIGITUNDER':
            return digit < (point as number);
        case 'DIGITMATCH':
            return digit === point;
        case 'DIGITDIFF':
            return digit !== point;
        default:
            return false;
    }
};

export type TKforceFilterResult =
    | { eligible: true; reason: string; reason_code: 'digit_confirmed' }
    | { eligible: false; reason: string; reason_code: string };

/**
 * Confirm one Bot Builder signal against the selected contract type and the
 * digit of the signal tick.
 */
export const evaluateKforceSignal = (input: {
    selected_contract_type: string;
    signal_contract_type: string;
    digit: number | null;
    barrier: number | null;
}): TKforceFilterResult => {
    const selected = normaliseContractType(input.selected_contract_type);
    const signal_type = normaliseContractType(input.signal_contract_type);

    if (!selected) {
        return {
            eligible: false,
            reason_code: 'no_selected_contract',
            reason: 'No contract type is selected in K-FORCE. The signal was skipped.',
        };
    }
    if (!isSupportedDigitContract(selected)) {
        return {
            eligible: false,
            reason_code: 'unsupported_selected_contract',
            reason: `K-FORCE has no digit confirmation rule for ${selected}. The signal was skipped.`,
        };
    }
    if (signal_type !== selected) {
        return {
            eligible: false,
            reason_code: 'contract_mismatch',
            reason: `Contract filter: the Bot Builder signal is ${signal_type || 'empty'}, but the selected contract is ${selected}. Skipped.`,
        };
    }
    if (contractNeedsBarrier(selected)) {
        const point = input.barrier === null || input.barrier === undefined ? NaN : Number(input.barrier);
        if (!Number.isInteger(point) || point < 0 || point > 9) {
            return {
                eligible: false,
                reason_code: 'barrier_missing',
                reason: `The selected contract ${selected} needs an integer barrier from the Bot Builder trade options. The signal was skipped.`,
            };
        }
    }
    if (input.digit === null || input.digit === undefined || !Number.isInteger(input.digit)) {
        return {
            eligible: false,
            reason_code: 'digit_unavailable',
            reason: 'The last digit of the signal tick is not available. K-FORCE will not buy without digit confirmation.',
        };
    }
    const label = contractDisplayLabel(selected, input.barrier);
    if (!digitConfirmsContract(selected, input.digit, input.barrier)) {
        return {
            eligible: false,
            reason_code: 'digit_mismatch',
            reason: `Digit ${input.digit} does not confirm ${label}. This signal is skipped.`,
        };
    }
    return {
        eligible: true,
        reason_code: 'digit_confirmed',
        reason: `Digit ${input.digit} confirms ${label}.`,
    };
};
