import React from 'react';

/**
 * Display-currency conversion for information only.
 * It never changes the Deriv account balance, a stake or a payout.
 *
 * The Options API answers the legacy `exchange_rates` request with
 * UnknownMethod, and the wallet exchange-rate route needs the payment scope.
 * This module therefore falls back to public USD rate services:
 * 1. https://open.er-api.com/v6/latest/USD
 * 2. https://api.frankfurter.dev/v1/latest?base=USD
 * 3. https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json
 * The BTC rate comes from the Coinbase spot price. No crypto rate is
 * hardcoded. When every provider fails, a clearly marked cached rate is
 * returned. The converters know only the four supported currencies:
 * Cash (KES), USD, GBP and EUR.
 */

export type TDisplayCurrency = 'USD' | 'KES' | 'EUR' | 'GBP';

export const DISPLAY_CURRENCIES: TDisplayCurrency[] = ['KES', 'USD', 'GBP', 'EUR'];

export const DISPLAY_CURRENCY_SYMBOLS: Record<TDisplayCurrency, string> = {
    USD: '$',
    KES: 'KSh',
    EUR: '€',
    GBP: '£',
};

export const DISPLAY_CURRENCY_FLAGS: Record<TDisplayCurrency, string> = {
    USD: '🇺🇸',
    KES: '🇰🇪',
    EUR: '🇪🇺',
    GBP: '🇬🇧',
};

export const DISPLAY_CURRENCY_NAMES: Record<TDisplayCurrency, string> = {
    USD: 'US Dollar',
    KES: 'Kenyan Shilling',
    EUR: 'Euro',
    GBP: 'British Pound',
};

/** Short labels used by the currency selector. KES is shown as Cash (KES). */
export const DISPLAY_CURRENCY_LABELS: Record<TDisplayCurrency, string> = {
    KES: 'Cash (KES)',
    USD: 'USD',
    GBP: 'GBP',
    EUR: 'EUR',
};

export const DISPLAY_CURRENCY_KEY = 'davies-display-currency';
export const DISPLAY_CURRENCY_EVENT = 'davies:display-currency';
export const FX_CACHE_KEY = 'davies-fx-rates';
export const FX_CACHE_VERSION = 3;
export const FX_RATES_EVENT = 'davies:fx-rates';
export const FX_PRIMARY_URL = 'https://open.er-api.com/v6/latest/USD';
export const FX_FALLBACK_URL = 'https://api.frankfurter.dev/v1/latest?base=USD';
export const FX_TERTIARY_URL = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json';
export const FX_BTC_URL = 'https://api.coinbase.com/v2/prices/BTC-USD/spot';
const REQUIRED_FIAT_RATES = ['GBP', 'KES', 'EUR'];
const FX_CACHE_TTL_MS = 15 * 60 * 1000;
const FX_REQUEST_TIMEOUT_MS = 7000;
const DERIV_RATE_TIMEOUT_MS = 2500;

export type TRates = {
    per_usd: Record<string, number>;
    updated_at: number | null;
    source: string;
    cached?: boolean;
};

type TRatesCache = {
    version?: number;
    per_usd?: Record<string, number>;
    updated_at?: number;
    source?: string;
};

type TApiLike = {
    send?: (request: Record<string, unknown>) => Promise<unknown> | unknown;
};

type TFetch = typeof fetch;

export const isDisplayCurrency = (value: unknown): value is TDisplayCurrency =>
    typeof value === 'string' && (DISPLAY_CURRENCIES as string[]).includes(value);

export const getDisplayCurrency = (): TDisplayCurrency => {
    try {
        const stored = window.localStorage.getItem(DISPLAY_CURRENCY_KEY);
        if (isDisplayCurrency(stored)) return stored;
        // Drop a saved value from an older build (for example USDT).
        if (stored) window.localStorage.removeItem(DISPLAY_CURRENCY_KEY);
        return 'USD';
    } catch {
        return 'USD';
    }
};

