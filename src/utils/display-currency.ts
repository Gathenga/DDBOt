import React from 'react';

/**
 * Display-currency conversion for information only.
 * It never changes the Deriv account balance, a stake or a payout.
 *
 * It uses the same preference key and the same rate cache as the dashboard,
 * so both selectors agree. Fiat rates come from Frankfurter (ECB data) and the
 * BTC rate comes from the Coinbase spot price.
 */

export type TDisplayCurrency = 'KES' | 'USD' | 'EUR' | 'USDT' | 'BTC';

export const DISPLAY_CURRENCIES: TDisplayCurrency[] = ['KES', 'USD', 'EUR', 'USDT', 'BTC'];

export const DISPLAY_CURRENCY_KEY = 'davies-display-currency';
export const DISPLAY_CURRENCY_EVENT = 'davies:display-currency';
export const FX_CACHE_KEY = 'davies-fx-rates';
const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

export type TRates = {
    per_usd: Record<string, number>;
    updated_at: number | null;
    source: string;
};

export const isDisplayCurrency = (value: unknown): value is TDisplayCurrency =>
    typeof value === 'string' && (DISPLAY_CURRENCIES as string[]).includes(value);

export const getDisplayCurrency = (): TDisplayCurrency => {
    try {
        const stored = window.localStorage.getItem(DISPLAY_CURRENCY_KEY);
        return isDisplayCurrency(stored) ? stored : 'USD';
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

const readCachedRates = (): TRates | null => {
    try {
        const parsed = JSON.parse(window.localStorage.getItem(FX_CACHE_KEY) ?? 'null') as {
            per_usd?: Record<string, number>;
            updated_at?: number;
        } | null;
        if (!parsed || typeof parsed.updated_at !== 'number' || typeof parsed.per_usd !== 'object') return null;
        if (Date.now() - parsed.updated_at > FX_CACHE_TTL_MS) return null;
        return { per_usd: parsed.per_usd, updated_at: parsed.updated_at, source: 'Frankfurter and Coinbase' };
    } catch {
        return null;
    }
};

export const fetchRates = async (): Promise<TRates> => {
    const cached = readCachedRates();
    if (cached) return cached;

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 7000);
    const per_usd: Record<string, number> = { USD: 1, USDT: 1 };

    try {
        const [fiat, btc] = await Promise.allSettled([
            fetch('https://api.frankfurter.app/latest?from=USD', { signal: controller.signal }).then(response =>
                response.json()
            ),
            fetch('https://api.coinbase.com/v2/prices/BTC-USD/spot', { signal: controller.signal }).then(response =>
                response.json()
            ),
        ]);

        if (fiat.status === 'fulfilled' && fiat.value?.rates && typeof fiat.value.rates === 'object') {
            Object.entries(fiat.value.rates as Record<string, unknown>).forEach(([code, value]) => {
                if (typeof value === 'number' && Number.isFinite(value) && value > 0) per_usd[code] = value;
            });
        }

        if (btc.status === 'fulfilled') {
            const amount = Number(btc.value?.data?.amount);
            if (Number.isFinite(amount) && amount > 0) per_usd.BTC = 1 / amount;
        }
    } finally {
        window.clearTimeout(timeout);
    }

    const has_real_rates = Object.keys(per_usd).length > 3;
    if (!has_real_rates) throw new Error('The exchange-rate services did not answer.');

    const next: TRates = {
        per_usd,
        updated_at: Date.now(),
        source: 'Frankfurter and Coinbase',
    };
    try {
        window.localStorage.setItem(FX_CACHE_KEY, JSON.stringify({ per_usd, updated_at: next.updated_at }));
    } catch {
        // A full storage does not stop the conversion.
    }
    return next;
};

/** Convert with USD-based rates. Returns null when a rate is missing. */
export const convertAmount = (
    amount: number,
    from: string,
    to: TDisplayCurrency,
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

export const formatDisplayAmount = (amount: number, currency: TDisplayCurrency): string => {
    if (!Number.isFinite(amount)) return '—';
    const digits = currency === 'BTC' ? 8 : 2;
    try {
        return new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency,
            minimumFractionDigits: digits,
            maximumFractionDigits: digits,
        }).format(amount);
    } catch {
        return `${currency} ${amount.toFixed(digits)}`;
    }
};

export const useDisplayCurrency = () => {
    const [currency, setCurrencyState] = React.useState<TDisplayCurrency>(() => getDisplayCurrency());
    const [rates, setRates] = React.useState<TRates | null>(() => readCachedRates());
    const [loading, setLoading] = React.useState(false);
    const [error, setError] = React.useState('');

    React.useEffect(() => {
        const on_change = (event: Event) => {
            const detail = (event as CustomEvent<TDisplayCurrency>).detail;
            setCurrencyState(isDisplayCurrency(detail) ? detail : getDisplayCurrency());
        };
        window.addEventListener(DISPLAY_CURRENCY_EVENT, on_change);
        return () => window.removeEventListener(DISPLAY_CURRENCY_EVENT, on_change);
    }, []);

    React.useEffect(() => {
        let cancelled = false;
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
        return () => {
            cancelled = true;
        };
    }, []);

    return { currency, rates, loading, error, setCurrency: setDisplayCurrency };
};
