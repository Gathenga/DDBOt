import { api_base } from '@/external/bot-skeleton';

export type TTickData = {
    prices: number[];
    times: number[];
    decimals: number;
};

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
 * Ask Deriv for real recent ticks. The request goes through the existing
 * WebSocket. No new socket and no subscription are created here.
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
        error?: { message?: string };
    };

    if (response?.error) throw new Error(response.error.message || 'Deriv did not return tick data.');
    const prices = Array.isArray(response?.history?.prices) ? response.history.prices : [];
    const times = Array.isArray(response?.history?.times) ? response.history.times : [];
    if (!prices.length) throw new Error('Deriv returned no ticks for this market.');

    const data: TTickData = { prices, times, decimals: readDecimals(symbol) };
    cache.set(key, { at: Date.now(), data });
    return data;
};

export const clearTickCache = () => cache.clear();