export const setDisplayCurrency = (currency: TDisplayCurrency): void => {
    try {
        window.localStorage.setItem(DISPLAY_CURRENCY_KEY, currency);
    } catch {
        // The choice then lasts this session only.
    }
    window.dispatchEvent(new CustomEvent(DISPLAY_CURRENCY_EVENT, { detail: currency }));
};

const readStoredRates = (): TRatesCache | null => {
    try {
        const parsed = JSON.parse(window.localStorage.getItem(FX_CACHE_KEY) ?? 'null') as TRatesCache | null;
        if (!parsed || parsed.version !== FX_CACHE_VERSION) return null;
        if (typeof parsed.updated_at !== 'number' || typeof parsed.per_usd !== 'object' || !parsed.per_usd) return null;
        if (
            !REQUIRED_FIAT_RATES.every(
                code => typeof parsed.per_usd?.[code] === 'number' && Number(parsed.per_usd[code]) > 0
            )
        ) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
};

const readCachedRates = (allow_stale = false): TRates | null => {
    const parsed = readStoredRates();
    if (!parsed || typeof parsed.updated_at !== 'number') return null;
    const is_stale = Date.now() - parsed.updated_at > FX_CACHE_TTL_MS;
    if (is_stale && !allow_stale) return null;
    return {
        per_usd: parsed.per_usd as Record<string, number>,
        updated_at: parsed.updated_at,
        source: parsed.source || 'ExchangeRate-API, Frankfurter and Coinbase',
        // Fresh cache entries are recent live rates. Only stale rates are labelled cached.
        cached: is_stale,
    };
};

export const getCachedRates = (): TRates | null => readCachedRates();
export const getAnyCachedRates = (): TRates | null => readCachedRates(true);

const extractRates = (body: unknown): Record<string, number> | null => {
    if (!body || typeof body !== 'object') return null;
    const record = body as {
        result?: unknown;
        base?: unknown;
        base_code?: unknown;
        rates?: unknown;
    };
    if (record.result !== undefined && record.result !== 'success') return null;
    const base = String(record.base_code ?? record.base ?? 'USD').toUpperCase();
    if (base !== 'USD') return null;
    if (!record.rates || typeof record.rates !== 'object') return null;

    const values: Record<string, number> = {};
    Object.entries(record.rates as Record<string, unknown>).forEach(([code, value]) => {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) values[code.toUpperCase()] = value;
    });
    return Object.keys(values).length > 0 ? values : null;
};

const fetchJsonWithTimeout = async (url: string, fetchImpl: TFetch, timeout_ms = FX_REQUEST_TIMEOUT_MS) => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeout_ms);
    try {
        const response = await fetchImpl(url, {
            signal: controller.signal,
            headers: { Accept: 'application/json' },
            cache: 'no-store',
        });
        if (!response?.ok) throw new Error(`HTTP ${response?.status ?? 'error'}`);
        return await response.json();
    } finally {
        window.clearTimeout(timeout);
    }
};

const tryDerivRates = async (api?: TApiLike | null): Promise<Record<string, number> | null> => {
    if (!api || typeof api.send !== 'function') return null;

    const request = Promise.resolve()
        .then(() => api.send?.({ exchange_rates: 1, base_currency: 'USD' }))
        .then(response => {
            const record = response as {
                error?: unknown;
                exchange_rates?: { base_currency?: unknown; rates?: unknown };
            };
            if (!record || record.error) return null;
            const rates = record.exchange_rates?.rates;
            if (!rates || typeof rates !== 'object') return null;
            const base = record.exchange_rates?.base_currency;
            if (base !== undefined && String(base).toUpperCase() !== 'USD') return null;

            const values: Record<string, number> = {};
            Object.entries(rates as Record<string, unknown>).forEach(([code, value]) => {
                if (typeof value === 'number' && Number.isFinite(value) && value > 0)
                    values[code.toUpperCase()] = value;
            });
            return Object.keys(values).length > 0 ? values : null;
        })
        .catch(() => null);

    const timeout = new Promise<null>(resolve => {
        window.setTimeout(() => resolve(null), DERIV_RATE_TIMEOUT_MS);
    });

    return Promise.race([request, timeout]);
};

