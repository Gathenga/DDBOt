import React from 'react';
import { observer } from 'mobx-react-lite';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import MarketSelect from '@/pages/trading-tools/components/market-select';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import type { TLiveTickStatus } from '@/utils/live-ticks';
import { useLiveTicks } from './analysis-api';
import {
    calculateDigitStats,
    calculateOverUnder,
    digitsFromPrices,
    formatPercent,
    TDigitStats,
    WINDOW_OPTIONS,
} from './analysis-utils';
import DigitScanner from './digit-scanner';
import SignalScanner from './signal-scanner';
import SignalTradePanel from './signal-trade-panel';
import SmartScan from './smart-scan';
import './analysis-centre.scss';

type TTab = 'circles' | 'scan' | 'signal' | 'external';

const TABS: Array<{ id: TTab; label: string }> = [
    { id: 'circles', label: 'D-Circles' },
    { id: 'scan', label: 'AI Smart Scan' },
    { id: 'signal', label: 'Signal Scanner' },
    { id: 'external', label: 'External Tool' },
];

const LIVE_LABELS: Record<TLiveTickStatus, string> = {
    live: 'LIVE',
    connecting: 'CONNECTING',
    reconnecting: 'RECONNECTING',
    disconnected: 'DISCONNECTED',
};

const LiveStatus = ({ status, title }: { status: TLiveTickStatus; title?: string }) => (
    <span className={`ac-live-status ac-live-status--${status}`} role='status' aria-live='polite' title={title}>
        <span className='ac-live-status__dot' aria-hidden='true' />
        {LIVE_LABELS[status]}
    </span>
);

type TRankTone = 'green' | 'blue' | 'red' | 'yellow' | 'purple' | 'neutral';

type TDigitRank = {
    tone: TRankTone;
    label: string;
};

/**
 * Five ranked digits, always by real frequency:
 * green = most, blue = second most, purple = third most,
 * yellow = second least, red = least. The other five stay neutral.
 */
export const rankDigits = (counts: number[]): Record<number, TDigitRank> => {
    const ranks: Record<number, TDigitRank> = {};
    counts.forEach((_, digit) => {
        ranks[digit] = { tone: 'neutral', label: 'Neutral' };
    });
    if (!counts.some(count => count > 0)) return ranks;

    const order = counts
        .map((count, digit) => ({ digit, count }))
        .sort((a, b) => b.count - a.count || a.digit - b.digit);

    const special: Array<{ index: number; tone: TRankTone; label: string }> = [
        { index: 0, tone: 'green', label: 'Most frequent' },
        { index: 1, tone: 'blue', label: '2nd most frequent' },
        { index: 2, tone: 'purple', label: '3rd most frequent' },
        { index: 8, tone: 'yellow', label: '2nd least frequent' },
        { index: 9, tone: 'red', label: 'Least frequent' },
    ];
    special.forEach(entry => {
        const item = order[entry.index];
        if (item) ranks[item.digit] = { tone: entry.tone, label: entry.label };
    });
    return ranks;
};

const RANK_COLORS: Record<TRankTone, string> = {
    green: '#22c55e',
    blue: '#3b82f6',
    red: '#ef4444',
    yellow: '#eab308',
    purple: '#a855f7',
    neutral: 'var(--text-less-prominent)',
};

const DigitCircles = ({ stats }: { stats: TDigitStats }) => {
    const ranks = React.useMemo(() => rankDigits(stats.counts), [stats.counts]);

    return (
        <>
            <div className='ac-circles' role='list' aria-label='Digit frequency circles from recent ticks'>
                {stats.counts.map((count, digit) => {
                    const pct = stats.percentages[digit];
                    const rank = ranks[digit] ?? { tone: 'neutral', label: 'Neutral' };
                    const is_last = stats.last_digit === digit;
                    const is_ranked = rank.tone !== 'neutral';
                    const style = {
                        '--digit-color': RANK_COLORS[rank.tone],
                        '--digit-pct': pct,
                    } as React.CSSProperties;

                    return (
                        <div
                            key={digit}
                            className={`ac-circle ac-circle--rank-${rank.tone}${is_ranked ? ' is-ranked' : ''}${is_last ? ' is-last' : ''}`}
                            role='listitem'
                            aria-label={`Digit ${digit}: ${pct.toFixed(1)} percent, ${count} occurrences, ${rank.label.toLowerCase()}${is_last ? ', last digit' : ''}`}
                            style={style}
                        >
                            <div className='ac-circle__ring'>
                                <div className='ac-circle__core'>
                                    <span className='ac-circle__digit'>{digit}</span>
                                    <span className='ac-circle__pct'>{pct.toFixed(1)}%</span>
                                </div>
                                {is_last && <span className='ac-circle__tick' aria-hidden='true' />}
                            </div>
                            <span className='ac-circle__count'>{count} ticks</span>
                            <span className={`ac-circle__tone ac-circle__tone--${rank.tone}`}>{rank.label}</span>
                        </div>
                    );
                })}
            </div>
            <div className='ac-rank-legend' aria-label='Ranking colours'>
                <span><i className='is-green' aria-hidden='true' />Most frequent</span>
                <span><i className='is-blue' aria-hidden='true' />2nd most frequent</span>
                <span><i className='is-purple' aria-hidden='true' />3rd most frequent</span>
                <span><i className='is-yellow' aria-hidden='true' />2nd least frequent</span>
                <span><i className='is-red' aria-hidden='true' />Least frequent</span>
            </div>
        </>
    );
};

