import React from 'react';
import { observer } from 'mobx-react-lite';
import { getMarketGroups } from '@/pages/chart/chart-centre/chart-utils';
import MarketSelect from '@/pages/trading-tools/components/market-select';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import type { TLiveTickStatus } from '@/utils/live-ticks';
import { fetchTicks, useLiveTickFeed, useLiveTicks, type TTickData } from './analysis-api';
import {
    analyseMarket,
    appendTickToSeries,
    calculateDigitStats,
    calculateOverUnder,
    DIGIT_CATEGORIES,
    digitsFromPrices,
    evaluateSignal,
    evidenceLabel,
    formatPercent,
    freshnessLabel,
    getDigitCategory,
    getSignalType,
    pickBestMarket,
    SIGNAL_TYPES,
    TDigitStats,
    TMarketScan,
    WINDOW_OPTIONS,
} from './analysis-utils';
import DigitScanner from './digit-scanner';
import './analysis-centre.scss';

type TTab = 'circles' | 'scan' | 'signal' | 'external';

const TABS: Array<{ id: TTab; label: string }> = [
    { id: 'circles', label: 'D-Circles' },
    { id: 'scan', label: 'AI Smart Scan' },
    { id: 'signal', label: 'Signal Scanner' },
    { id: 'external', label: 'External Tool' },
];

const mapLimit = async <T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> => {
    const results: R[] = new Array(items.length);
    let index = 0;
    const workers = new Array(Math.min(limit, items.length)).fill(null).map(async () => {
        while (index < items.length) {
            const current = index;
            index += 1;
            results[current] = await fn(items[current]);
        }
    });
    await Promise.all(workers);
    return results;
};

const EvidenceBadge = ({ score }: { score: number }) => (
    <span className={`ac-badge ac-badge--${evidenceLabel(score).toLowerCase()}`}>
        {evidenceLabel(score)} · {score}/100
    </span>
);

const LIVE_LABELS: Record<TLiveTickStatus, string> = {
    live: 'LIVE',
    connecting: 'CONNECTING',
    reconnecting: 'RECONNECTING',
    disconnected: 'DISCONNECTED',
};

const LiveStatus = ({ status, title }: { status: TLiveTickStatus; title?: string }) => (
    <span
        className={`ac-live-status ac-live-status--${status}`}
        role='status'
        aria-live='polite'
        title={title}
    >
        <span className='ac-live-status__dot' aria-hidden='true' />
        {LIVE_LABELS[status]}
    </span>
);

const DIGIT_COLORS = [
    '#ff5b64',
    '#ff8a3d',
    '#ffb02e',
    '#f2d14e',
    '#8bd450',
    '#22d3a6',
    '#20c7d9',
    '#3d8bfd',
    '#7c5cff',
    '#d65cff',
];

const DigitCircles = ({ stats }: { stats: TDigitStats }) => {
    const max_count = Math.max(...stats.counts);
    const min_count = Math.min(...stats.counts);

    return (
        <div className='ac-circles' role='list' aria-label='Digit frequency circles from recent ticks'>
            {stats.counts.map((count, digit) => {
                const pct = stats.percentages[digit];
                const is_leading = stats.sample_size > 0 && count === max_count;
                const is_trailing = stats.sample_size > 0 && count === min_count && !is_leading;
                const is_last = stats.last_digit === digit;
                const tone = is_leading ? 'leading' : is_trailing ? 'trailing' : 'neutral';
                const tone_label = is_leading ? 'Leading' : is_trailing ? 'Least' : 'Neutral';
                const style = {
                    '--digit-color': DIGIT_COLORS[digit],
                    '--digit-pct': pct,
                } as React.CSSProperties;

                return (
                    <div
                        key={`${digit}-${count}`}
                        className={`ac-circle ac-circle--${tone}${is_last ? ' is-last' : ''}`}
                        role='listitem'
                        aria-label={`Digit ${digit}: ${pct.toFixed(1)} percent, ${count} ticks, ${tone_label.toLowerCase()}${is_last ? ', last digit' : ''}`}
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
                        <span className={`ac-circle__tone ac-circle__tone--${tone}`}>{tone_label}</span>
                    </div>
                );
            })}
        </div>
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
                        title={subscription_error || (connection_status === 'live' ? 'Live Deriv ticks are arriving.' : undefined)}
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
                        </div>
                        <div className='ac-dcircles-head__live'>
                            <LiveStatus
                                status={connection_status}
                                title={subscription_error || undefined}
                            />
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
                                    Most frequent digit: <strong>{stats.most}</strong> ({stats.percentages[stats.most].toFixed(1)}%)
                                </li>
                                <li>
                                    Least frequent digit: <strong>{stats.least}</strong> ({stats.percentages[stats.least].toFixed(1)}%)
                                </li>
                                <li>
                                    Even digits: <strong>{stats.even}</strong> ({formatPercent(stats.even / stats.sample_size)})
                                </li>
                                <li>
                                    Odd digits: <strong>{stats.odd}</strong> ({formatPercent(stats.odd / stats.sample_size)})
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
                        These numbers come from real ticks. Historical digit frequency does not guarantee the next digit.
                        Each tick is independent in a fair random market.
                    </p>
                </>
            )}
        </section>
    );
};