export const extractCurrencyApiRates = (body: unknown): Record<string, number> | null => {
    if (!body || typeof body !== 'object') return null;
    const record = body as { usd?: unknown };
    if (!record.usd || typeof record.usd !== 'object') return null;
    const values: Record<string, number> = {};
    Object.entries(record.usd as Record<string, unknown>).forEach(([code, value]) => {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) values[code.toUpperCase()] = value;
    });
    return Object.keys(values).length > 0 ? values : null;
};

const fetchPublicRates = async (fetchImpl: TFetch): Promise<TRates> => {
    const btc_promise = fetchJsonWithTimeout(FX_BTC_URL, fetchImpl)
        .then(body => Number((body as { data?: { amount?: unknown } })?.data?.amount))
        .catch(() => Number.NaN);

    let fiat: Record<string, number> | null = null;
    let source = 'ExchangeRate-API';
    const has_required_rates = (candidate: Record<string, number> | null) =>
        !!candidate && REQUIRED_FIAT_RATES.every(code => typeof candidate[code] === 'number' && candidate[code] > 0);

    try {
        const primary = extractRates(await fetchJsonWithTimeout(FX_PRIMARY_URL, fetchImpl));
        fiat = has_required_rates(primary) ? primary : null;
    } catch {
        fiat = null;
    }

    if (!fiat) {
        try {
            const fallback = extractRates(await fetchJsonWithTimeout(FX_FALLBACK_URL, fetchImpl));
            if (has_required_rates(fallback)) {
                fiat = fallback;
                source = 'Frankfurter';
            }
        } catch {
            fiat = null;
        }
    }

    if (!fiat) {
        try {
            const tertiary = extractCurrencyApiRates(await fetchJsonWithTimeout(FX_TERTIARY_URL, fetchImpl));
            if (has_required_rates(tertiary)) {
                fiat = tertiary;
                source = 'Currency-API';
            }
        } catch {
            fiat = null;
        }
    }

    const btc_amount = await btc_promise;
    const has_fiat_rates = !!fiat && Object.keys(fiat).length > 0;
    // Never guess a crypto rate. Without a live fiat rate, use the cache or fail.
    if (!has_fiat_rates) throw new Error('The exchange-rate services did not answer.');

    const per_usd: Record<string, number> = { USD: 1, ...(fiat as Record<string, number>) };
    if (Number.isFinite(btc_amount) && btc_amount > 0) per_usd.BTC = 1 / btc_amount;

    const final_source = Array.from(
        new Set([source, Number.isFinite(btc_amount) ? 'Coinbase' : ''].filter(Boolean))
    ).join(' and ');
    return { per_usd, updated_at: Date.now(), source: final_source };
};

let in_flight_rates: Promise<TRates> | null = null;

export const fetchRates = async (options?: { api?: TApiLike | null; fetchImpl?: TFetch }): Promise<TRates> => {
    const cached = readCachedRates();
    if (cached) return cached;
    if (in_flight_rates) return in_flight_rates;

    in_flight_rates = (async () => {
        let next: TRates | null = null;
        try {
            const deriv = await tryDerivRates(options?.api);
            const deriv_has_required = !!deriv && REQUIRED_FIAT_RATES.every(code => Number(deriv[code]) > 0);
            if (deriv && deriv_has_required) {
                next = {
                    per_usd: { USD: 1, ...deriv },
                    updated_at: Date.now(),
                    source: 'Deriv',
                };
            } else {
                const fetchImpl: TFetch = options?.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
                next = await fetchPublicRates(fetchImpl);
            }
        } catch {
            // Every provider failed. Use the last saved rate and say it is cached.
            const stale = readCachedRates(true);
            if (stale) {
                next = {
                    ...stale,
                    source: `Cached rate (${stale.source})`,
                    cached: true,
                };
            } else {
                throw new Error('The exchange-rate services did not answer.');
            }
        }

        if (!next.cached) {
            try {
                window.localStorage.setItem(
                    FX_CACHE_KEY,
                    JSON.stringify({
                        version: FX_CACHE_VERSION,
                        per_usd: next.per_usd,
                        updated_at: next.updated_at,
                        source: next.source,
                    })
                );
            } catch {
                // A full storage does not stop the conversion.
            }
        }

        window.dispatchEvent(new CustomEvent(FX_RATES_EVENT, { detail: next }));
        return next;
    })();

    try {
        return await in_flight_rates;
    } finally {
        in_flight_rates = null;
    }
};

