export type TChartMarket = {
    symbol: string;
    name: string;
    market: string;
    market_label: string;
    submarket: string;
    is_open: boolean;
    pip: number;
};

export type TChartLastTick = {
    price: number;
    epoch: number;
};

export const TIMEFRAMES = [
    { label: '1m', value: 60 },
    { label: '5m', value: 300 },
    { label: '15m', value: 900 },
    { label: '1h', value: 3600 },
    { label: '4h', value: 14400 },
    { label: '1d', value: 86400 },
] as const;

export const CHART_TYPES = [
    { label: 'Candles', value: 'candle' },
    { label: 'Line', value: 'line' },
    { label: 'Area', value: 'mountain' },
] as const;

const MARKET_LABELS: Record<string, string> = {
    synthetic_index: 'Synthetic indices',
    forex: 'Forex',
    indices: 'Stock indices',
    commodities: 'Commodities',
    cryptocurrency: 'Cryptocurrencies',
    stocks: 'Stocks',
};

export const marketLabel = (market: string): string =>
    MARKET_LABELS[market] ?? market.replace(/_/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());

export const normaliseMarkets = (active_symbols: unknown[] | null | undefined): TChartMarket[] => {
    if (!Array.isArray(active_symbols)) return [];
    return active_symbols
        .filter(
            (item): item is Record<string, unknown> =>
                !!item && typeof item === 'object' && typeof (item as { symbol?: unknown }).symbol === 'string'
        )
        .map(item => {
            const market = String(item.market ?? '');
            return {
                symbol: String(item.symbol),
                name: String(item.display_name ?? item.symbol),
                market,
                market_label: marketLabel(market),
                submarket: String(item.submarket ?? ''),
                is_open: item.exchange_is_open === true || item.exchange_is_open === 1,
                pip: Number(item.pip ?? 0),
            };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
};

export const getMarketGroups = (markets: TChartMarket[]): Array<{ value: string; label: string; count: number }> => {
    const counts = new Map<string, number>();
    markets.forEach(market => counts.set(market.market, (counts.get(market.market) ?? 0) + 1));
    return Array.from(counts.entries())
        .map(([value, count]) => ({ value, label: marketLabel(value), count }))
        .sort((a, b) => a.label.localeCompare(b.label));
};

export const filterMarkets = (
    markets: TChartMarket[],
    options: { query?: string; market?: string; favourites?: string[]; only_favourites?: boolean }
): TChartMarket[] => {
    const query = (options.query ?? '').trim().toLowerCase();
    const favourites = options.favourites ?? [];
    return markets
        .filter(market => (options.market && options.market !== 'all' ? market.market === options.market : true))
        .filter(market => (options.only_favourites ? favourites.includes(market.symbol) : true))
        .filter(
            market =>
                !query ||
                market.name.toLowerCase().includes(query) ||
                market.symbol.toLowerCase().includes(query) ||
                market.market_label.toLowerCase().includes(query)
        )
        .sort((a, b) => {
            const a_favourite = favourites.includes(a.symbol) ? 0 : 1;
            const b_favourite = favourites.includes(b.symbol) ? 0 : 1;
            if (a_favourite !== b_favourite) return a_favourite - b_favourite;
            return a.name.localeCompare(b.name);
        });
};

export const getFavouritesKey = (loginid?: string): string => `davies-chart-favourites:${loginid || 'guest'}`;

export const loadFavourites = (loginid?: string): string[] => {
    try {
        const raw = window.localStorage.getItem(getFavouritesKey(loginid));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch {
        return [];
    }
};

export const saveFavourites = (loginid: string | undefined, symbols: string[]): string[] => {
    const unique = Array.from(new Set(symbols));
    try {
        window.localStorage.setItem(getFavouritesKey(loginid), JSON.stringify(unique));
    } catch {
        // The list still works for this session when storage is full.
    }
    return unique;
};

export const toggleFavourite = (loginid: string | undefined, symbol: string): string[] => {
    const current = loadFavourites(loginid);
    const next = current.includes(symbol) ? current.filter(item => item !== symbol) : [...current, symbol];
    return saveFavourites(loginid, next);
};

export const timeframeLabel = (granularity: number | undefined): string =>
    TIMEFRAMES.find(item => item.value === granularity)?.label ?? (granularity ? `${granularity}s` : '—');

export const isSupportedTimeframe = (granularity: number): boolean =>
    TIMEFRAMES.some(item => item.value === granularity);

export const isSupportedChartType = (chart_type: string): boolean =>
    CHART_TYPES.some(item => item.value === chart_type);

export type TConnectionText = {
    label: string;
    tone: 'live' | 'warn' | 'down';
    detail: string;
};

export const getConnectionText = (status: string | undefined): TConnectionText => {
    switch (status) {
        case 'opened':
            return { label: 'Connected', tone: 'live', detail: 'Live Deriv data is available.' };
        case 'connecting':
            return { label: 'Connecting', tone: 'warn', detail: 'Waiting for the Deriv connection.' };
        case 'closed':
            return { label: 'Disconnected', tone: 'down', detail: 'The Deriv connection is closed.' };
        default:
            return { label: 'Unknown', tone: 'warn', detail: 'The connection state is not known yet.' };
    }
};

export const getDataStateText = (options: {
    connected: boolean;
    symbol?: string;
    market_open?: boolean;
    has_tick?: boolean;
}): string => {
    if (!options.symbol) return 'No market selected.';
    if (!options.connected) return 'Chart data is unavailable offline. A last-known tick may be out of date.';
    if (options.market_open === false) return 'This market is currently closed. The chart shows the last available data.';
    if (!options.has_tick) return 'Waiting for the first tick.';
    return 'Live ticks are streaming into the chart.';
};

export const formatPrice = (price: number | undefined, pip: number): string => {
    if (price === undefined || !Number.isFinite(price)) return '—';
    const decimals = pip > 0 && pip < 1 ? Math.min(8, Math.round(-Math.log10(pip))) : 2;
    return price.toFixed(decimals);
};

export const formatTickTime = (epoch: number | undefined): string => {
    if (!epoch) return '—';
    return new Date(epoch * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};