type TScannedEntry = {
    name: string;
    market: string;
    submarket: string;
    data: TTickData;
};

const SmartScan = ({ markets }: { markets: ReturnType<typeof useTradingSession>['markets'] }) => {
    const groups = React.useMemo(() => getMarketGroups(markets), [markets]);
    const [categories, setCategories] = React.useState<string[]>(['synthetic_index']);
    const [category_id, setCategory] = React.useState(DIGIT_CATEGORIES[0].id);
    const [window_size, setWindow] = React.useState(500);
    const [min_sample, setMinSample] = React.useState(200);
    const [min_edge, setMinEdge] = React.useState(3);
    const [series, setSeries] = React.useState<Record<string, TScannedEntry>>({});
    const [scanned_at, setScannedAt] = React.useState<number | null>(null);
    const [loading, setLoading] = React.useState(false);
    const [progress, setProgress] = React.useState('');
    const [error, setError] = React.useState('');
    const [has_scanned, setHasScanned] = React.useState(false);

    const toggleCategory = (value: string) => {
        setCategories(previous =>
            previous.includes(value) ? previous.filter(item => item !== value) : [...previous, value]
        );
    };

    const runScan = async () => {
        const pool = markets
            .filter(market => categories.includes(market.market) && market.is_open && market.symbol)
            .slice(0, 24);
        if (!pool.length) {
            setError('No open markets in the selected categories. Choose another category or check the connection.');
            return;
        }
        setLoading(true);
        setError('');
        setSeries({});
        setHasScanned(false);
        let done = 0;
        const next: Record<string, TScannedEntry> = {};
        try {
            await mapLimit(pool, 3, async market => {
                try {
                    const data = await fetchTicks(market.symbol, window_size);
                    const digits = digitsFromPrices(data.prices, data.decimals);
                    if (!digits.length) return;
                    next[market.symbol] = {
                        name: market.name,
                        market: market.market,
                        submarket: market.submarket,
                        data,
                    };
                } catch {
                    // A market without ticks is skipped. It is never invented.
                } finally {
                    done += 1;
                    setProgress(`${done} of ${pool.length} markets checked`);
                }
            });
            setSeries(next);
            setScannedAt(Date.now());
            setHasScanned(true);
            if (!Object.keys(next).length) setError('Deriv returned no tick data for the selected markets.');
        } finally {
            setLoading(false);
            setProgress('');
        }
    };

    const category = getDigitCategory(category_id) ?? DIGIT_CATEGORIES[0];
    const scans = React.useMemo<TMarketScan[]>(() => {
        return Object.entries(series)
            .map(([symbol, entry]) =>
                analyseMarket(
                    {
                        symbol,
                        name: entry.name,
                        market: entry.market,
                        submarket: entry.submarket,
                        digits: digitsFromPrices(entry.data.prices, entry.data.decimals),
                        times: entry.data.times,
                        last_price: entry.data.prices[entry.data.prices.length - 1],
                    },
                    category.over,
                    category.under
                )
            )
            .sort((a, b) => b.evidence - a.evidence);
    }, [series, category.over, category.under]);

    const best = React.useMemo(
        () => pickBestMarket(scans, min_sample, min_edge / 100),
        [scans, min_sample, min_edge]
    );

    const { live_count, status: live_status, errors: live_errors } = useLiveTickFeed(
        has_scanned ? Object.keys(series) : [],
        has_scanned,
        tick => {
            setSeries(current => {
                const entry = current[tick.symbol];
                if (!entry) return current;
                const next_data = appendTickToSeries(entry.data, tick.price, tick.time, window_size);
                if (next_data === entry.data) return current;
                return { ...current, [tick.symbol]: { ...entry, data: next_data } };
            });
        }
    );

    return (
        <section className='ac-panel'>
            <div className='ac-toolbar ac-toolbar--wrap'>
                <label className='ac-field'>
                    <span>Digit category</span>
                    <select value={category_id} onChange={event => setCategory(event.target.value)}>
                        {DIGIT_CATEGORIES.map(item => (
                            <option key={item.id} value={item.id}>
                                {item.label}
                            </option>
                        ))}
                    </select>
                </label>
                <label className='ac-field'>
                    <span>Window</span>
                    <select value={window_size} onChange={event => setWindow(Number(event.target.value))}>
                        {WINDOW_OPTIONS.map(option => (
                            <option key={option} value={option}>
                                {option} ticks
                            </option>
                        ))}
                    </select>
                </label>
                <label className='ac-field'>
                    <span>Minimum sample</span>
                    <select value={min_sample} onChange={event => setMinSample(Number(event.target.value))}>
                        {[100, 200, 300, 500].map(option => (
                            <option key={option} value={option}>
                                {option} ticks
                            </option>
                        ))}
                    </select>
                </label>
                <label className='ac-field'>
                    <span>Minimum edge</span>
                    <select value={min_edge} onChange={event => setMinEdge(Number(event.target.value))}>
                        {[1, 2, 3, 5].map(option => (
                            <option key={option} value={option}>
                                {option} points
                            </option>
                        ))}
                    </select>
                </label>
            </div>

            <div className='ac-chips' role='group' aria-label='Market categories'>
                {groups.map(group => (
                    <button
                        key={group.value}
                        type='button'
                        className={`ac-chip ${categories.includes(group.value) ? 'is-active' : ''}`}
                        aria-pressed={categories.includes(group.value)}
                        onClick={() => toggleCategory(group.value)}
                    >
                        {group.label} ({group.count})
                    </button>
                ))}
            </div>

            <div className='ac-toolbar'>
                <button type='button' className='ac-btn ac-btn--primary' onClick={runScan} disabled={loading}>
                    {loading ? 'Scanning markets…' : 'Start scan'}
                </button>
                {loading && <span className='ac-muted'>{progress}</span>}
                {scanned_at && !loading && (
                    <span className='ac-muted'>Last scan: {new Date(scanned_at).toLocaleTimeString()}</span>
                )}
                {has_scanned && !loading && (
                    <span className='ac-muted'>Live tick streams: {live_count} of {Object.keys(series).length}</span>
                )}
                {has_scanned && !loading && (
                    <LiveStatus
                        status={live_status}
                        title={
                            Object.keys(live_errors).length
                                ? `${Object.keys(live_errors).length} market stream(s) reconnecting.`
                                : undefined
                        }
                    />
                )}
            </div>

            {error && <p className='ac-alert ac-alert--error'>{error}</p>}

            {has_scanned && !best && !error && (
                <p className='ac-alert ac-alert--warn'>
                    No suitable market found under the current scanning criteria.
                </p>
            )}

            {best && (
                <div className='ac-best'>
                    <div className='ac-best__head'>
                        <div>
                            <span className='ac-muted'>Best match</span>
                            <h3>{best.name}</h3>
                        </div>
                        <EvidenceBadge score={best.evidence} />
                    </div>
                    <p>{best.reason}</p>
                    <div className='ac-best__meta'>
                        <span>Suggested contract: {best.suggested_contract === 'DIGITOVER' ? 'Over' : 'Under'} {best.best_side === 'over' ? best.over : best.under}</span>
                        <span>Observations: {best.sample_size}</span>
                        <span>Data freshness: {freshnessLabel(best.last_time)}</span>
                    </div>
                </div>
            )}

            {scans.length > 0 && (
                <div className='ac-table-wrap'>
                    <table className='ac-table'>
                        <caption className='ac-sr-only'>Scanned markets</caption>
                        <thead>
                            <tr>
                                <th>Market</th>
                                <th>Category</th>
                                <th>Over rate</th>
                                <th>Under rate</th>
                                <th>Edge</th>
                                <th>Evidence</th>
                                <th>Suggested</th>
                                <th>Observations</th>
                            </tr>
                        </thead>
                        <tbody>
                            {scans.map(scan => (
                                <tr key={scan.symbol}>
                                    <td data-label='Market'>{scan.name}</td>
                                    <td data-label='Category'>{scan.market.replace(/_/g, ' ')}</td>
                                    <td data-label='Over rate'>{formatPercent(scan.over_rate)}</td>
                                    <td data-label='Under rate'>{formatPercent(scan.under_rate)}</td>
                                    <td data-label='Edge'>
                                        {scan.edge >= 0 ? '+' : ''}
                                        {(scan.edge * 100).toFixed(1)} pts
                                    </td>
                                    <td data-label='Evidence'>
                                        <EvidenceBadge score={scan.evidence} />
                                    </td>
                                    <td data-label='Suggested'>
                                        {scan.suggested_contract === 'DIGITOVER' ? 'Over' : 'Under'}{' '}
                                        {scan.best_side === 'over' ? scan.over : scan.under}
                                    </td>
                                    <td data-label='Observations'>{scan.sample_size}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <p className='ac-note'>
                This is a local statistical scan of real ticks. It is not an AI model and it does not predict the market.
                A high evidence score is not a promise of profit.
            </p>
        </section>
    );
};

const SignalScanner = ({ markets }: { markets: ReturnType<typeof useTradingSession>['markets'] }) => {
    const [symbol, setSymbol] = React.useState('');
    const [contract_type, setContractType] = React.useState('DIGITOVER');
    const [barrier, setBarrier] = React.useState(4);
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

    const type = getSignalType(contract_type);
    const result = React.useMemo(() => {
        if (!data) return null;
        const digits = digitsFromPrices(data.prices, data.decimals);
        return evaluateSignal({ digits, contract_type, barrier });
    }, [data, contract_type, barrier]);
    const display_error = error || (data && !result ? 'Deriv returned no usable ticks for this market.' : '');

    return (
        <section className='ac-panel'>
            <div className='ac-toolbar ac-toolbar--wrap'>
                <label className='ac-field'>
                    <span>Market</span>
                    <MarketSelect id='ac-signal-market' markets={markets} value={symbol} onChange={setSymbol} />
                </label>
                <label className='ac-field'>
                    <span>Contract type</span>
                    <select value={contract_type} onChange={event => setContractType(event.target.value)}>
                        {SIGNAL_TYPES.map(item => (
                            <option key={item.value} value={item.value}>
                                {item.label}
                            </option>
                        ))}
                    </select>
                </label>
                {type?.needs_barrier && (
                    <label className='ac-field'>
                        <span>Digit</span>
                        <select value={barrier} onChange={event => setBarrier(Number(event.target.value))}>
                            {Array.from({ length: 10 }, (_, digit) => (
                                <option key={digit} value={digit}>
                                    {digit}
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                <label className='ac-field'>
                    <span>Window</span>
                    <select value={window_size} onChange={event => setWindow(Number(event.target.value))}>
                        {WINDOW_OPTIONS.map(option => (
                            <option key={option} value={option}>
                                {option} ticks
                            </option>
                        ))}
                    </select>
                </label>
                <button type='button' className='ac-btn ac-btn--primary' onClick={refresh} disabled={loading || !symbol}>
                    {loading ? 'Loading ticks…' : 'Refresh ticks'}
                </button>
                {!loading && (
                    <LiveStatus
                        status={connection_status}
                        title={subscription_error || (connection_status === 'live' ? 'Live Deriv ticks are arriving.' : undefined)}
                    />
                )}
            </div>

            {display_error && <p className='ac-alert ac-alert--error'>{display_error}</p>}

            {result && (
                <div className='ac-grid'>
                    <div className='ac-card'>
                        <div className='ac-card__head'>
                            <h3>{result.label} signal</h3>
                            <EvidenceBadge score={result.evidence} />
                        </div>
                        <p className='ac-entry'>{result.entry_condition}</p>
                        <ul className='ac-list'>
                            {result.supporting.map(line => (
                                <li key={line}>{line}</li>
                            ))}
                            <li>
                                Suggested duration: <strong>{result.duration_ticks} ticks</strong> (supported by digit contracts).
                            </li>
                        </ul>
                    </div>
                    <div className='ac-card'>
                        <h3>Important limitations</h3>
                        <ul className='ac-list'>
                            {result.limitations.map(line => (
                                <li key={line}>{line}</li>
                            ))}
                        </ul>
                    </div>
                </div>
            )}

            {!result && !display_error && (
                <p className='ac-empty'>
                    Pick a market and a contract type. The result uses real recent ticks and updates live.
                </p>
            )}
        </section>
    );
};

const AnalysisCentre = observer(() => {
    const { markets } = useTradingSession();
    const [tab, setTab] = React.useState<TTab>('circles');
    const [scanner_open, setScannerOpen] = React.useState(false);

    return (
        <div className='analysis-centre'>
            <header className='ac-head'>
                <div>
                    <h2>Analysis Centre</h2>
                    <p>Real tick analysis, honest evidence and clear limits. No fake signals.</p>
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
                            <a
                                href='https://bot-analysis-tool-belex.web.app'
                                target='_blank'
                                rel='noopener noreferrer'
                            >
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
