import {
    convertAmount,
    DISPLAY_CURRENCIES,
    DISPLAY_CURRENCY_FLAGS,
    DISPLAY_CURRENCY_KEY,
    fetchRates,
    formatDisplayAmount,
    FX_BTC_URL,
    FX_CACHE_KEY,
    FX_FALLBACK_URL,
    FX_PRIMARY_URL,
    FX_TERTIARY_URL,
    getDisplayCurrency,
    isDisplayCurrency,
    setDisplayCurrency,
} from '../display-currency';

const rates = { USD: 1, GBP: 0.78, KES: 130, EUR: 0.93, USDT: 1, BTC: 0.00002 };

const jsonResponse = (body: unknown, ok = true, status = 200) =>
    ({
        ok,
        status,
        json: async () => body,
    }) as Response;

describe('display currency preference', () => {
    beforeEach(() => window.localStorage.clear());

    it('defaults to USD', () => {
        expect(getDisplayCurrency()).toBe('USD');
    });

    it('accepts the supported codes including GBP', () => {
        expect(isDisplayCurrency('KES')).toBe(true);
        expect(isDisplayCurrency('GBP')).toBe(true);
        expect(isDisplayCurrency('EUR')).toBe(true);
        expect(isDisplayCurrency('XYZ')).toBe(false);
        expect(isDisplayCurrency(null)).toBe(false);
    });

    it('has exactly four currencies with matching flags', () => {
        expect(DISPLAY_CURRENCIES).toEqual(['USD', 'GBP', 'KES', 'EUR']);
        expect(DISPLAY_CURRENCY_FLAGS.USD).toBe('🇺🇸');
        expect(DISPLAY_CURRENCY_FLAGS.KES).toBe('🇰🇪');
        expect(DISPLAY_CURRENCY_FLAGS.EUR).toBe('🇪🇺');
        expect(DISPLAY_CURRENCY_FLAGS.GBP).toBe('🇬🇧');
        expect(isDisplayCurrency('ZAR')).toBe(false);
    });

    it('saves the choice', () => {
        setDisplayCurrency('GBP');
        expect(window.localStorage.getItem(DISPLAY_CURRENCY_KEY)).toBe('GBP');
        expect(getDisplayCurrency()).toBe('GBP');
    });

    it('ignores a broken stored value', () => {
        window.localStorage.setItem(DISPLAY_CURRENCY_KEY, 'XYZ');
        expect(getDisplayCurrency()).toBe('USD');
    });
});

describe('conversion', () => {
    it('converts between real rates', () => {
        expect(convertAmount(10, 'USD', 'GBP', rates)).toBeCloseTo(7.8);
        expect(convertAmount(10, 'USD', 'KES', rates)).toBe(1300);
        expect(convertAmount(130, 'KES', 'USD', rates)).toBeCloseTo(1);
        expect(convertAmount(10, 'USD', 'EUR', rates)).toBeCloseTo(9.3);
    });

    it('returns the same amount for the same currency', () => {
        expect(convertAmount(10, 'USD', 'USD', rates)).toBe(10);
    });

    it('returns null when a rate is missing', () => {
        expect(convertAmount(10, 'USD', 'EUR', { USD: 1 })).toBeNull();
        expect(convertAmount(10, 'USD', 'KES', null)).toBeNull();
        expect(convertAmount(Number.NaN, 'USD', 'KES', rates)).toBeNull();
    });

    it('converts from other account-native currencies into the four display currencies', () => {
        expect(convertAmount(100, 'ZAR', 'KES', { USD: 1, ZAR: 18, KES: 130 })).toBeCloseTo((100 / 18) * 130);
        expect(convertAmount(100, 'NGN', 'GBP', { USD: 1, NGN: 1500, GBP: 0.78 })).toBeCloseTo((100 / 1500) * 0.78);
    });

    it('formats the display amount with the right symbol', () => {
        expect(formatDisplayAmount(1300, 'KES')).toBe('KSh1,300.00');
        expect(formatDisplayAmount(10, 'USD')).toBe('$10.00');
        expect(formatDisplayAmount(10, 'GBP')).toBe('£10.00');
        expect(formatDisplayAmount(10, 'EUR')).toBe('€10.00');
        expect(formatDisplayAmount(Number.NaN, 'USD')).toBe('—');
    });
});

