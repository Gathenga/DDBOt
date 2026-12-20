import {
    convertAmount,
    convertDisplayToNativeAmount,
    DISPLAY_CURRENCIES,
    DISPLAY_CURRENCY_FLAGS,
    DISPLAY_CURRENCY_KEY,
    fetchRates,
    formatDisplayAmount,
    FX_BTC_URL,
    FX_CACHE_KEY,
    FX_CACHE_VERSION,
    FX_FALLBACK_URL,
    FX_PRIMARY_URL,
    FX_TERTIARY_URL,
    getDisplayCurrency,
    isDisplayCurrency,
    setDisplayCurrency,
} from '../display-currency';

const rates = { USD: 1, GBP: 0.78, KES: 130, EUR: 0.93, BTC: 0.00002 };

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

    it('accepts only Cash (KES), USD, GBP and EUR', () => {
        expect(isDisplayCurrency('KES')).toBe(true);
        expect(isDisplayCurrency('USD')).toBe(true);
        expect(isDisplayCurrency('GBP')).toBe(true);
        expect(isDisplayCurrency('EUR')).toBe(true);
        expect(isDisplayCurrency('USDT')).toBe(false);
        expect(isDisplayCurrency('XYZ')).toBe(false);
        expect(isDisplayCurrency(null)).toBe(false);
    });

    it('has four currencies with matching flags and no USDT option', () => {
        expect(DISPLAY_CURRENCIES).toEqual(['KES', 'USD', 'GBP', 'EUR']);
        expect(DISPLAY_CURRENCY_FLAGS.USD).toBe('🇺🇸');
        expect(DISPLAY_CURRENCY_FLAGS.KES).toBe('🇰🇪');
        expect(DISPLAY_CURRENCY_FLAGS.EUR).toBe('🇪🇺');
        expect(DISPLAY_CURRENCY_FLAGS.GBP).toBe('🇬🇧');
        expect(Object.prototype.hasOwnProperty.call(DISPLAY_CURRENCY_FLAGS, 'USDT')).toBe(false);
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
        expect(convertAmount(10, 'KES', 'KES', rates)).toBe(10);
    });

    it('returns null when a rate is missing, including USDT', () => {
        expect(convertAmount(10, 'USD', 'EUR', { USD: 1 })).toBeNull();
        expect(convertAmount(10, 'USD', 'KES', null)).toBeNull();
        expect(convertAmount(Number.NaN, 'USD', 'KES', rates)).toBeNull();
        expect(convertAmount(10, 'USD', 'USDT' as never, rates)).toBeNull();
    });

    it('converts from other account-native currencies into the supported currencies', () => {
        expect(convertAmount(100, 'ZAR', 'KES', { USD: 1, ZAR: 18, KES: 130 })).toBeCloseTo((100 / 18) * 130);
        expect(convertAmount(100, 'NGN', 'GBP', { USD: 1, NGN: 1500, GBP: 0.78 })).toBeCloseTo((100 / 1500) * 0.78);
    });

    it('converts a display stake into the account currency and never converts twice', () => {
        // KES 1,300 displayed on a USD account becomes a USD 10 stake.
        expect(convertDisplayToNativeAmount(1300, 'KES', 'USD', rates)).toBeCloseTo(10);
        expect(convertDisplayToNativeAmount(10, 'USD', 'USD', rates)).toBe(10);
        expect(convertDisplayToNativeAmount(100, 'KES', 'USD', null)).toBeNull();
        // A USD amount already in the account currency is unchanged.
        expect(convertDisplayToNativeAmount(25.555, 'USD', 'USD', rates)).toBe(25.56);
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

    it('uses ExchangeRate-API first and caches the rates without any USDT request', async () => {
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
        expect(first.per_usd.USDT).toBeUndefined();
        expect(first.per_usd.BTC).toBeCloseTo(1 / 50000);
        expect(first.source).toContain('ExchangeRate-API');
        expect(fetch_mock).toHaveBeenCalledWith(FX_PRIMARY_URL, expect.any(Object));
        const urls = fetch_mock.mock.calls.map(call => String(call[0]));
        expect(urls.some(url => /usdt|kraken/i.test(url))).toBe(false);

        const second = await fetchRates();
        expect(second.per_usd).toEqual(first.per_usd);
        expect(fetch_mock).toHaveBeenCalledTimes(2);
        expect(window.localStorage.getItem(FX_CACHE_KEY)).toContain('GBP');
        expect(JSON.parse(window.localStorage.getItem(FX_CACHE_KEY) ?? '{}').version).toBe(FX_CACHE_VERSION);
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
                version: FX_CACHE_VERSION,
                per_usd: { USD: 1, EUR: 0.93, GBP: 0.78, KES: 130 },
                updated_at: Date.now() - 24 * 60 * 60 * 1000,
                source: 'ExchangeRate-API',
            })
        );
        const fetch_mock = jest.fn(async () => jsonResponse({}, false, 503));
        global.fetch = fetch_mock as unknown as typeof fetch;

        const result = await fetchRates();
        expect(result.per_usd.GBP).toBeCloseTo(0.78);
        expect(result.per_usd.USDT).toBeUndefined();
        expect(result.cached).toBe(true);
        expect(result.source).toContain('Cached rate');
    });

    it('ignores an old cache from a build that stored USDT', async () => {
        window.localStorage.setItem(
            FX_CACHE_KEY,
            JSON.stringify({
                version: 2,
                per_usd: { USD: 1, USDT: 1, EUR: 0.93, GBP: 0.78, KES: 130 },
                updated_at: Date.now(),
                source: 'ExchangeRate-API and Coinbase',
            })
        );
        global.fetch = jest.fn(async () => jsonResponse({}, false, 503)) as unknown as typeof fetch;

        await expect(fetchRates()).rejects.toThrow('The exchange-rate services did not answer.');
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
