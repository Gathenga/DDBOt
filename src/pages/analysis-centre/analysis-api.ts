import { useEffect, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import { subscribeToLiveTicks, type TLiveTick } from '@/utils/live-ticks';
import { appendTickToSeries, type TTickSeries } from './analysis-utils';

export type TTickData = TTickSeries;

type TCacheEntry = { at: number; data: TTickData };

const CACHE_MS = 20000;
const cache = new Map<string, TCacheEntry>();

const readDecimals = (symbol: string): number => {
    const base = api_base as unknown as {
        pip_sizes?: Record<string, number>;
        active_symbols?: Array<{ symbol?: string; pip?: number }>;
    };
    const pip = base?.pip_sizes?.[symbol] ?? base?.active_symbols?.find(item => item.symbol === symbol)?.pip;
    if (typeof pip === 'number' && pip > 0 && pip < 1) {
        return Math.max(0, Math.min(8, Math.round(-Math.log10(pip))));
    }
    return 2;
};

/**
 * Ask Deriv for real recent ticks through the shared API socket.
 * No new socket is created here.
 */
export const fetchTicks = async (symbol: string, count = 500): Promise<TTickData> => {
    const safe_count = Math.max(10, Math.min(1000, Math.round(count)));
    const key = `${symbol}:${safe_count}`;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.data;

    const api = api_base.api;
    if (!api) throw new Error('Deriv is not connected. Tick data is not available.');

    const response = (await api.send({
        ticks_history: symbol,
        count: safe_count,
        end: 'latest',
        style: 'ticks',
    })) as {
        history?: { prices?: number[]; times?: number[] };
        pip?: number;
        pip_size?: number;
        error?: { message?: string };
    };

    if (response?.error) throw new Error(response.error.message || 'Deriv did not return tick data.');
    const prices = Array.isArray(response?.history?.prices) ? response.history.prices : [];
    const times = Array.isArray(response?.history?.times) ? response.history.times : [];
    if (!prices.length) throw new Error('Deriv returned no ticks for this market.');

    const pip = response?.pip ?? response?.pip_size;
    const decimals =
        typeof pip === 'number' && pip > 0 && pip < 1
            ? Math.max(0, Math.min(8, Math.round(-Math.log10(pip))))
            : readDecimals(symbol);
    const data: TTickData = { prices, times, decimals };
    cache.set(key, { at: Date.now(), data });
    return data;
};

export const clearTickCache = () => cache.clear();

export type TLiveTicksState = {
    data: TTickData | null;
    loading: boolean;
    error: string;
    is_live: boolean;
    subscription_error: string;
    refresh: () => void;
};

/**
 * Load real history for one market, then keep a live tick subscription open.
 * A market change cleans up the old subscription before it opens the next one.
 */
export const useLiveTicks = (symbol: string, window_size = 500, enabled = true): TLiveTicksState => {
    const [data, setData] = useState<TTickData | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [is_live, setLive] = useState(false);
    const [subscription_error, setSubscriptionError] = useState('');
    const [refresh_key, setRefreshKey] = useState(0);

    useEffect(() => {
        let cancelled = false;
        let cleanup: (() => void) | null = null;

        setData(null);
        setError('');
        setSubscriptionError('');
        setLive(false);

        if (!symbol || !enabled) {
            setLoading(false);
            return;
        }

        setLoading(true);
        fetchTicks(symbol, window_size)
            .then(initial => {
                if (cancelled) return;
                setData(initial);
                setLoading(false);
                cleanup = subscribeToLiveTicks([symbol], {
                    onTick: (tick: TLiveTick) => {
                        if (cancelled) return;
                        setData(current =>
                            current ? appendTickToSeries(current, tick.price, tick.time, window_size) : current
                        );
                    },
                    onError: (_symbol, message) => {
                        if (!cancelled) {
                            setSubscriptionError(message);
                            setLive(false);
                        }
                    },
                    onSubscribed: () => {
                        if (!cancelled) setLive(true);
                    },
                });
            })
            .catch((err: Error) => {
                if (cancelled) return;
                setError(err?.message || 'Deriv did not return tick data.');
                setLoading(false);
            });

        return () => {
            cancelled = true;
            cleanup?.();
        };
    }, [symbol, window_size, enabled, refresh_key]);

    return {
        data,
        loading,
        error,
        is_live,
        subscription_error,
        refresh: () => setRefreshKey(key => key + 1),
    };
};

export type TLiveTickFeedState = {
    live_count: number;
    errors: Record<string, string>;
};

/**
 * Keep several markets live at once. The callback is read from a ref so a
 * render does not open duplicate subscriptions.
 */
export const useLiveTickFeed = (
    symbols: string[],
    enabled: boolean,
    on_tick: (tick: TLiveTick) => void
): TLiveTickFeedState => {
    const key = Array.from(new Set(symbols.map(symbol => symbol.trim()).filter(Boolean))).sort().join(',');
    const callback_ref = useRef(on_tick);
    callback_ref.current = on_tick;
    const [live_count, setLiveCount] = useState(0);
    const [errors, setErrors] = useState<Record<string, string>>({});

    useEffect(() => {
        setLiveCount(0);
        setErrors({});
        if (!enabled || !key) return;

        let active = 0;
        const cleanup = subscribeToLiveTicks(key.split(','), {
            onTick: tick => callback_ref.current(tick),
            onError: (symbol, message) => {
                setErrors(current => ({ ...current, [symbol]: message }));
            },
            onSubscribed: () => {
                active += 1;
                setLiveCount(active);
            },
        });

        return () => {
            active = 0;
            setLiveCount(0);
            cleanup();
        };
    }, [key, enabled]);

    return { live_count, errors };
};