/** Convert with USD-based rates. Returns null when a rate is missing. */
export const convertAmount = (
    amount: number,
    from: string,
    to: string,
    per_usd: Record<string, number> | null
): number | null => {
    if (!Number.isFinite(amount)) return null;
    const from_code = from?.toUpperCase();
    if (!from_code) return null;
    if (from_code === to) return amount;
    if (!per_usd) return null;
    const from_rate = from_code === 'USD' ? 1 : per_usd[from_code];
    const to_rate = to === 'USD' ? 1 : per_usd[to];
    if (!from_rate || !to_rate || !Number.isFinite(from_rate) || !Number.isFinite(to_rate)) return null;
    return (amount / from_rate) * to_rate;
};

export const roundCurrencyAmount = (value: number): number =>
    Number.isFinite(value) ? Math.round((value + Number.EPSILON) * 100) / 100 : 0;

/** Convert a stake entered in the display currency into the account currency. */
export const convertDisplayToNativeAmount = (
    amount: number,
    display_currency: TDisplayCurrency,
    native_currency: string,
    per_usd: Record<string, number> | null
): number | null => {
    const native = String(native_currency || '').toUpperCase();
    if (!native) return null;
    if (display_currency === native) return Number.isFinite(amount) ? roundCurrencyAmount(amount) : null;
    const converted = convertAmount(amount, display_currency, native, per_usd);
    return converted === null ? null : roundCurrencyAmount(converted);
};

export const formatDisplayAmount = (amount: number, currency: TDisplayCurrency): string => {
    if (!Number.isFinite(amount)) return '—';
    let number: string;
    try {
        number = new Intl.NumberFormat(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        }).format(amount);
    } catch {
        number = amount.toFixed(2);
    }
    return `${DISPLAY_CURRENCY_SYMBOLS[currency]}${number}`;
};

export const formatDisplayBalanceNumber = (amount: number): string => {
    if (!Number.isFinite(amount)) return '—';
    try {
        return new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
    } catch {
        return amount.toFixed(2);
    }
};

/** Signed display amount, for example +KSh1,300.00 or -KSh50.00. */
export const formatDisplaySignedAmount = (amount: number, currency: TDisplayCurrency): string => {
    if (!Number.isFinite(amount)) return '—';
    const sign = amount > 0 ? '+' : amount < 0 ? '−' : '';
    return `${sign}${formatDisplayAmount(Math.abs(amount), currency)}`;
};

/** Original Deriv amount and currency, shown next to a converted display value. */
export const formatNativeAmount = (amount: number, currency: string): string => {
    const code = String(currency || '').toUpperCase();
    if (!Number.isFinite(amount)) return `— ${code}`.trim();
    return `${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${code}`;
};

/**
 * Format a real native amount in the selected display currency. This is the
 * single string formatter for tables, journals and charts so every screen uses
 * the same rate and the same fallback when a rate is unavailable.
 */
export const formatAmountInDisplay = (
    amount: number,
    currency: string,
    display_currency: TDisplayCurrency,
    per_usd: Record<string, number> | null
): string => {
    if (!Number.isFinite(amount)) return '—';
    const native = String(currency || '').toUpperCase();
    if (!native || native === display_currency) {
        return isDisplayCurrency(native) ? formatDisplayAmount(amount, native) : formatNativeAmount(amount, native);
    }
    const converted = convertAmount(amount, native, display_currency, per_usd);
    if (converted === null) return `${formatNativeAmount(amount, native)} (${display_currency} rate unavailable)`;
    return formatDisplayAmount(converted, display_currency);
};

