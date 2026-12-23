import React from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { useLiveTicks } from '@/pages/analysis-centre/analysis-api';
import { calculateDigitStats, digitsFromPrices } from '@/pages/analysis-centre/analysis-utils';
import { getBotBlockly } from '../blockly-access';
import './analytics-shortcut.scss';

/**
 * Live digit analysis shortcut for the Bot Builder toolbar.
 *
 * It follows the market that the Bot Builder trade definition uses and shows
 * real Deriv ticks only: 1,000-tick rolling window, live updates and a colour
 * ranking of the ten digits. It shares the global live tick subscription, so
 * it never opens a second WebSocket connection.
 */

const WINDOW_SIZE = 1000;

const readBotBuilderSymbol = (fallback?: string): string => {
    try {
        const workspace = getBotBlockly()?.derivWorkspace as unknown as
            | { getAllBlocks?: () => Array<{ type: string; getFieldValue?: (name: string) => string }> }
            | undefined;
        const block = workspace?.getAllBlocks?.().find(item => item.type === 'trade_definition_market');
        const value = block?.getFieldValue?.('SYMBOL_LIST');
        if (value && value !== 'na') return String(value);
    } catch {
        // The workspace is not ready yet. Use the chart store symbol below.
    }
    if (fallback) return fallback;
    return api_base.active_symbols?.[0]?.symbol ? String(api_base.active_symbols[0].symbol) : '';
};

type TRankRole = 'most' | 'second' | 'third' | 'second-least' | 'least' | 'neutral';

/**
 * Rank digits by real count. Tied digits share one rank and one colour.
 * The most frequent group is GREEN, then BLUE, then PURPLE. The least frequent
 * group is RED and the second least frequent group is YELLOW.
 */
const rankDigits = (counts: number[]): { roles: TRankRole[]; order: number[] } => {
    const distinct = Array.from(new Set(counts)).sort((a, b) => b - a);
    const roles: TRankRole[] = counts.map(() => 'neutral');
    if (distinct.length > 1) {
        counts.forEach((count, digit) => {
            const index = distinct.indexOf(count);
            if (index === 0) roles[digit] = 'most';
            else if (index === 1) roles[digit] = 'second';
            else if (index === 2) roles[digit] = 'third';
            else if (index === distinct.length - 1) roles[digit] = 'least';
            else if (index === distinct.length - 2) roles[digit] = 'second-least';
        });
    }
    const order = counts
        .map((count, digit) => ({ count, digit }))
        .sort((a, b) => b.count - a.count || a.digit - b.digit)
        .map(item => item.digit);
    return { roles, order };
};

const ROLE_LABEL: Record<TRankRole, string> = {
    most: 'Most frequent',
    second: '2nd most frequent',
    third: '3rd most frequent',
    'second-least': '2nd least frequent',
    least: 'Least frequent',
    neutral: 'Middle frequency',
};

const STATUS_LABEL: Record<string, string> = {
    connecting: 'CONNECTING',
    live: 'LIVE',
    reconnecting: 'RECONNECTING',
    disconnected: 'DISCONNECTED',
};

const FourDotsIcon = () => (
    <svg viewBox='0 0 24 24' width='20' height='20' aria-hidden='true' focusable='false'>
        <defs>
            <radialGradient id='bb-dot-green' cx='35%' cy='30%' r='75%'>
                <stop offset='0%' stopColor='#d1fae5' />
                <stop offset='45%' stopColor='#22c55e' />
                <stop offset='100%' stopColor='#15803d' />
            </radialGradient>
            <radialGradient id='bb-dot-blue' cx='35%' cy='30%' r='75%'>
                <stop offset='0%' stopColor='#dbeafe' />
                <stop offset='45%' stopColor='#3b82f6' />
                <stop offset='100%' stopColor='#1d4ed8' />
            </radialGradient>
            <radialGradient id='bb-dot-purple' cx='35%' cy='30%' r='75%'>
                <stop offset='0%' stopColor='#f3e8ff' />
                <stop offset='45%' stopColor='#a855f7' />
                <stop offset='100%' stopColor='#7e22ce' />
            </radialGradient>
            <radialGradient id='bb-dot-red' cx='35%' cy='30%' r='75%'>
                <stop offset='0%' stopColor='#fee2e2' />
                <stop offset='45%' stopColor='#ef4444' />
                <stop offset='100%' stopColor='#b91c1c' />
            </radialGradient>
        </defs>
        <circle cx='7.2' cy='7.2' r='3.1' fill='url(#bb-dot-green)' />
        <circle cx='16.8' cy='7.2' r='3.1' fill='url(#bb-dot-blue)' />
        <circle cx='7.2' cy='16.8' r='3.1' fill='url(#bb-dot-purple)' />
        <circle cx='16.8' cy='16.8' r='3.1' fill='url(#bb-dot-red)' />
    </svg>
);

