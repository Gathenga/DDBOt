import {
    convertAmount,
    DISPLAY_CURRENCY_KEY,
    formatDisplayAmount,
    getDisplayCurrency,
    isDisplayCurrency,
    setDisplayCurrency,
} from '../display-currency';

const rates = { USD: 1, KES: 130, EUR: 0.9, USDT: 1, BTC: 0.00002 };

describe('display currency preference', () => {
    beforeEach(() => window.localStorage.clear());

    it('defaults to USD', () => {
        expect(getDisplayCurrency()).toBe('USD');
    });

    it('accepts only the five supported codes', () => {
        expect(isDisplayCurrency('KES')).toBe(true);
        expect(isDisplayCurrency('GBP')).toBe(false);
        expect(isDisplayCurrency(null)).toBe(false);
    });

    it('saves the choice', () => {
        setDisplayCurrency('KES');
        expect(window.localStorage.getItem(DISPLAY_CURRENCY_KEY)).toBe('KES');
        expect(getDisplayCurrency()).toBe('KES');
    });

    it('ignores a broken stored value', () => {
        window.localStorage.setItem(DISPLAY_CURRENCY_KEY, 'XYZ');
        expect(getDisplayCurrency()).toBe('USD');
    });
});

describe('conversion', () => {
    it('converts between real rates', () => {
        expect(convertAmount(10, 'USD', 'KES', rates)).toBe(1300);
        expect(convertAmount(130, 'KES', 'USD', rates)).toBeCloseTo(1);
        expect(convertAmount(10, 'USD', 'EUR', rates)).toBeCloseTo(9);
    });

    it('returns the same amount for the same currency', () => {
        expect(convertAmount(10, 'USD', 'USD', rates)).toBe(10);
    });

    it('returns null when a rate is missing', () => {
        expect(convertAmount(10, 'USD', 'BTC', { USD: 1 })).toBeNull();
        expect(convertAmount(10, 'USD', 'KES', null)).toBeNull();
        expect(convertAmount(Number.NaN, 'USD', 'KES', rates)).toBeNull();
    });

    it('formats the display amount', () => {
        expect(formatDisplayAmount(1300, 'KES')).toContain('1,300');
        expect(formatDisplayAmount(Number.NaN, 'USD')).toBe('—');
    });
});
