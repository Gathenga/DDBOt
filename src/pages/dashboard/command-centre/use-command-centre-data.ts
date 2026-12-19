import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TContractInfo } from '@/components/summary/summary-card.types';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useStore } from '@/hooks/useStore';
import { normaliseMarkets } from '@/pages/chart/chart-centre/chart-utils';
import {
    DISPLAY_CURRENCY_KEY as SHARED_DISPLAY_CURRENCY_KEY,
    fetchRates,
    FX_CACHE_KEY as SHARED_FX_CACHE_KEY,
    FX_RATES_EVENT,
    getAnyCachedRates,
    getCachedRates,
} from '@/utils/display-currency';
import { subscribeToLiveTicks } from '@/utils/live-ticks';
import {
    appendBalanceSample,
    loadBalanceHistory,
    parseTradeDate,
    saveBalanceHistory,
    type TBalanceSample,
    type TRates,
} from './command-centre-utils';

export type TMarket = {
    symbol: string;
    name: string;
};

/**
 * Standard Deriv synthetic and derived markets. These are market names only.
 * Prices are never guessed: they come from live tick subscriptions.
 */
export const DEFAULT_MARKETS: TMarket[] = [
    { symbol: 'R_10', name: 'Volatility 10 Index' },
    { symbol: 'R_25', name: 'Volatility 25 Index' },
    { symbol: 'R_50', name: 'Volatility 50 Index' },
    { symbol: 'R_75', name: 'Volatility 75 Index' },
    { symbol: 'R_100', name: 'Volatility 100 Index' },
    { symbol: '1HZ10V', name: 'Volatility 10 (1s) Index' },
    { symbol: '1HZ25V', name: 'Volatility 25 (1s) Index' },
    { symbol: '1HZ50V', name: 'Volatility 50 (1s) Index' },
    { symbol: '1HZ75V', name: 'Volatility 75 (1s) Index' },
    { symbol: '1HZ100V', name: 'Volatility 100 (1s) Index' },
    { symbol: 'BOOM50', name: 'Boom 50 Index' },
    { symbol: 'BOOM100', name: 'Boom 100 Index' },
    { symbol: 'BOOM150N', name: 'Boom 150 Index' },
    { symbol: 'BOOM200', name: 'Boom 200 Index' },
    { symbol: 'BOOM300N', name: 'Boom 300 Index' },
    { symbol: 'BOOM500', name: 'Boom 500 Index' },
    { symbol: 'BOOM600', name: 'Boom 600 Index' },
    { symbol: 'BOOM900', name: 'Boom 900 Index' },
    { symbol: 'BOOM1000', name: 'Boom 1000 Index' },
    { symbol: 'CRASH50', name: 'Crash 50 Index' },
    { symbol: 'CRASH100', name: 'Crash 100 Index' },
    { symbol: 'CRASH150N', name: 'Crash 150 Index' },
    { symbol: 'CRASH200', name: 'Crash 200 Index' },
    { symbol: 'CRASH300N', name: 'Crash 300 Index' },
    { symbol: 'CRASH500', name: 'Crash 500 Index' },
    { symbol: 'CRASH600', name: 'Crash 600 Index' },
    { symbol: 'CRASH900', name: 'Crash 900 Index' },
    { symbol: 'CRASH1000', name: 'Crash 1000 Index' },
];

export const MARKET_FAVOURITES_KEY = 'davies-market-favourites';
export const DISPLAY_CURRENCY_KEY = SHARED_DISPLAY_CURRENCY_KEY;
export const FX_CACHE_KEY = SHARED_FX_CACHE_KEY;

/** Active synthetic markets only. Retired or closed symbols never get a subscription. */
export const buildSyntheticCatalogue = (
    active_symbols: unknown[] | null | undefined,
    fallback: TMarket[] = DEFAULT_MARKETS
): TMarket[] => {
    if (!Array.isArray(active_symbols) || active_symbols.length === 0) return fallback;
    return normaliseMarkets(active_symbols)
        .filter(market => market.market === 'synthetic_index' && market.is_open && !market.is_suspended)
        .map(market => ({ symbol: market.symbol, name: market.name }));
};

const readFavourites = (): string[] => {
    if (typeof window === 'undefined') return [];
    try {
        const parsed = JSON.parse(window.localStorage.getItem(MARKET_FAVOURITES_KEY) ?? '[]');
        return Array.isArray(parsed) ? parsed.filter((symbol): symbol is string => typeof symbol === 'string') : [];
    } catch {
        return [];
    }
};

