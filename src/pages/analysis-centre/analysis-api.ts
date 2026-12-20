import { useEffect, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import { subscribeToLiveTicks, type TLiveTick, type TLiveTickStatus } from '@/utils/live-ticks';
import { appendTickToSeries, type TTickSeries } from './analysis-utils';
import type { TSignalContractType } from './signal-engine';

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
const HISTORY_TIMEOUT_MS = 15000;

const withTimeout = <T>(promise: Promise<T>, timeout_ms: number, message: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeout_ms);
    });
    return Promise.race([promise, timeout]).finally(() => {
        if (timer) clearTimeout(timer);
    });
};

export const fetchTicks = async (symbol: string, count = 500, fresh = false): Promise<TTickData> => {
    const safe_count = Math.max(10, Math.min(1000, Math.round(count)));
    const key = `${symbol}:${safe_count}`;
    const cached = cache.get(key);
    if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.data;

    const api = api_base.api;
    if (!api) throw new Error('Deriv is not connected. Tick data is not available.');

    const request = async () =>
        withTimeout(
            Promise.resolve(
                api.send({
                    ticks_history: symbol,
                    count: safe_count,
                    end: 'latest',
                    style: 'ticks',
                })
            ),
            HISTORY_TIMEOUT_MS,
            'Deriv did not answer the tick history request in time.'
        ) as Promise<{
            history?: { prices?: number[]; times?: number[] };
            pip?: number;
            pip_size?: number;
            error?: { message?: string };
        }>;

    let response: Awaited<ReturnType<typeof request>>;
    try {
        response = await request();
    } catch (error) {
        // One quick retry for a dropped or timed-out request. No invented data.
        await new Promise(resolve => setTimeout(resolve, 700));
        response = await request();
    }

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

const SCANNER_CONTRACT_TYPES: TSignalContractType[] = [
    'DIGITOVER',
    'DIGITUNDER',
    'DIGITMATCH',
    'DIGITDIFF',
    'DIGITEVEN',
    'DIGITODD',
    'CALL',
    'PUT',
];
const contracts_cache = new Map<string, { at: number; contracts: TSignalContractType[] }>();
const CONTRACTS_CACHE_MS = 5 * 60 * 1000;

/**
 * Ask Deriv which scanner contract types are actually offered for a symbol.
 * Returns null when the contract list could not be read, so callers can tell
 * "this market does not offer the contract" apart from "the request failed".
 */
export const fetchSupportedContractTypesOrNull = async (symbol: string): Promise<TSignalContractType[] | null> => {
    const cached = contracts_cache.get(symbol);
    if (cached && Date.now() - cached.at < CONTRACTS_CACHE_MS) return cached.contracts;
    const api = api_base.api;
    if (!api) return null;
    try {
        type TContractOffer = {
            contract_type?: string;
            min_contract_duration?: string;
            max_contract_duration?: string;
        };
        const response = (await withTimeout(
            Promise.resolve(api.send({ contracts_for: symbol })),
            12000,
            'Deriv did not return the contract list in time.'
        )) as {
            contracts_for?: TContractOffer[] | { available?: TContractOffer[] };
            error?: { message?: string };
        };
        if (response?.error || !response?.contracts_for) return null;
        const offers: TContractOffer[] = Array.isArray(response.contracts_for)
            ? response.contracts_for
            : Array.isArray(response.contracts_for.available)
              ? response.contracts_for.available
              : [];
        const required_ticks: Record<TSignalContractType, number> = {
            DIGITOVER: 1,
            DIGITUNDER: 1,
            DIGITMATCH: 1,
            DIGITDIFF: 1,
            DIGITEVEN: 1,
            DIGITODD: 1,
            CALL: 5,
            PUT: 5,
        };
        const tick_count = (value?: string): number | null => {
            const match = /^(\d+)t$/.exec(String(value || '').trim());
            return match ? Number(match[1]) : null;
        };
        const offered = new Set<TSignalContractType>();
        offers.forEach(offer => {
            const type = String(offer.contract_type || '').toUpperCase() as TSignalContractType;
            if (!SCANNER_CONTRACT_TYPES.includes(type)) return;
            const min_ticks = tick_count(offer.min_contract_duration);
            const max_ticks = tick_count(offer.max_contract_duration);
            if (min_ticks === null || max_ticks === null) return;
            if (required_ticks[type] >= min_ticks && required_ticks[type] <= max_ticks) offered.add(type);
        });
        const contracts = SCANNER_CONTRACT_TYPES.filter(type => offered.has(type));
        contracts_cache.set(symbol, { at: Date.now(), contracts });
        return contracts;
    } catch {
        return null;
    }
};

/**
 * Ask Deriv which scanner contract types are actually offered for a symbol.
 * On error or timeout it returns an empty list so no unsupported signal is invented.
 */
export const fetchSupportedContractTypes = async (symbol: string): Promise<TSignalContractType[]> =>
    (await fetchSupportedContractTypesOrNull(symbol)) ?? [];

export type TLiveTicksState = {
    data: TTickData | null;
    loading: boolean;
    error: string;
    is_live: boolean;
    connection_status: TLiveTickStatus;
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
    const [connection_status, setConnectionStatus] = useState<TLiveTickStatus>('disconnected');
    const [subscription_error, setSubscriptionError] = useState('');
    const [refresh_key, setRefreshKey] = useState(0);

    useEffect(() => {
        let cancelled = false;
        let cleanup: (() => void) | null = null;
        let has_tick = false;

        setData(null);
        setError('');
        setSubscriptionError('');
        setLive(false);
        setConnectionStatus('disconnected');

        if (!symbol || !enabled) {
            setLoading(false);
            return;
        }

        setLoading(true);
        setConnectionStatus('connecting');

        // Start the live stream at once so a slow history request never blocks it.
        cleanup = subscribeToLiveTicks([symbol], {
            onTick: (tick: TLiveTick) => {
                if (cancelled) return;
                has_tick = true;
                setError('');
                setSubscriptionError('');
                setLive(true);
                setLoading(false);
                setConnectionStatus('live');
                setData(current =>
                    current
                        ? appendTickToSeries(current, tick.price, tick.time, window_size)
                        : { prices: [tick.price], times: [tick.time], decimals: readDecimals(symbol) }
                );
            },
            onError: (_symbol, message) => {
                if (!cancelled) setSubscriptionError(message);
            },
            onSubscribed: () => {
                if (!cancelled) {
                    // The subscription exists, but LIVE needs a valid tick for
                    // this market. Until then the status stays CONNECTING.
                    setSubscriptionError('');
                    if (!has_tick) setConnectionStatus('connecting');
                }
            },
            onStatus: (_symbol, status) => {
                if (cancelled) return;
                // Show LIVE only after valid new data arrived for this market.
                if (status === 'live' && !has_tick) {
                    setConnectionStatus('connecting');
                    setLive(false);
                    return;
                }
                setConnectionStatus(status);
                setLive(status === 'live' && has_tick);
                if (status === 'live') setSubscriptionError('');
            },
        });

        fetchTicks(symbol, window_size)
            .then(initial => {
                if (cancelled) return;
                setData(current => {
                    if (!current) return initial;
                    // Keep the newest live tick when it arrived before history.
                    const last_price = current.prices[current.prices.length - 1];
                    const last_time = current.times[current.times.length - 1];
                    return appendTickToSeries(initial, last_price, last_time, window_size);
                });
                setLoading(false);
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
        connection_status,
        subscription_error,
        refresh: () => setRefreshKey(key => key + 1),
    };
};

export type TLiveTickFeedState = {
    live_count: number;
    errors: Record<string, string>;
    status: TLiveTickStatus;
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
    const key = Array.from(new Set(symbols.map(symbol => symbol.trim()).filter(Boolean)))
        .sort()
        .join(',');
    const callback_ref = useRef(on_tick);
    callback_ref.current = on_tick;
    const [live_count, setLiveCount] = useState(0);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [status, setStatus] = useState<TLiveTickStatus>('disconnected');

    useEffect(() => {
        setLiveCount(0);
        setErrors({});
        setStatus('disconnected');
        if (!enabled || !key) return;

        const symbols_list = key.split(',');
        const live_symbols = new Set<string>();
        const statuses: Record<string, TLiveTickStatus> = {};
        setStatus('connecting');

        const refreshStatus = () => {
            if (live_symbols.size > 0) {
                setStatus('live');
                return;
            }
            const values = Object.values(statuses);
            if (values.some(value => value === 'connecting')) setStatus('connecting');
            else if (values.some(value => value === 'reconnecting')) setStatus('reconnecting');
            else if (values.length && values.every(value => value === 'disconnected')) setStatus('disconnected');
        };

        const cleanup = subscribeToLiveTicks(symbols_list, {
            onTick: tick => {
                if (!live_symbols.has(tick.symbol)) {
                    live_symbols.add(tick.symbol);
                    setLiveCount(live_symbols.size);
                    refreshStatus();
                }
                setErrors(current => {
                    if (!(tick.symbol in current)) return current;
                    const next = { ...current };
                    delete next[tick.symbol];
                    return next;
                });
                callback_ref.current(tick);
            },
            onError: (symbol, message) => {
                setErrors(current => ({ ...current, [symbol]: message }));
            },
            onSubscribed: symbol => {
                live_symbols.add(symbol);
                setLiveCount(live_symbols.size);
                statuses[symbol] = 'live';
                refreshStatus();
                setErrors(current => {
                    if (!(symbol in current)) return current;
                    const next = { ...current };
                    delete next[symbol];
                    return next;
                });
            },
            onStatus: (symbol, next_status) => {
                statuses[symbol] = next_status;
                if (next_status !== 'live') live_symbols.delete(symbol);
                else live_symbols.add(symbol);
                setLiveCount(live_symbols.size);
                refreshStatus();
            },
        });

        return () => {
            live_symbols.clear();
            setLiveCount(0);
            setStatus('disconnected');
            cleanup();
        };
    }, [key, enabled]);

    return { live_count, errors, status };
};
