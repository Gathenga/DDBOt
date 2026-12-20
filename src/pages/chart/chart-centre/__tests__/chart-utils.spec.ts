import {
    cleanMarketName,
    filterMarkets,
    formatPrice,
    getConnectionText,
    getDataStateText,
    getFavouritesKey,
    getMarketGroups,
    isSupportedChartType,
    isSupportedTimeframe,
    loadFavourites,
    normaliseMarkets,
    saveFavourites,
    TChartMarket,
    timeframeLabel,
    toggleFavourite,
} from '../chart-utils';

const markets: TChartMarket[] = [
    {
        symbol: '1HZ100V',
        name: 'Volatility 100 (1s) Index',
        market: 'synthetic_index',
        market_label: 'Synthetic indices',
        submarket: 'random_index',
        is_open: true,
        pip: 0.01,
    },
    {
        symbol: 'frxEURUSD',
        name: 'EUR/USD',
        market: 'forex',
        market_label: 'Forex',
        submarket: 'major_pairs',
        is_open: true,
        pip: 0.0001,
    },
    {
        symbol: 'R_10',
        name: 'Volatility 10 Index',
        market: 'synthetic_index',
        market_label: 'Synthetic indices',
        submarket: 'random_index',
        is_open: false,
        pip: 0.001,
    },
];

describe('chart market helpers', () => {
    beforeEach(() => window.localStorage.clear());

    it('normalises the Deriv active symbols list', () => {
        const result = normaliseMarkets([
            { symbol: 'R_10', display_name: 'Volatility 10 Index', market: 'synthetic_index', pip: 0.001 },
            null,
            { no_symbol: true },
        ]);
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({ symbol: 'R_10', name: 'Volatility 10 Index' });
        expect(normaliseMarkets(null)).toEqual([]);
    });

    it('maps Options API symbol fields and removes a duplicated symbol suffix', () => {
        const result = normaliseMarkets([
            {
                underlying_symbol: 'WLDAUD',
                underlying_symbol_name: 'AUD BasketWLDAUD',
                market: 'synthetic_index',
                pip_size: 0.001,
                exchange_is_open: 1,
                is_trading_suspended: 0,
            },
            {
                underlying_symbol: 'WLDAUD',
                underlying_symbol_name: 'AUD Basket',
                market: 'synthetic_index',
                pip_size: 0.001,
                exchange_is_open: 1,
                is_trading_suspended: 0,
            },
            {
                underlying_symbol: 'BOOM150N',
                underlying_symbol_name: 'Boom 150 Index',
                market: 'synthetic_index',
                exchange_is_open: 1,
                is_trading_suspended: 1,
            },
        ]);
        expect(result).toHaveLength(2);
        expect(result.find(item => item.symbol === 'WLDAUD')).toMatchObject({
            name: 'AUD Basket',
            pip: 0.001,
            is_open: true,
            is_suspended: false,
        });
        expect(result.find(item => item.symbol === 'BOOM150N')).toMatchObject({
            name: 'Boom 150 Index',
            is_suspended: true,
        });
        expect(cleanMarketName('EUR BasketWLDEUR', 'WLDEUR')).toBe('EUR Basket');
    });

    it('searches by name, symbol or market and keeps favourites first', () => {
        expect(filterMarkets(markets, { query: 'volatility' })).toHaveLength(2);
        expect(filterMarkets(markets, { query: 'eurusd' })[0].symbol).toBe('frxEURUSD');
        expect(filterMarkets(markets, { query: 'forex' })[0].symbol).toBe('frxEURUSD');
        const sorted = filterMarkets(markets, { favourites: ['R_10'] });
        expect(sorted[0].symbol).toBe('R_10');
    });

    it('filters by market and favourites only', () => {
        expect(filterMarkets(markets, { market: 'forex' })).toHaveLength(1);
        expect(filterMarkets(markets, { only_favourites: true, favourites: ['R_10'] })).toHaveLength(1);
        expect(filterMarkets(markets, { only_favourites: true, favourites: [] })).toHaveLength(0);
    });

    it('groups markets for the category filter', () => {
        expect(getMarketGroups(markets)).toEqual([
            { value: 'forex', label: 'Forex', count: 1 },
            { value: 'synthetic_index', label: 'Synthetic indices', count: 2 },
        ]);
    });

    it('stores favourites per account', () => {
        saveFavourites('CR123', ['R_10']);
        toggleFavourite('CR123', '1HZ100V');
        expect(loadFavourites('CR123')).toEqual(['R_10', '1HZ100V']);
        toggleFavourite('CR123', 'R_10');
        expect(loadFavourites('CR123')).toEqual(['1HZ100V']);
        expect(loadFavourites('CR456')).toEqual([]);
        expect(getFavouritesKey()).toContain('guest');
    });

    it('accepts only supported timeframes and chart types', () => {
        expect(isSupportedTimeframe(60)).toBe(true);
        expect(isSupportedTimeframe(86400)).toBe(true);
        expect(isSupportedTimeframe(7)).toBe(false);
        expect(timeframeLabel(900)).toBe('15m');
        expect(timeframeLabel(undefined)).toBe('—');
        expect(isSupportedChartType('candle')).toBe(true);
        expect(isSupportedChartType('mountain')).toBe(true);
        expect(isSupportedChartType('heatmap')).toBe(false);
    });

    it('describes connection states honestly', () => {
        expect(getConnectionText('opened')).toMatchObject({ tone: 'live', label: 'Connected' });
        expect(getConnectionText('connecting')).toMatchObject({ tone: 'warn' });
        expect(getConnectionText('closed')).toMatchObject({ tone: 'down' });
        expect(getConnectionText(undefined).label).toBe('Unknown');
    });

    it('describes empty and stale data states', () => {
        expect(getDataStateText({ connected: false, symbol: 'R_10' })).toMatch(/unavailable offline/);
        expect(getDataStateText({ connected: true, symbol: 'R_10' })).toBe('Waiting for the first tick.');
        expect(getDataStateText({ connected: true, symbol: 'R_10', has_tick: true })).toMatch(/Live ticks/);
        expect(getDataStateText({ connected: true, symbol: 'R_10', has_tick: true, stale: true })).toMatch(/stale/);
        expect(getDataStateText({ connected: true, symbol: 'R_10', market_open: false })).toMatch(/closed/);
        expect(getDataStateText({ connected: true })).toMatch(/No market selected/);
    });

    it('formats a price from the market pip size', () => {
        expect(formatPrice(1234.5678, 0.01)).toBe('1234.57');
        expect(formatPrice(1.23456, 0.0001)).toBe('1.2346');
        expect(formatPrice(undefined, 0.01)).toBe('—');
    });
});
