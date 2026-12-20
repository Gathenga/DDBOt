import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import chart_api from '@/external/bot-skeleton/services/api/chart-api';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { subscribeToLiveTicks, TLiveTickStatus } from '@/utils/live-ticks';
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
    timeframeLabel,
    TIMEFRAMES,
    toggleFavourite,
} from './chart-utils';
import './chart-centre.scss';

const ChartCentre = observer(() => {
    const { chart_store, client } = useStore();
    const { connectionStatus } = useApiBase();
    const { chart_type, granularity, onSymbolChange, symbol, updateChartType, updateGranularity, is_chart_loading } =
        chart_store;

    const [query, setQuery] = React.useState('');
    const [market, setMarket] = React.useState('all');
    const [only_favourites, setOnlyFavourites] = React.useState(false);
    const [is_markets_open, setMarketsOpen] = React.useState(false);
    const [is_fullscreen, setFullscreen] = React.useState(false);
    const [favourites, setFavourites] = React.useState<string[]>(() => loadFavourites(client?.loginid));
    const [last_tick, setLastTick] = React.useState<TChartLastTick | null>(null);
    const [tick_state, setTickState] = React.useState<'idle' | 'loading' | 'ready' | 'empty'>('idle');
    const [feed_status, setFeedStatus] = React.useState<TLiveTickStatus>('disconnected');
    const [last_tick_at, setLastTickAt] = React.useState<number | null>(null);
    const [clock, setClock] = React.useState(() => Date.now());
    const [markets, setMarkets] = React.useState<TChartMarket[]>(() => normaliseMarkets(api_base.active_symbols));

    const safe_symbol = symbol && symbol !== 'na' ? symbol : undefined;
    const selected_market = markets.find(item => item.symbol === safe_symbol);
    const is_connected = connectionStatus === CONNECTION_STATUS.OPENED;
    const STALE_AFTER_MS = 15000;
    const is_stale = tick_state === 'ready' && last_tick_at !== null && clock - last_tick_at > STALE_AFTER_MS;
    const base_connection = getConnectionText(connectionStatus);
    // The badge must describe the market data stream, not only the socket.
    const connection =
        !is_connected || feed_status === 'disconnected'
            ? { label: 'DISCONNECTED', tone: 'down' as const, detail: 'No live market data is arriving.' }
            : is_stale
              ? {
                    label: 'RECONNECTING',
                    tone: 'warn' as const,
                    detail: 'Market data is stale. The last price is not live. Reconnecting to the feed.',
                }
              : feed_status === 'live' && tick_state === 'ready'
                ? { label: 'LIVE', tone: 'live' as const, detail: 'Live Deriv ticks are arriving for this market.' }
                : {
                      label: 'RECONNECTING',
                      tone: 'warn' as const,
                      detail: base_connection.detail || 'Waiting for fresh live ticks.',
                  };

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
        let has_tick = false;
        setLastTick(null);
        setTickState('idle');
        setLastTickAt(null);
        setFeedStatus(is_connected && safe_symbol ? 'connecting' : 'disconnected');
        if (!safe_symbol) return;
        if (!chart_api.api || !is_connected) {
            setTickState('empty');
            return;
        }
        setTickState('loading');
        // A real stream replaces the old one-shot request. The shared manager
        // keeps one subscription per symbol and restores it after a reconnect.
        const cleanup = subscribeToLiveTicks([safe_symbol], {
            onTick: tick => {
                if (cancelled) return;
                has_tick = true;
                setLastTick({ price: tick.price, epoch: tick.time });
                setTickState('ready');
                setLastTickAt(Date.now());
                setFeedStatus('live');
                setClock(Date.now());
            },
            onError: () => {
                if (!cancelled) setFeedStatus('reconnecting');
            },
            onStatus: (_symbol, status) => {
                if (cancelled) return;
                // Show LIVE only after a valid tick arrived for this market.
                if (status === 'live') setFeedStatus(has_tick ? 'live' : 'connecting');
                else setFeedStatus(status);
            },
        });
        return () => {
            cancelled = true;
            cleanup();
        };
    }, [safe_symbol, is_connected]);

    React.useEffect(() => {
        const timer = window.setInterval(() => setClock(Date.now()), 2000);
        return () => window.clearInterval(timer);
    }, []);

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
                    <span className='chart-centre__name'>
                        {selected_market?.name ?? safe_symbol ?? localize('No market')}
                    </span>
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
                            stale: is_stale,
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
                    {is_connected && is_stale && (
                        <div className='chart-centre__banner' role='status' data-testid='chart-stale-banner'>
                            <strong>{localize('Market data is stale.')}</strong>{' '}
                            {localize(
                                'The last price is old and is not live. Reconnecting to the Deriv feed for this market.'
                            )}
                        </div>
                    )}
                    {is_connected && !is_stale && feed_status === 'reconnecting' && (
                        <div className='chart-centre__banner' role='status' data-testid='chart-reconnecting-banner'>
                            <strong>{localize('Reconnecting the market feed.')}</strong>{' '}
                            {localize('Fresh ticks will return when Deriv confirms the subscription.')}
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
