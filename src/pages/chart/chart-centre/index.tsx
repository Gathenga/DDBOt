import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import chart_api from '@/external/bot-skeleton/services/api/chart-api';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import ChartWrapper from '../chart-wrapper';
import ChartInfoPanel from './chart-info-panel';
import ChartMarketsPanel from './chart-markets-panel';
import {
    CHART_TYPES,
    filterMarkets,
    getConnectionText,
    getDataStateText,
    loadFavourites,
    normaliseMarkets,
    TChartLastTick,
    TChartMarket,
    TIMEFRAMES,
    timeframeLabel,
    toggleFavourite,
} from './chart-utils';
import './chart-centre.scss';

const ChartCentre = observer(() => {
    const { chart_store, client } = useStore();
    const { connectionStatus } = useApiBase();
    const {
        chart_type,
        granularity,
        onSymbolChange,
        symbol,
        updateChartType,
        updateGranularity,
        is_chart_loading,
    } = chart_store;

    const [query, setQuery] = React.useState('');
    const [market, setMarket] = React.useState('all');
    const [only_favourites, setOnlyFavourites] = React.useState(false);
    const [is_markets_open, setMarketsOpen] = React.useState(false);
    const [is_fullscreen, setFullscreen] = React.useState(false);
    const [favourites, setFavourites] = React.useState<string[]>(() => loadFavourites(client?.loginid));
    const [last_tick, setLastTick] = React.useState<TChartLastTick | null>(null);
    const [tick_state, setTickState] = React.useState<'idle' | 'loading' | 'ready' | 'empty'>('idle');
    const [markets, setMarkets] = React.useState<TChartMarket[]>(() => normaliseMarkets(api_base.active_symbols));

    const safe_symbol = symbol && symbol !== 'na' ? symbol : undefined;
    const selected_market = markets.find(item => item.symbol === safe_symbol);
    const is_connected = connectionStatus === CONNECTION_STATUS.OPENED;
    const connection = getConnectionText(connectionStatus);

    React.useEffect(() => {
        setFavourites(loadFavourites(client?.loginid));
    }, [client?.loginid]);

    // The active symbol list arrives after the socket opens. Keep the panel in
    // sync without opening a second subscription of our own.
    React.useEffect(() => {
        let cancelled = false;
        const sync = () => {
            if (!cancelled) setMarkets(normaliseMarkets(api_base.active_symbols));
        };
        sync();
        api_base.active_symbols_promise?.then(sync).catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [connectionStatus]);

    // Pick a real market when the stored symbol is missing or invalid.
    React.useEffect(() => {
        if (!markets.length) return;
        if (safe_symbol && markets.some(item => item.symbol === safe_symbol)) return;
        const preferred =
            markets.find(item => favourites.includes(item.symbol) && item.is_open) ??
            markets.find(item => item.symbol === '1HZ100V' && item.is_open) ??
            markets.find(item => item.market === 'synthetic_index' && item.is_open) ??
            markets[0];
        if (preferred) onSymbolChange(preferred.symbol);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [markets, safe_symbol]);

    React.useEffect(() => {
        let cancelled = false;
        setLastTick(null);
        setTickState('idle');
        if (!safe_symbol) return;
        const api = chart_api.api;
        if (!api || !is_connected) {
            setTickState('empty');
            return;
        }
        setTickState('loading');
        api.send({ ticks_history: safe_symbol, count: 1, end: 'latest', style: 'ticks' })
            .then((response: { history?: { prices?: number[]; times?: number[] } }) => {
                if (cancelled) return;
                const price = response?.history?.prices?.[0];
                const epoch = response?.history?.times?.[0];
                if (typeof price === 'number') {
                    setLastTick({ price, epoch: epoch ?? Math.floor(Date.now() / 1000) });
                    setTickState('ready');
                } else {
                    setTickState('empty');
                }
            })
            .catch(() => {
                if (!cancelled) setTickState('empty');
            });
        return () => {
            cancelled = true;
        };
    }, [safe_symbol, is_connected]);

    React.useEffect(() => {
        if (!is_fullscreen) return;
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setFullscreen(false);
        };
        window.addEventListener('keydown', on_key);
        const timer = window.setTimeout(() => window.dispatchEvent(new Event('resize')), 60);
        return () => {
            window.removeEventListener('keydown', on_key);
            window.clearTimeout(timer);
            window.setTimeout(() => window.dispatchEvent(new Event('resize')), 60);
        };
    }, [is_fullscreen]);

    const selectMarket = (next_symbol: string) => {
        if (next_symbol === symbol) {
            setMarketsOpen(false);
            return;
        }
        onSymbolChange(next_symbol);
        setMarketsOpen(false);
    };

    const onFavourite = (next_symbol: string) => {
        setFavourites(toggleFavourite(client?.loginid, next_symbol));
    };

    const resetChart = () => {
        updateGranularity(60);
        updateChartType('candle');
    };

    const visible_count = filterMarkets(markets, {
        query,
        market,
        favourites,
        only_favourites,
    }).length;

    return (
        <section
            className={classNames('chart-centre', {
                'chart-centre--fullscreen': is_fullscreen,
            })}
            aria-label={localize('Charts workspace')}
        >
            <header className='chart-centre__bar'>
                <button
                    type='button'
                    className='chart-centre__markets-toggle'
                    onClick={() => setMarketsOpen(!is_markets_open)}
                    aria-expanded={is_markets_open}
                >
                    {localize('Markets')} ({visible_count})
                </button>

                <div className='chart-centre__current'>
                    <span className='chart-centre__name'>{selected_market?.name ?? safe_symbol ?? localize('No market')}</span>
                    <span className='chart-centre__symbol'>{selected_market?.symbol ?? '—'}</span>
                    <button
                        type='button'
                        className={`chart-centre__star ${
                            safe_symbol && favourites.includes(safe_symbol) ? 'is-active' : ''
                        }`}
                        aria-label={
                            safe_symbol && favourites.includes(safe_symbol)
                                ? localize('Remove from favourites')
                                : localize('Add to favourites')
                        }
                        aria-pressed={!!safe_symbol && favourites.includes(safe_symbol)}
                        onClick={() => safe_symbol && onFavourite(safe_symbol)}
                        disabled={!safe_symbol}
                    >
                        {safe_symbol && favourites.includes(safe_symbol) ? '★' : '☆'}
                    </button>
                </div>

                <div className='chart-centre__group' role='group' aria-label={localize('Timeframe')}>
                    {TIMEFRAMES.map(item => (
                        <button
                            key={item.value}
                            type='button'
                            className={`chart-centre__option ${granularity === item.value ? 'is-active' : ''}`}
                            aria-pressed={granularity === item.value}
                            onClick={() => updateGranularity(item.value)}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>

                <div className='chart-centre__group' role='group' aria-label={localize('Chart type')}>
                    {CHART_TYPES.map(item => (
                        <button
                            key={item.value}
                            type='button'
                            className={`chart-centre__option ${chart_type === item.value ? 'is-active' : ''}`}
                            aria-pressed={chart_type === item.value}
                            onClick={() => updateChartType(item.value)}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>

                <div className='chart-centre__actions'>
                    <span className='chart-centre__hint'>
                        {localize('Indicators: use the fx button in the chart toolbar.')}
                    </span>
                    <button type='button' className='chart-centre__button' onClick={resetChart}>
                        {localize('Reset')}
                    </button>
                    <button
                        type='button'
                        className={classNames('chart-centre__button', { 'is-active': is_fullscreen })}
                        aria-pressed={is_fullscreen}
                        onClick={() => setFullscreen(!is_fullscreen)}
                    >
                        {is_fullscreen ? localize('Exit full screen') : localize('Full screen')}
                    </button>
                </div>

                <span className={`chart-centre__status is-${connection.tone}`} title={connection.detail}>
                    <span className='chart-centre__status-dot' />
                    {connection.label}
                </span>
            </header>

            <div className='chart-centre__body'>
                <div
                    className={classNames('chart-centre__sidebar', {
                        'is-open': is_markets_open,
                    })}
                >
                    <ChartMarketsPanel
                        markets={markets}
                        favourites={favourites}
                        selected_symbol={safe_symbol}
                        query={query}
                        onQueryChange={setQuery}
                        market={market}
                        onMarketChange={setMarket}
                        only_favourites={only_favourites}
                        onOnlyFavouritesChange={setOnlyFavourites}
                        onSelect={selectMarket}
                        onToggleFavourite={onFavourite}
                        connected={is_connected}
                        loading={!markets.length && connectionStatus === CONNECTION_STATUS.UNKNOWN}
                    />
                    <ChartInfoPanel
                        market={selected_market}
                        symbol={safe_symbol}
                        granularity={granularity}
                        chart_type={chart_type}
                        connection_label={connection.label}
                        connection_tone={connection.tone}
                        data_text={getDataStateText({
                            connected: is_connected,
                            symbol: safe_symbol,
                            market_open: selected_market?.is_open,
                            has_tick: tick_state === 'ready',
                        })}
                        last_tick={last_tick}
                    />
                </div>

                <div className='chart-centre__main'>
                    {!is_connected && (
                        <div className='chart-centre__banner' role='status'>
                            <strong>{localize('Deriv is not connected.')}</strong>{' '}
                            {localize('The chart cannot load live data until the connection returns.')}
                        </div>
                    )}
                    {is_chart_loading && (
                        <div className='chart-centre__loading' role='status'>
                            <span className='chart-centre__spinner' aria-hidden='true' />
                            {localize('Loading the chart...')}
                        </div>
                    )}
                    <div className='chart-centre__chart' data-testid='chart-centre-chart'>
                        <ChartWrapper show_digits_stats={false} />
                    </div>
                    <footer className='chart-centre__foot'>
                        <span>
                            {localize('Chart library: Deriv SmartCharts, built on the TradingView Charting Library.')}
                        </span>
                        <span>
                            {localize('Timeframe')}: {timeframeLabel(granularity)}
                        </span>
                        <span>{localize('Scroll to zoom and drag to pan the chart.')}</span>
                    </footer>
                </div>
            </div>
        </section>
    );
});

export default ChartCentre;