const AnalyticsShortcut = observer(() => {
    const { chart_store } = useStore();
    const [is_open, setOpen] = React.useState(false);
    const [symbol, setSymbol] = React.useState('');

    React.useEffect(() => {
        if (!is_open) return;
        const sync = () => {
            const next = readBotBuilderSymbol(chart_store?.symbol);
            setSymbol(current => (current === next ? current : next));
        };
        sync();
        const timer = window.setInterval(sync, 800);
        return () => window.clearInterval(timer);
    }, [is_open, chart_store?.symbol]);

    React.useEffect(() => {
        if (!is_open) return;
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setOpen(false);
        };
        window.addEventListener('keydown', on_key);
        return () => window.removeEventListener('keydown', on_key);
    }, [is_open]);

    const { data, loading, error, is_live, connection_status } = useLiveTicks(symbol, WINDOW_SIZE, is_open && !!symbol);
    const stats = React.useMemo(() => {
        if (!data) return null;
        return calculateDigitStats(digitsFromPrices(data.prices, data.decimals), data.times);
    }, [data]);
    const ranking = React.useMemo(() => (stats ? rankDigits(stats.counts) : null), [stats]);
    const max_count = React.useMemo(() => (stats ? Math.max(1, ...stats.counts) : 1), [stats]);
    const last_price = data?.prices?.length ? data.prices[data.prices.length - 1] : null;
    const last_time = data?.times?.length ? data.times[data.times.length - 1] : null;
    const market = api_base.active_symbols?.find(item => item.symbol === symbol);
    const market_name = (market as { display_name?: string } | undefined)?.display_name || symbol || 'No market selected';
    const status_text = STATUS_LABEL[connection_status] || String(connection_status || 'DISCONNECTED').toUpperCase();

    return (
        <>
            <button
                type='button'
                className={`toolbar__icon toolbar__analysis-trigger${is_open ? ' is-active' : ''}`}
                title='Live digit analysis for the Bot Builder market'
                aria-label='Open live digit analysis'
                aria-expanded={is_open}
                onClick={() => setOpen(open => !open)}
                data-testid='dt_toolbar_analysis_shortcut'
            >
                <FourDotsIcon />
            </button>
            {is_open && (
                <div
                    className='bb-analysis-overlay'
                    role='dialog'
                    aria-modal='true'
                    aria-label='Bot Builder live digit analysis'
                    onMouseDown={event => event.target === event.currentTarget && setOpen(false)}
                >
                    <div className='bb-analysis'>
                        <header className='bb-analysis__head'>
                            <div className='bb-analysis__title'>
                                <span className='bb-analysis__eyebrow'>
                                    <span className={`bb-analysis__status is-${connection_status}`}>{status_text}</span>
                                    Live Digit Analysis · {WINDOW_SIZE.toLocaleString()} ticks
                                </span>
                                <h3>{market_name}</h3>
                                <small>{symbol ? `${symbol} · follows the Bot Builder trade definition` : 'Open a market in the Bot Builder trade definition.'}</small>
                            </div>
                            <button
                                type='button'
                                className='bb-analysis__close'
                                aria-label='Close live digit analysis'
                                onClick={() => setOpen(false)}
                            >
                                ×
                            </button>
                        </header>

                        {error && !stats && <p className='bb-analysis__note bb-analysis__note--error'>{error}</p>}
                        {!error && !stats && loading && <p className='bb-analysis__note'>Reading real ticks from Deriv…</p>}

                        {stats && ranking && (
                            <>
                                <div className='bb-analysis__ticker'>
                                    <div className='bb-analysis__ticker-item'>
                                        <span>Current price</span>
                                        <strong>{last_price !== null ? last_price.toFixed(data?.decimals ?? 2) : '—'}</strong>
                                    </div>
                                    <div className='bb-analysis__ticker-item'>
                                        <span>Latest digit</span>
                                        <strong className='bb-analysis__ticker-digit'>{stats.last_digit ?? '—'}</strong>
                                    </div>
                                    <div className='bb-analysis__ticker-item'>
                                        <span>Live ticks</span>
                                        <strong>
                                            {stats.sample_size}
                                            <em> / {WINDOW_SIZE}</em>
                                        </strong>
                                    </div>
                                    <div className='bb-analysis__ticker-item'>
                                        <span>Last tick</span>
                                        <strong className='bb-analysis__ticker-time'>
                                            {last_time ? new Date(last_time * 1000).toLocaleTimeString() : '—'}
                                        </strong>
                                    </div>
                                </div>

                                <div className='bb-analysis__summary'>
                                    <span>
                                        Even{' '}
                                        <b>{stats.sample_size ? ((stats.even / stats.sample_size) * 100).toFixed(1) : '0.0'}%</b>
                                    </span>
                                    <span>
                                        Odd{' '}
                                        <b>{stats.sample_size ? ((stats.odd / stats.sample_size) * 100).toFixed(1) : '0.0'}%</b>
                                    </span>
                                    <span className={`bb-analysis__activity${is_live ? ' is-live' : ''}`}>
                                        <i />
                                        {is_live ? 'Receiving real Deriv ticks' : `Feed ${status_text.toLowerCase()}`}
                                    </span>
                                </div>

                                <div className='bb-analysis__grid' role='list' aria-label='Digit distribution from the last 1000 ticks'>
                                    {stats.counts.map((count, digit) => {
                                        const role = ranking.roles[digit];
                                        const percentage = stats.percentages[digit] ?? 0;
                                        return (
                                            <div
                                                key={digit}
                                                role='listitem'
                                                className={`bb-analysis__digit bb-analysis__digit--${role}${
                                                    stats.last_digit === digit ? ' is-last' : ''
                                                }`}
                                                aria-label={`Digit ${digit}: ${percentage.toFixed(1)} percent, ${count} ticks, ${ROLE_LABEL[role]}`}
                                            >
                                                <b className='bb-analysis__circle'>{digit}</b>
                                                <span className='bb-analysis__pct'>{percentage.toFixed(1)}%</span>
                                                <div className='bb-analysis__bar' aria-hidden='true'>
                                                    <i style={{ width: `${Math.max(3, (count / max_count) * 100)}%` }} />
                                                </div>
                                                <small>{count} ticks</small>
                                            </div>
                                        );
                                    })}
                                </div>

                                <div className='bb-analysis__legend'>
                                    <span className='bb-analysis__legend-item bb-analysis__legend-item--most'>
                                        <i /> Most frequent
                                    </span>
                                    <span className='bb-analysis__legend-item bb-analysis__legend-item--second'>
                                        <i /> 2nd most
                                    </span>
                                    <span className='bb-analysis__legend-item bb-analysis__legend-item--third'>
                                        <i /> 3rd most
                                    </span>
                                    <span className='bb-analysis__legend-item bb-analysis__legend-item--second-least'>
                                        <i /> 2nd least
                                    </span>
                                    <span className='bb-analysis__legend-item bb-analysis__legend-item--least'>
                                        <i /> Least frequent
                                    </span>
                                </div>
                                <p className='bb-analysis__note'>
                                    Percentages use the real rolling {WINDOW_SIZE.toLocaleString()}-tick window. Tied digits share one colour. Historical
                                    frequency is descriptive only and does not predict the next tick.
                                </p>
                            </>
                        )}
                    </div>
                </div>
            )}
        </>
    );
});

export default AnalyticsShortcut;
