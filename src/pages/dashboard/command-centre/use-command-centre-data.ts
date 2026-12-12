import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useStore } from '@/hooks/useStore';
import type { TContractInfo } from '@/components/summary/summary-card.types';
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
    { symbol: 'BOOM300N', name: 'Boom 300 Index' },
    { symbol: 'BOOM500', name: 'Boom 500 Index' },
    { symbol: 'BOOM1000', name: 'Boom 1000 Index' },
    { symbol: 'CRASH300N', name: 'Crash 300 Index' },
    { symbol: 'CRASH500', name: 'Crash 500 Index' },
    { symbol: 'CRASH1000', name: 'Crash 1000 Index' },
];

export const MARKET_FAVOURITES_KEY = 'davies-market-favourites';
export const DISPLAY_CURRENCY_KEY = 'davies-display-currency';
export const FX_CACHE_KEY = 'davies-fx-rates';
const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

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
    const [symbols, setSymbols] = useState<TMarket[]>(() => {
        const live = (api_base.active_symbols ?? []) as Array<{
            symbol?: string;
            display_name?: string;
            market?: string;
            is_trading_suspended?: boolean;
        }>;
        return live.length
            ? live
                  .filter(item => item.market === 'synthetic_index' && item.symbol && item.display_name)
                  .map(item => ({ symbol: item.symbol as string, name: item.display_name as string }))
            : DEFAULT_MARKETS;
    });

    useEffect(() => {
        if (connection_status !== CONNECTION_STATUS.OPENED) return;

        const readSymbols = () => {
            const live = (api_base.active_symbols ?? []) as Array<{
                symbol?: string;
                display_name?: string;
                market?: string;
            }>;
            if (!live.length) return;
            const mapped = live
                .filter(item => item.market === 'synthetic_index' && item.symbol && item.display_name)
                .map(item => ({ symbol: item.symbol as string, name: item.display_name as string }));
            if (mapped.length) setSymbols(mapped.slice(0, 24));
        };

        readSymbols();
        const timer = window.setTimeout(readSymbols, 2500);
        return () => window.clearTimeout(timer);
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
export const useMarketTicks = (symbols: string[], enabled: boolean) => {
    const [ticks, setTicks] = useState<Record<string, TTick>>({});
    const symbols_key = symbols.join(',');
    const symbols_ref = useRef(symbols);
    symbols_ref.current = symbols;

    useEffect(() => {
        setTicks({});
        if (!enabled) return;

        const api = api_base.api as (NonNullable<typeof api_base.api> & {
            subscribe?: (request: { ticks: string }) => Promise<{ subscription?: { id: string } }>;
            forget?: (id: string) => Promise<unknown> | void;
        }) | null;
        if (!api || typeof api.subscribe !== 'function') return;

        let cancelled = false;
        let dirty = false;
        const subscription_ids: string[] = [];
        const buffer: Record<string, TTick> = {};
        const last_quotes: Record<string, number> = {};

        const listener = api.onMessage().subscribe((message: unknown) => {
            const response = message as { data?: { msg_type?: string; tick?: { symbol?: string; quote?: string; epoch?: number } } };
            const tick = response?.data?.tick;
            if (response?.data?.msg_type !== 'tick' || !tick?.symbol) return;

            const quote = Number(tick.quote);
            if (!Number.isFinite(quote)) return;

            const previous = last_quotes[tick.symbol];
            last_quotes[tick.symbol] = quote;
            buffer[tick.symbol] = {
                quote,
                epoch: Number(tick.epoch) || Math.floor(Date.now() / 1000),
                direction: previous === undefined || quote === previous ? 'flat' : quote > previous ? 'up' : 'down',
            };
            dirty = true;
        });

        const flush = window.setInterval(() => {
            if (!dirty) return;
            dirty = false;
            setTicks(current => ({ ...current, ...buffer }));
        }, 700);

        symbols_ref.current.forEach(symbol => {
            Promise.resolve(api.subscribe?.({ ticks: symbol }))
                .then(response => {
                    const id = response?.subscription?.id;
                    if (id && !cancelled) subscription_ids.push(id);
                })
                .catch(() => {
                    // A closed or blocked connection leaves the market empty.
                });
        });

        return () => {
            cancelled = true;
            window.clearInterval(flush);
            listener.unsubscribe();
            subscription_ids.forEach(id => {
                try {
                    api.forget?.(id);
                } catch {
                    // The socket may already be closed.
                }
            });
        };
    }, [enabled, symbols_key]);

    return ticks;
};

const readRatesCache = (): { per_usd: Record<string, number>; updated_at: number } | null => {
    try {
        const parsed = JSON.parse(window.localStorage.getItem(FX_CACHE_KEY) ?? 'null');
        if (!parsed || typeof parsed !== 'object') return null;
        if (typeof parsed.updated_at !== 'number' || typeof parsed.per_usd !== 'object') return null;
        if (Date.now() - parsed.updated_at > FX_CACHE_TTL_MS) return null;
        return parsed;
    } catch {
        return null;
    }
};

/**
 * Real exchange rates for the display currency selector.
 *
 * Fiat rates come from the Frankfurter API (European Central Bank data).
 * The BTC rate comes from Coinbase. USDT is shown at the USD rate and is
 * marked as an estimate. When the network is blocked, no rate is invented.
 */
export const useFxRates = (): TRates => {
    const [rates, setRates] = useState<TRates>(() => {
        const cached = readRatesCache();
        return cached
            ? { per_usd: cached.per_usd, updated_at: cached.updated_at, status: 'ready' }
            : { per_usd: { USD: 1, USDT: 1 }, updated_at: null, status: 'idle' };
    });

    useEffect(() => {
        let cancelled = false;
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 7000);

        setRates(current => ({ ...current, status: current.updated_at ? 'ready' : 'loading' }));

        const load = async () => {
            const per_usd: Record<string, number> = { USD: 1, USDT: 1 };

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

            if (cancelled) return;

            const has_real_rates = Object.keys(per_usd).length > 3;
            const next: TRates = {
                per_usd,
                updated_at: has_real_rates ? Date.now() : null,
                status: has_real_rates ? 'ready' : 'unavailable',
            };
            setRates(next);

            if (has_real_rates) {
                try {
                    window.localStorage.setItem(
                        FX_CACHE_KEY,
                        JSON.stringify({ per_usd, updated_at: next.updated_at })
                    );
                } catch {
                    // Storage can be blocked.
                }
            }
        };

        load()
            .catch(() => {
                if (!cancelled) setRates(current => ({ ...current, status: 'unavailable' }));
            })
            .finally(() => window.clearTimeout(timeout));

        return () => {
            cancelled = true;
            window.clearTimeout(timeout);
            controller.abort();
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
        setEvents(current => [
            { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, time: Date.now(), label, tone },
            ...current,
        ].slice(0, 12));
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