const preferredAnalysisMarket = (markets: ReturnType<typeof useTradingSession>['markets']) =>
    markets.find(item => item.symbol === '1HZ10V' && item.is_open) ??
    markets.find(item => /synthetic/i.test(item.market) && item.is_open) ??
    markets.find(item => item.is_open) ??
    markets[0];

const DCircles = ({ markets }: { markets: ReturnType<typeof useTradingSession>['markets'] }) => {
    const [symbol, setSymbol] = React.useState('');
    const [window_size, setWindow] = React.useState(500);
    const { data, loading, error, connection_status, subscription_error, refresh } = useLiveTicks(
        symbol,
        window_size,
        !!symbol
    );

    React.useEffect(() => {
        if (!markets.length) return;
        if (symbol && markets.some(item => item.symbol === symbol)) return;
        const preferred = preferredAnalysisMarket(markets);
        setSymbol(preferred.symbol);
    }, [markets, symbol]);

    const digits = React.useMemo(() => (data ? digitsFromPrices(data.prices, data.decimals) : []), [data]);
    const stats = React.useMemo<TDigitStats | null>(() => {
        if (!data) return null;
        return calculateDigitStats(digits, data.times);
    }, [data, digits]);

    const selected = markets.find(item => item.symbol === symbol);
    const last_price = data?.prices.length ? data.prices[data.prices.length - 1].toFixed(data.decimals) : '—';
    const over_under = React.useMemo(() => {
        if (!stats) return null;
        return calculateOverUnder(digits, 4, 6);
    }, [stats, digits]);

    return (
        <section className='ac-panel'>
            <div className='ac-toolbar'>
                <label className='ac-field'>
                    <span>Market</span>
                    <MarketSelect id='ac-circles-market' markets={markets} value={symbol} onChange={setSymbol} />
                </label>
                <label className='ac-field'>
                    <span>Ticks to analyse</span>
                    <select value={window_size} onChange={event => setWindow(Number(event.target.value))}>
                        {WINDOW_OPTIONS.map(option => (
                            <option key={option} value={option}>
                                {option} ticks
                            </option>
                        ))}
                    </select>
                </label>
                <button
                    type='button'
                    className='ac-btn ac-btn--primary'
                    onClick={refresh}
                    disabled={loading || !symbol}
                >
                    {loading ? 'Reading ticks…' : 'Refresh ticks'}
                </button>
                {!loading && (
                    <LiveStatus
                        status={connection_status}
                        title={
                            subscription_error ||
                            (connection_status === 'live' ? 'Live Deriv ticks are arriving.' : undefined)
                        }
                    />
                )}
            </div>

            {error && <p className='ac-alert ac-alert--error'>{error}</p>}
            {!error && !stats && loading && <p className='ac-empty'>Reading real ticks from Deriv…</p>}

            {stats && (
                <>
                    <div className='ac-dcircles-head'>
                        <div>
                            <span className='ac-dcircles-head__eyebrow'>Selected market</span>
                            <h3>{selected?.name ?? symbol}</h3>
                            <span className='ac-dcircles-head__symbol'>{symbol}</span>
                            <span className='ac-dcircles-head__symbol'>{window_size} tick window</span>
                        </div>
                        <div className='ac-dcircles-head__live'>
                            <LiveStatus status={connection_status} title={subscription_error || undefined} />
                            <span className='ac-muted'>Last price {last_price}</span>
                        </div>
                    </div>

                    <div className='ac-summary'>
                        <div>
                            <span>Market</span>
                            <strong>{selected?.name ?? symbol}</strong>
                        </div>
                        <div>
                            <span>Sample size</span>
                            <strong>{stats.sample_size} ticks</strong>
                        </div>
                        <div>
                            <span>Period</span>
                            <strong>
                                {stats.first_time
                                    ? `${new Date(stats.first_time * 1000).toLocaleTimeString()} – ${new Date(
                                          (stats.last_time ?? stats.first_time) * 1000
                                      ).toLocaleTimeString()}`
                                    : 'Unknown'}
                            </strong>
                        </div>
                        <div>
                            <span>Last digit</span>
                            <strong className='ac-summary__last-digit'>{stats.last_digit ?? '—'}</strong>
                        </div>
                    </div>

                    <DigitCircles stats={stats} />

                    <div className='ac-grid'>
                        <div className='ac-card'>
                            <h3>Digit summary</h3>
                            <ul className='ac-list'>
                                <li>
                                    Most frequent digit: <strong>{stats.most}</strong> (
                                    {stats.percentages[stats.most].toFixed(1)}%)
                                </li>
                                <li>
                                    Least frequent digit: <strong>{stats.least}</strong> (
                                    {stats.percentages[stats.least].toFixed(1)}%)
                                </li>
                                <li>
                                    Even digits: <strong>{stats.even}</strong> (
                                    {formatPercent(stats.even / stats.sample_size)})
                                </li>
                                <li>
                                    Odd digits: <strong>{stats.odd}</strong> (
                                    {formatPercent(stats.odd / stats.sample_size)})
                                </li>
                            </ul>
                        </div>
                        <div className='ac-card'>
                            <h3>Over 4 / Under 6</h3>
                            {over_under && (
                                <ul className='ac-list'>
                                    <li>
                                        Digits over 4: <strong>{over_under.over_count}</strong> (
                                        {formatPercent(over_under.over_rate)})
                                    </li>
                                    <li>
                                        Digits under 6: <strong>{over_under.under_count}</strong> (
                                        {formatPercent(over_under.under_rate)})
                                    </li>
                                    <li>
                                        Even-chance rate: {formatPercent(over_under.expected_over)} for over 4 and{' '}
                                        {formatPercent(over_under.expected_under)} for under 6.
                                    </li>
                                </ul>
                            )}
                        </div>
                    </div>

                    <p className='ac-note'>
                        These numbers come from real ticks. Historical digit frequency does not guarantee the next
                        digit. Each tick is independent in a fair random market.
                    </p>
                </>
            )}
        </section>
    );
};

