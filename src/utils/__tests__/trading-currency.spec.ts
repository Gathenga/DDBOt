import {
    convertStake,
    convertWorkspaceStakes,
    createStake,
    getPreserveStakeValue,
    setPreserveStakeValue,
} from '../stake-currency';
import {
    currencyLabel,
    findAccountForCurrency,
    isTradingCurrency,
    type TAuthorizedAccount,
    TRADING_CURRENCIES,
} from '../trading-currency';
import { getDisplayCurrency, setDisplayCurrency } from '../display-currency';

jest.mock('@/external/bot-skeleton', () => ({
    api_base: { init: jest.fn(async () => undefined) },
}));

const accounts: TAuthorizedAccount[] = [
    { loginid: 'VRTC1', currency: 'USD', is_virtual: true, balance: 10000, status: 'active' },
    { loginid: 'VRTC2', currency: 'KES', is_virtual: true, balance: 5000, status: 'active' },
    { loginid: 'CR1', currency: 'KES', is_virtual: false, balance: 20, status: 'active' },
    { loginid: 'CR2', currency: 'EUR', is_virtual: false, balance: 50, status: 'disabled' },
];

describe('trading currency options', () => {
    it('supports only Cash (KES), USD, GBP and EUR', () => {
        expect(TRADING_CURRENCIES).toEqual(['KES', 'USD', 'GBP', 'EUR']);
        expect(isTradingCurrency('KES')).toBe(true);
        expect(isTradingCurrency('USDT')).toBe(false);
        expect(isTradingCurrency('AUD')).toBe(false);
        expect(currencyLabel('KES')).toBe('Cash (KES)');
        expect(currencyLabel('GBP')).toBe('GBP');
    });

    it('finds the authorized account for a currency and prefers the current account type', () => {
        expect(findAccountForCurrency(accounts, 'KES', true)?.loginid).toBe('VRTC2');
        expect(findAccountForCurrency(accounts, 'KES', false)?.loginid).toBe('CR1');
        expect(findAccountForCurrency(accounts, 'USD', true)?.loginid).toBe('VRTC1');
        expect(findAccountForCurrency(accounts, 'GBP', true)).toBeNull();
        // A disabled account is not offered.
        expect(findAccountForCurrency(accounts, 'EUR', false)).toBeNull();
    });
});

describe('display currency is separate from the Deriv account', () => {
    it('changes the display currency without touching any Deriv account', () => {
        window.localStorage.clear();
        const before = window.localStorage.getItem('active_loginid');
        setDisplayCurrency('KES');
        expect(getDisplayCurrency()).toBe('KES');
        expect(window.localStorage.getItem('active_loginid')).toBe(before);
        expect(findAccountForCurrency(accounts, 'KES', true)?.loginid).toBe('VRTC2');
    });
});

describe('stake currency identity', () => {
    const rates = { USD: 1, KES: 130, EUR: 0.93, GBP: 0.78 };

    it('converts a USD stake to KES and never converts it twice', () => {
        const usd = createStake(10, 'USD');
        const kes = convertStake(usd, 'KES', rates);
        expect(kes).toEqual({ amount: 1300, currency: 'KES', source_amount: 10, source_currency: 'USD' });
        // An amount already tagged KES is returned unchanged.
        expect(convertStake(kes as never, 'KES', rates)).toEqual(kes);
    });

    it('returns null when the rate is missing and keeps the source tag', () => {
        expect(convertStake(createStake(10, 'USD'), 'KES', { USD: 1 })).toBeNull();
    });

    it('stores the preserve-stake preference', () => {
        window.localStorage.clear();
        expect(getPreserveStakeValue()).toBe(true);
        setPreserveStakeValue(false);
        expect(getPreserveStakeValue()).toBe(false);
        expect(window.localStorage.getItem('davies-preserve-stake-value')).toBe('false');
    });
});

describe('workspace stake conversion', () => {
    const rates = { USD: 1, KES: 130, EUR: 0.93, GBP: 0.78 };
    const original_blockly = (window as unknown as { Blockly?: unknown }).Blockly;

    afterEach(() => {
        (window as unknown as { Blockly?: unknown }).Blockly = original_blockly;
    });

    it('converts literal stake and risk amounts and the currency labels', () => {
        const make_number = (initial: number) => {
            const holder = {
                value: initial,
                type: 'math_number',
                getFieldValue: (name: string) => (name === 'NUM' ? String(holder.value) : ''),
                setFieldValue: (next: string) => {
                    holder.value = Number(next);
                },
            };
            return holder;
        };

        const amount_shadow = make_number(10);
        const stop_loss_shadow = make_number(5);
        const formula = { type: 'variables_get', getFieldValue: () => 'x' };
        const labels: string[] = [];
        const blocks = [
            {
                type: 'trade_definition_tradeoptions',
                getInput: (name: string) =>
                    name === 'AMOUNT' ? { connection: { targetBlock: () => amount_shadow } } : null,
                getField: (name: string) =>
                    name === 'CURRENCY_LIST' ? { setValue: (v: string) => labels.push(v) } : null,
                getFieldValue: () => '',
            },
            {
                type: 'multiplier_stop_loss',
                getInput: (name: string) =>
                    name === 'AMOUNT' ? { connection: { targetBlock: () => stop_loss_shadow } } : null,
                getField: (name: string) =>
                    name === 'CURRENCY_LIST' ? { setValue: (v: string) => labels.push(v) } : null,
                getFieldValue: () => '',
            },
            {
                type: 'trade_definition_tradeoptions',
                getInput: (name: string) => (name === 'AMOUNT' ? { connection: { targetBlock: () => formula } } : null),
                getField: () => null,
                getFieldValue: () => '',
            },
        ];
        (window as unknown as { Blockly?: unknown }).Blockly = {
            getMainWorkspace: () => ({ getAllBlocks: () => blocks }),
        };

        const result = convertWorkspaceStakes('USD', 'KES', rates);
        expect(result.error).toBeUndefined();
        expect(result.converted).toBe(2);
        expect(result.skipped).toHaveLength(1);
        expect(amount_shadow.value).toBe(1300);
        expect(stop_loss_shadow.value).toBe(650);
        expect(labels).toEqual(['KES', 'KES']);
    });

    it('does nothing when the currency is unchanged or the rate is missing', () => {
        expect(convertWorkspaceStakes('KES', 'KES', rates)).toEqual({ converted: 0, skipped: [] });
        const missing = convertWorkspaceStakes('USD', 'KES', { USD: 1 });
        expect(missing.converted).toBe(0);
        expect(missing.error).toContain('rate is not available');
    });
});