export const useMarketFavourites = () => {
    const [favourites, setFavourites] = useState<string[]>(readFavourites);

    const toggleFavourite = useCallback((symbol: string) => {
        setFavourites(current => {
            const next = current.includes(symbol)
                ? current.filter(item => item !== symbol)
                : [...current, symbol].slice(0, 12);
            try {
                window.localStorage.setItem(MARKET_FAVOURITES_KEY, JSON.stringify(next));
            } catch {
                // Storage can be blocked.
            }
            return next;
        });
    }, []);

    return { favourites, toggleFavourite };
};

/** Use the live symbol list when it is there, and the standard names when not. */
export const useMarketCatalogue = (connection_status: CONNECTION_STATUS): TMarket[] => {
    const [symbols, setSymbols] = useState<TMarket[]>(() =>
        buildSyntheticCatalogue(api_base.active_symbols as unknown[] | null | undefined)
    );

    useEffect(() => {
        let cancelled = false;
        const readSymbols = () => {
            if (cancelled) return;
            const live = api_base.active_symbols as unknown[] | null | undefined;
            if (!Array.isArray(live) || live.length === 0) return;
            setSymbols(buildSyntheticCatalogue(live));
        };

        readSymbols();
        api_base.active_symbols_promise?.then(readSymbols).catch(() => undefined);
        const timer = window.setTimeout(readSymbols, 2500);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [connection_status]);

    return symbols;
};

export type TTick = {
    quote: number;
    epoch: number;
    direction: 'up' | 'down' | 'flat';
};

/**
 * Subscribe to ticks for the markets on screen.
 *
 * Each subscription is removed on unmount. The chart's own subscriptions are
 * not touched.
 */
export const useMarketTicks = (
    symbols: string[],
    enabled: boolean
): { ticks: Record<string, TTick>; unavailable: Record<string, string> } => {
    const [ticks, setTicks] = useState<Record<string, TTick>>({});
    const [unavailable, setUnavailable] = useState<Record<string, string>>({});
    const symbols_key = Array.from(new Set(symbols.filter(Boolean)))
        .sort()
        .join(',');

    useEffect(() => {
        setTicks({});
        setUnavailable({});
        if (!enabled || !symbols_key) return;

        let dirty = false;
        const buffer: Record<string, TTick> = {};
        const last_quotes: Record<string, number> = {};

        const cleanup = subscribeToLiveTicks(symbols_key.split(','), {
            onTick: tick => {
                const previous = last_quotes[tick.symbol];
                last_quotes[tick.symbol] = tick.price;
                buffer[tick.symbol] = {
                    quote: tick.price,
                    epoch: tick.epoch,
                    direction:
                        previous === undefined || tick.price === previous
                            ? 'flat'
                            : tick.price > previous
                              ? 'up'
                              : 'down',
                };
                dirty = true;
            },
            onError: (symbol, message) => {
                setUnavailable(current => ({ ...current, [symbol]: message }));
            },
        });

        const flush = window.setInterval(() => {
            if (!dirty) return;
            dirty = false;
            setTicks(current => ({ ...current, ...buffer }));
        }, 500);

        return () => {
            window.clearInterval(flush);
            cleanup();
        };
    }, [enabled, symbols_key]);

    return { ticks, unavailable };
};

/**
 * Real exchange rates for the display currency selector.
 *
 * The shared fetcher tries Deriv first and then falls back to
 * ExchangeRate-API and Frankfurter. The BTC rate comes from Coinbase.
 */
export const useFxRates = (): TRates => {
    const [rates, setRates] = useState<TRates>(() => {
        const cached = getCachedRates() ?? getAnyCachedRates();
        return cached
            ? {
                  per_usd: cached.per_usd,
                  updated_at: cached.updated_at,
                  status: 'ready',
                  source: cached.source,
                  cached: cached.cached,
              }
            : { per_usd: { USD: 1 }, updated_at: null, status: 'idle' };
    });

    useEffect(() => {
        let cancelled = false;
        const apply = (next: {
            per_usd: Record<string, number>;
            updated_at: number | null;
            source?: string;
            cached?: boolean;
        }) => {
            if (cancelled) return;
            setRates({
                per_usd: next.per_usd,
                updated_at: next.updated_at,
                status: 'ready',
                source: next.source,
                cached: next.cached,
            });
        };
        const on_rates = (event: Event) => {
            const detail = (event as CustomEvent<{ per_usd?: Record<string, number>; updated_at?: number | null }>)
                .detail;
            if (detail?.per_usd) apply({ per_usd: detail.per_usd, updated_at: detail.updated_at ?? Date.now() });
        };

        window.addEventListener(FX_RATES_EVENT, on_rates);
        setRates(current => ({ ...current, status: current.updated_at ? 'ready' : 'loading' }));

        const load = () =>
            fetchRates({
                api: api_base.api as { send?: (request: Record<string, unknown>) => Promise<unknown> } | null,
            })
                .then(apply)
                .catch(() => {
                    if (!cancelled) {
                        setRates(current => ({
                            ...current,
                            status: current.updated_at ? 'ready' : 'unavailable',
                        }));
                    }
                });

        load();
        const retry = window.setInterval(() => {
            if (!getCachedRates()) load();
        }, 60000);

        return () => {
            cancelled = true;
            window.clearInterval(retry);
            window.removeEventListener(FX_RATES_EVENT, on_rates);
        };
    }, []);

    return rates;
};

export type TDashboardTrade = {
    id: string;
    time: number | null;
    date_label: string;
    market: string;
    contract: string;
    stake: number;
    payout: number;
    profit: number;
    is_open: boolean;
};

/** Real contracts from the existing transactions store. */
export const useTrades = (): TDashboardTrade[] => {
    const { transactions } = useStore() ?? {};

    return useMemo(() => {
        if (!transactions?.transactions) return [];

        return transactions.transactions
            .filter(item => item.type === 'contract' && typeof item.data === 'object' && item.data !== null)
            .map(item => {
                const data = item.data as TContractInfo;
                const date = parseTradeDate(data.date_start);
                const opened = !data.is_completed;

                return {
                    id: String(data.contract_id ?? data.transaction_ids?.buy ?? `${data.date_start}-${data.buy_price}`),
                    time: date ? date.getTime() : null,
                    date_label: date ? date.toLocaleString() : '—',
                    market: (data.display_name as string) || (data.underlying as string) || '—',
                    contract: data.contract_type || '—',
                    stake: Number(data.buy_price ?? 0),
                    payout: Number(data.payout ?? 0),
                    profit: Number(data.profit ?? 0),
                    is_open: opened,
                };
            })
            .sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
    }, [transactions?.transactions]);
};

/** Record real balance values on this device, at most once a minute. */
export const useBalanceHistory = (loginid: string, balance: number, is_logged_in: boolean) => {
    const [samples, setSamples] = useState<TBalanceSample[]>(() => loadBalanceHistory(loginid));

    useEffect(() => {
        setSamples(loadBalanceHistory(loginid));
    }, [loginid]);

    useEffect(() => {
        if (!is_logged_in || !loginid || !Number.isFinite(balance)) return;

        setSamples(current => {
            const next = appendBalanceSample(current, balance);
            if (next === current) return current;
            saveBalanceHistory(loginid, next);
            return next;
        });
    }, [balance, is_logged_in, loginid]);

    return samples;
};

export type TSessionEvent = {
    id: string;
    time: number;
    label: string;
    tone: 'info' | 'success' | 'warning';
};

/**
 * Events this app really observed while it was open.
 * It does not invent connection or bot events.
 */
export const useSessionEvents = (connection_status: CONNECTION_STATUS, is_running: boolean) => {
    const [events, setEvents] = useState<TSessionEvent[]>([]);
    const previous_connection = useRef<CONNECTION_STATUS | null>(null);
    const previous_running = useRef<boolean | null>(null);

    const push = useCallback((label: string, tone: TSessionEvent['tone']) => {
        setEvents(current =>
            [
                { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, time: Date.now(), label, tone },
                ...current,
            ].slice(0, 12)
        );
    }, []);

    useEffect(() => {
        if (previous_connection.current === null) {
            previous_connection.current = connection_status;
            return;
        }
        if (previous_connection.current === connection_status) return;

        if (connection_status === CONNECTION_STATUS.OPENED) {
            push('Connection to Deriv restored', 'success');
        } else if (connection_status === CONNECTION_STATUS.CLOSED) {
            push('Connection to Deriv lost', 'warning');
        }
        previous_connection.current = connection_status;
    }, [connection_status, push]);

    useEffect(() => {
        if (previous_running.current === null) {
            previous_running.current = is_running;
            return;
        }
        if (previous_running.current === is_running) return;

        push(is_running ? 'Bot started' : 'Bot stopped', is_running ? 'success' : 'info');
        previous_running.current = is_running;
    }, [is_running, push]);

    return events;
};