const AnalysisCentre = observer(() => {
    const { markets } = useTradingSession();
    const { connectionStatus } = useApiBase();
    const [tab, setTab] = React.useState<TTab>('circles');
    const [scanner_open, setScannerOpen] = React.useState(false);
    const live_status: TLiveTickStatus =
        connectionStatus === CONNECTION_STATUS.OPENED
            ? 'live'
            : connectionStatus === CONNECTION_STATUS.CLOSED
              ? 'reconnecting'
              : 'connecting';

    return (
        <div className='analysis-centre'>
            <header className='ac-head'>
                <div className='ac-head__titles'>
                    <h2>Analysis Centre</h2>
                    <p>Real tick analysis, honest evidence and clear limits. No fake signals.</p>
                </div>
                <div className='ac-head__meta'>
                    <LiveStatus status={live_status} title='Deriv market data connection' />
                    <span className='ac-head__market'>
                        {markets.length ? `${markets.length} markets ready` : 'Market list loading'}
                    </span>
                    <span className='ac-head__market'>{TABS.length} analysis tools</span>
                </div>
                <nav className='ac-tabs' aria-label='Analysis tools'>
                    {TABS.map(item => (
                        <button
                            key={item.id}
                            type='button'
                            className={`ac-tab ${tab === item.id ? 'is-active' : ''}`}
                            aria-current={tab === item.id ? 'page' : undefined}
                            onClick={() => setTab(item.id)}
                        >
                            {item.label}
                        </button>
                    ))}
                </nav>
            </header>

            <div className='ac-body'>
                {!markets.length && (
                    <p className='ac-alert ac-alert--warn ac-body__notice'>
                        Deriv did not send the market list. Check the connection. Analysis needs real ticks.
                    </p>
                )}
                {(tab === 'scan' || tab === 'signal') && <SignalTradePanel />}
                {tab === 'circles' && <DCircles markets={markets} />}
                {tab === 'scan' && <SmartScan markets={markets} />}
                {tab === 'signal' && <SignalScanner markets={markets} />}
                {tab === 'external' && (
                    <section className='ac-panel ac-panel--iframe'>
                        <p className='ac-note'>
                            This is an external analysis tool. It is not part of DAVIES TRADING HUB and its results are
                            not verified by this app.
                        </p>
                        <iframe
                            src='https://bot-analysis-tool-belex.web.app'
                            className='ac-iframe'
                            title='External Bot Analysis Tool'
                            allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture'
                            allowFullScreen
                        />
                        <p className='ac-note'>
                            If the external site does not open inside this page,{' '}
                            <a href='https://bot-analysis-tool-belex.web.app' target='_blank' rel='noopener noreferrer'>
                                open it in a new tab
                            </a>
                            .
                        </p>
                    </section>
                )}
            </div>

            <button type='button' className='ac-fab' onClick={() => setScannerOpen(true)}>
                <span aria-hidden='true'>◎</span> Digit Scanner
            </button>

            {scanner_open && <DigitScanner markets={markets} onClose={() => setScannerOpen(false)} />}
        </div>
    );
});

export default AnalysisCentre;