/** Signed variant for profit/loss strings in journals and charts. */
export const formatSignedAmountInDisplay = (
    amount: number,
    currency: string,
    display_currency: TDisplayCurrency,
    per_usd: Record<string, number> | null
): string => {
    if (!Number.isFinite(amount)) return '—';
    const native = String(currency || '').toUpperCase();
    if (!native || native === display_currency) {
        if (isDisplayCurrency(native)) return formatDisplaySignedAmount(amount, native);
        return `${amount > 0 ? '+' : ''}${formatNativeAmount(amount, native)}`;
    }
    const converted = convertAmount(amount, native, display_currency, per_usd);
    if (converted === null) {
        return `${amount > 0 ? '+' : ''}${formatNativeAmount(amount, native)} (${display_currency} rate unavailable)`;
    }
    return formatDisplaySignedAmount(converted, display_currency);
};

/**
 * One shared conversion hook for every financial display. It always converts
 * from the real underlying account currency, never from a converted value.
 */
export const useDisplayMoney = () => {
    const { currency: display_currency, rates, loading, error } = useDisplayCurrency();
    const per_usd = rates?.per_usd ?? null;
    return {
        display_currency,
        rates,
        loading,
        error,
        per_usd,
        rates_are_cached: rates?.cached === true || /^cached/i.test(rates?.source ?? ''),
        rates_source: rates?.source ?? '',
        convert: (amount: number, from_currency: string) =>
            convertAmount(amount, from_currency, display_currency, per_usd),
        convertToNative: (amount: number, native_currency: string) =>
            convertDisplayToNativeAmount(amount, display_currency, native_currency, per_usd),
        formatDisplay: (amount: number | null | undefined) =>
            amount === null || amount === undefined ? '—' : formatDisplayAmount(amount, display_currency),
        formatNative: (amount: number | null | undefined, native_currency: string) =>
            amount === null || amount === undefined ? '—' : formatNativeAmount(amount, native_currency),
        formatInDisplay: (amount: number, native_currency: string) =>
            formatAmountInDisplay(amount, native_currency, display_currency, per_usd),
        formatSignedInDisplay: (amount: number, native_currency: string) =>
            formatSignedAmountInDisplay(amount, native_currency, display_currency, per_usd),
    };
};

export const useDisplayCurrency = () => {
    const [currency, setCurrencyState] = React.useState<TDisplayCurrency>(() => getDisplayCurrency());
    const [rates, setRates] = React.useState<TRates | null>(() => readCachedRates() ?? readCachedRates(true));
    const [loading, setLoading] = React.useState(false);
    const [error, setError] = React.useState('');

    React.useEffect(() => {
        const on_currency_change = (event: Event) => {
            const detail = (event as CustomEvent<TDisplayCurrency>).detail;
            setCurrencyState(isDisplayCurrency(detail) ? detail : getDisplayCurrency());
        };
        const on_rates_change = (event: Event) => {
            const detail = (event as CustomEvent<TRates>).detail;
            if (detail?.per_usd) {
                setRates(detail);
                setError('');
                setLoading(false);
            }
        };
        window.addEventListener(DISPLAY_CURRENCY_EVENT, on_currency_change);
        window.addEventListener(FX_RATES_EVENT, on_rates_change);
        return () => {
            window.removeEventListener(DISPLAY_CURRENCY_EVENT, on_currency_change);
            window.removeEventListener(FX_RATES_EVENT, on_rates_change);
        };
    }, []);

    React.useEffect(() => {
        let cancelled = false;
        const load = () => {
            setLoading(true);
            fetchRates()
                .then(next => {
                    if (!cancelled) {
                        setRates(next);
                        setError('');
                    }
                })
                .catch((err: Error) => {
                    if (!cancelled) setError(err.message || 'Exchange rates are not available.');
                })
                .finally(() => {
                    if (!cancelled) setLoading(false);
                });
        };
        load();
        // Retry slowly while a rate is still missing so the control recovers by itself.
        const retry = window.setInterval(() => {
            if (!readCachedRates()) load();
        }, 60000);
        return () => {
            cancelled = true;
            window.clearInterval(retry);
        };
    }, []);

    return { currency, rates, loading, error, setCurrency: setDisplayCurrency };
};

export type TDisplayMoney = ReturnType<typeof useDisplayMoney>;