describe('live exchange rates', () => {
    const original_fetch = global.fetch;

    beforeEach(() => {
        window.localStorage.clear();
        jest.restoreAllMocks();
    });

    afterAll(() => {
        global.fetch = original_fetch;
    });

    it('uses ExchangeRate-API first and caches the rates', async () => {
        const fetch_mock = jest.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url === FX_PRIMARY_URL) {
                return jsonResponse({
                    result: 'success',
                    base_code: 'USD',
                    rates: { EUR: 0.93, GBP: 0.78, KES: 130 },
                });
            }
            if (url === FX_BTC_URL) return jsonResponse({ data: { amount: '50000' } });
            return jsonResponse({}, false, 404);
        });
        global.fetch = fetch_mock as unknown as typeof fetch;

        const first = await fetchRates();
        expect(first.per_usd.GBP).toBeCloseTo(0.78);
        expect(first.per_usd.KES).toBeCloseTo(130);
        expect(first.per_usd.BTC).toBeCloseTo(1 / 50000);
        expect(first.source).toContain('ExchangeRate-API');
        expect(fetch_mock).toHaveBeenCalledWith(FX_PRIMARY_URL, expect.any(Object));

        const second = await fetchRates();
        expect(second.per_usd).toEqual(first.per_usd);
        expect(fetch_mock).toHaveBeenCalledTimes(2);
        expect(window.localStorage.getItem(FX_CACHE_KEY)).toContain('GBP');
    });

    it('falls back to Frankfurter when the primary endpoint fails', async () => {
        const fetch_mock = jest.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url === FX_PRIMARY_URL) return jsonResponse({}, false, 500);
            if (url === FX_FALLBACK_URL) {
                return jsonResponse({ base: 'USD', rates: { EUR: 0.93, GBP: 0.78, KES: 130 } });
            }
            if (url === FX_BTC_URL) return jsonResponse({ data: { amount: '50000' } });
            return jsonResponse({}, false, 404);
        });
        global.fetch = fetch_mock as unknown as typeof fetch;

        const result = await fetchRates();
        expect(result.per_usd.EUR).toBeCloseTo(0.93);
        expect(result.per_usd.GBP).toBeCloseTo(0.78);
        expect(result.source).toContain('Frankfurter');
        const urls = fetch_mock.mock.calls.map(call => String(call[0]));
        expect(urls).toContain(FX_PRIMARY_URL);
        expect(urls).toContain(FX_FALLBACK_URL);
    });

    it('falls back to Currency-API when both fiat providers fail', async () => {
        const fetch_mock = jest.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url === FX_PRIMARY_URL) return jsonResponse({}, false, 500);
            if (url === FX_FALLBACK_URL) return jsonResponse({}, false, 503);
            if (url === FX_TERTIARY_URL) {
                return jsonResponse({ usd: { eur: 0.93, gbp: 0.78, kes: 130, zar: 18.2 } });
            }
            if (url === FX_BTC_URL) return jsonResponse({ data: { amount: '50000' } });
            return jsonResponse({}, false, 404);
        });
        global.fetch = fetch_mock as unknown as typeof fetch;

        const result = await fetchRates();
        expect(result.per_usd.KES).toBeCloseTo(130);
        expect(result.per_usd.EUR).toBeCloseTo(0.93);
        expect(result.source).toContain('Currency-API');
    });

    it('returns a clearly marked cached rate when all providers fail', async () => {
        window.localStorage.setItem(
            FX_CACHE_KEY,
            JSON.stringify({
                per_usd: { USD: 1, USDT: 1, EUR: 0.93, GBP: 0.78, KES: 130 },
                updated_at: Date.now() - 24 * 60 * 60 * 1000,
                source: 'ExchangeRate-API and Coinbase',
            })
        );
        const fetch_mock = jest.fn(async () => jsonResponse({}, false, 503));
        global.fetch = fetch_mock as unknown as typeof fetch;

        const result = await fetchRates();
        expect(result.per_usd.GBP).toBeCloseTo(0.78);
        expect(result.cached).toBe(true);
        expect(result.source).toContain('Cached rate');
    });

    it('uses public rates when Deriv rejects the legacy exchange_rates request', async () => {
        const fetch_mock = jest.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url === FX_PRIMARY_URL) {
                return jsonResponse({
                    result: 'success',
                    base_code: 'USD',
                    rates: { EUR: 0.93, GBP: 0.78, KES: 130 },
                });
            }
            return jsonResponse({ data: { amount: '50000' } });
        });
        global.fetch = fetch_mock as unknown as typeof fetch;

        const deriv_api = {
            send: jest.fn(async () => ({
                msg_type: 'error',
                error: { code: 'UnknownMethod', message: 'no recognized method in request' },
            })),
        };

        const result = await fetchRates({ api: deriv_api });
        expect(result.per_usd.GBP).toBeCloseTo(0.78);
        expect(result.source).not.toBe('Deriv');
        expect(fetch_mock).toHaveBeenCalledWith(FX_PRIMARY_URL, expect.any(Object));
    });
});
