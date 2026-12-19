/**
 * Stake currency identity and safe conversion.
 *
 * Every stake carries its currency code. Conversion only runs when the source
 * and target currencies differ, so a KES stake is never converted to KES again.
 * The bot engine always sends the active Deriv account currency; this module
 * converts the visible stake and risk amounts in the Bot Builder only when the
 * user chooses to keep the same value across a currency switch.
 */
import { convertAmount } from './display-currency';

export const PRESERVE_STAKE_KEY = 'davies-preserve-stake-value';

export type TStakeValue = {
    amount: number;
    currency: string;
    /** Where this amount came from, for audit messages. */
    source_amount?: number;
    source_currency?: string;
};

const STAKE_DECIMALS = 2;

const roundStake = (value: number): number => {
    if (!Number.isFinite(value)) return 0;
    const factor = 10 ** STAKE_DECIMALS;
    return Math.round((value + Number.EPSILON) * factor) / factor;
};

export const createStake = (amount: number, currency: string): TStakeValue => ({
    amount: roundStake(amount),
    currency: String(currency || '').toUpperCase(),
});

/**
 * Convert a tagged stake to a target currency. Returns null when a rate is
 * missing. A stake already in the target currency is returned unchanged.
 */
export const convertStake = (
    stake: TStakeValue,
    to_currency: string,
    per_usd: Record<string, number> | null
): TStakeValue | null => {
    const to = String(to_currency || '').toUpperCase();
    const from = String(stake.currency || '').toUpperCase();
    if (!from || !to) return null;
    if (from === to) return stake;
    const converted = convertAmount(stake.amount, from, to, per_usd);
    if (converted === null || !Number.isFinite(converted)) return null;
    return {
        amount: roundStake(converted),
        currency: to,
        source_amount: stake.amount,
        source_currency: from,
    };
};

export const getPreserveStakeValue = (): boolean => {
    try {
        const stored = window.localStorage.getItem(PRESERVE_STAKE_KEY);
        if (stored === null) return true;
        return stored !== 'false';
    } catch {
        return true;
    }
};

export const setPreserveStakeValue = (value: boolean): void => {
    try {
        window.localStorage.setItem(PRESERVE_STAKE_KEY, value ? 'true' : 'false');
    } catch {
        // The choice then lasts this session only.
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('davies:preserve-stake-value', { detail: value }));
    }
};

const MONEY_BLOCK_TYPES = new Set([
    'trade_definition_tradeoptions',
    'trade_definition_multiplier',
    'trade_definition_accumulator',
    'multiplier_take_profit',
    'multiplier_stop_loss',
    'accumulator_take_profit',
]);

// Variable names that hold money values in the Quick Strategy templates.
const MONEY_VARIABLE_PATTERN = /(stake|loss|profit|threshold|target|takeprofit|stoploss)/i;

type TBlockLike = {
    type: string;
    getInput: (name: string) => {
        connection?: { targetBlock: () => TBlockLike | null };
    } | null;
    getField?: (name: string) => { setValue?: (value: string) => void } | null;
    getFieldValue?: (name: string) => string;
    setFieldValue?: (value: string, name: string) => void;
    isDescendantOf?: (type: string) => boolean;
    __davies_stake_currency?: string;
};

export type TWorkspaceConversionResult = {
    converted: number;
    skipped: string[];
    error?: string;
};

/**
 * Convert the visible stake and risk amounts in the current workspace from one
 * account currency to another. Runs only on an explicit account switch.
 * Formula-based values (for example a martingale size multiplier) are left
 * unchanged; the conversion result lists any money input it could not convert.
 */
export const convertWorkspaceStakes = (
    from_currency: string,
    to_currency: string,
    per_usd: Record<string, number> | null
): TWorkspaceConversionResult => {
    const from = String(from_currency || '').toUpperCase();
    const to = String(to_currency || '').toUpperCase();
    const result: TWorkspaceConversionResult = { converted: 0, skipped: [] };
    if (!from || !to || from === to) return result;

    if (convertAmount(1, from, to, per_usd) === null) {
        result.error = `The ${from} to ${to} rate is not available. Stake values were not converted.`;
        return result;
    }

    type TBlocklyGlobal = {
        getMainWorkspace?: () => { getAllBlocks?: (nested: boolean) => unknown[] };
        derivWorkspace?: { getAllBlocks?: (nested: boolean) => unknown[] };
    };
    const blockly =
        typeof window !== 'undefined' ? (window as unknown as { Blockly?: TBlocklyGlobal }).Blockly : undefined;
    const workspace = blockly?.getMainWorkspace?.() ?? blockly?.derivWorkspace;
    if (!workspace?.getAllBlocks) return result;

    const blocks = workspace.getAllBlocks(false) as TBlockLike[];

    const convert_input = (block: TBlockLike, input_name: string, label: string) => {
        const input = block.getInput?.(input_name);
        const target = input?.connection?.targetBlock?.();
        if (!target || !['math_number', 'math_number_positive'].includes(target.type)) {
            if (target) result.skipped.push(label);
            return;
        }
        if (block.__davies_stake_currency === to || target.__davies_stake_currency === to) return;
        const raw = Number(target.getFieldValue?.('NUM'));
        if (!Number.isFinite(raw) || raw <= 0) return; // 0 turns a risk limit off.
        const converted = convertAmount(raw, from, to, per_usd);
        if (converted === null || !Number.isFinite(converted)) {
            result.skipped.push(label);
            return;
        }
        const next = roundStake(converted);
        try {
            target.setFieldValue?.(String(next), 'NUM');
            block.__davies_stake_currency = to;
            target.__davies_stake_currency = to;
            result.converted += 1;
        } catch {
            result.skipped.push(label);
        }
    };

    blocks.forEach(block => {
        if (!block || typeof block.type !== 'string') return;
        if (MONEY_BLOCK_TYPES.has(block.type) && block.getInput?.('AMOUNT')) {
            convert_input(block, 'AMOUNT', `${block.type} stake`);
        } else if (block.type === 'variables_set') {
            const variable_name = String(block.getFieldValue?.('VAR') || '');
            if (MONEY_VARIABLE_PATTERN.test(variable_name)) {
                convert_input(block, 'VALUE', `variable ${variable_name}`);
            }
        }
    });

    // Every stake and risk label now shows the real active account currency.
    blocks.forEach(block => {
        const field = block.getField?.('CURRENCY_LIST');
        if (field?.setValue) field.setValue(to);
    });

    return result;
};
