import React from 'react';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { useStore } from '@/hooks/useStore';
import { loadXmlIntoBotBuilder } from '@/pages/bot-builder/load-xml-bot';
import { TChartMarket } from '@/pages/chart/chart-centre/chart-utils';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import { fetchTicks, useLiveTickFeed, type TTickData } from './analysis-api';
import {
    analyseMarket,
    appendTickToSeries,
    buildDigitBotXml,
    DIGIT_CATEGORIES,
    digitsFromPrices,
    evidenceLabel,
    formatPercent,
    freshnessLabel,
    getDigitCategory,
    pickBestMarket,
    TMarketScan,
} from './analysis-utils';

type TDigitScanner = {
    markets: TChartMarket[];
    onClose: () => void;
};

type TScannedMarket = {
    name: string;
    market: string;
    submarket: string;
    data: TTickData;
};

const SCAN_WINDOW = 500;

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

const DigitScanner = ({ markets, onClose }: TDigitScanner) => {
    const { currency } = useTradingSession();
    const store = useStore();
    const dashboard = store?.dashboard;

    const [category_id, setCategory] = React.useState(DIGIT_CATEGORIES[0].id);
    const [series, setSeries] = React.useState<Record<string, TScannedMarket>>({});
    const [scanned_at, setScannedAt] = React.useState<number | null>(null);
    const [loading, setLoading] = React.useState(false);
    const [progress, setProgress] = React.useState('');
    const [error, setError] = React.useState('');
    const [has_scanned, setHasScanned] = React.useState(false);

    const [stake, setStake] = React.useState('1');
    const [duration, setDuration] = React.useState('5');
    const [load_error, setLoadError] = React.useState('');
    const [is_loading_bot, setLoadingBot] = React.useState(false);

    const close_ref = React.useRef<HTMLButtonElement>(null);
    const category = getDigitCategory(category_id) ?? DIGIT_CATEGORIES[0];

    React.useEffect(() => {
        close_ref.current?.focus();
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', on_key);
        const previous = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.removeEventListener('keydown', on_key);
            document.body.style.overflow = previous;
        };
    }, [onClose]);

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

    const best = React.useMemo(() => pickBestMarket(scans, 200, 0.03), [scans]);

    const { live_count } = useLiveTickFeed(has_scanned ? Object.keys(series) : [], has_scanned, tick => {
        setSeries(current => {
            const entry = current[tick.symbol];
            if (!entry) return current;
            const next_data = appendTickToSeries(entry.data, tick.price, tick.time, SCAN_WINDOW);
            if (next_data === entry.data) return current;
            return { ...current, [tick.symbol]: { ...entry, data: next_data } };
        });
    });

    const scan = async () => {
        const pool = markets.filter(market => market.is_open && market.symbol).slice(0, 18);
        if (!pool.length) {
            setError('No open markets are available. Check the Deriv connection.');
            return;
        }
        setLoading(true);
        setError('');
        setLoadError('');
        setSeries({});
        setHasScanned(false);
        let done = 0;
        const next: Record<string, TScannedMarket> = {};
        try {
            await mapLimit(pool, 3, async market => {
                try {
                    const data = await fetchTicks(market.symbol, SCAN_WINDOW);
                    if (!digitsFromPrices(data.prices, data.decimals).length) return;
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
            if (!Object.keys(next).length) setError('Deriv returned no tick data for the available markets.');
        } finally {
            setLoading(false);
            setProgress('');
        }
    };

    const stake_value = Number(stake);
    const duration_value = Number(duration);
    const can_load =
        !!best &&
        Number.isFinite(stake_value) &&
        stake_value > 0 &&
        Number.isFinite(duration_value) &&
        duration_value > 0;

    const loadBot = async () => {
        if (!best || !can_load || is_loading_bot) return;
        setLoadError('');
        setLoadingBot(true);
        try {
            const xml = buildDigitBotXml({
                symbol: best.symbol,
                market: best.market,
                submarket: best.submarket,
                contract_type: best.suggested_contract,
                prediction: best.best_side === 'over' ? best.over : best.under,
                stake: stake_value,
                duration: duration_value,
                duration_unit: 't',
                currency,
            });
            const name = `Digit Scanner ${best.name}`;
            const result = await loadXmlIntoBotBuilder({
                xml,
                file_name: `${name}.xml`,
                display_name: name,
            });
            if (!result.ok) {
                setLoadError(result.error);
                return;
            }
            dashboard?.setActiveTab(1);
            if (window.location.hash !== '#bot_builder') window.location.hash = '#bot_builder';
            botNotification(`Loaded "${name}" in the Bot Builder. It has not started.`, undefined, {
                type: 'success',
                autoClose: 4000,
            });
            onClose();
        } finally {
            setLoadingBot(false);
        }
    };

    return (
        <div className='ac-modal' onMouseDown={event => event.target === event.currentTarget && onClose()}>
            <section
                className='ac-modal__panel'
                role='dialog'
                aria-modal='true'
                aria-labelledby='digit-scanner-title'
            >
                <header className='ac-modal__head'>
                    <div>
                        <h2 id='digit-scanner-title'>Digit Scanner</h2>
                        <p>Scan real ticks, then load a bot. Loading never starts a trade.</p>
                    </div>
                    <button ref={close_ref} type='button' className='ac-modal__close' onClick={onClose} aria-label='Close'>
                        ×
                    </button>
                </header>

                <div className='ac-modal__body'>
                    <div className='ac-categories' role='group' aria-label='Digit category'>
                        {DIGIT_CATEGORIES.map(item => (
                            <button
                                key={item.id}
                                type='button'
                                className={`ac-category ${category_id === item.id ? 'is-active' : ''}`}
                                aria-pressed={category_id === item.id}
                                onClick={() => setCategory(item.id)}
                            >
                                {item.label}
                            </button>
                        ))}
                    </div>

                    <div className='ac-toolbar'>
                        <button type='button' className='ac-btn ac-btn--primary' onClick={scan} disabled={loading}>
                            {loading ? 'Scanning…' : has_scanned ? 'Rescan' : 'Scan Best Market'}
                        </button>
                        {loading && <span className='ac-muted'>{progress}</span>}
                        {scanned_at && !loading && (
                            <span className='ac-muted'>Last scan: {new Date(scanned_at).toLocaleTimeString()}</span>
                        )}
                        {has_scanned && !loading && (
                            <span className='ac-muted'>
                                Live tick streams: {live_count} of {Object.keys(series).length}
                            </span>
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
                                    <span className='ac-muted'>Selected market</span>
                                    <h3>{best.name}</h3>
                                </div>
                                <span className={`ac-badge ac-badge--${evidenceLabel(best.evidence).toLowerCase()}`}>
                                    {evidenceLabel(best.evidence)} · {best.evidence}/100
                                </span>
                            </div>
                            <p>{best.reason}</p>
                            <div className='ac-best__meta'>
                                <span>Category: {category.label}</span>
                                <span>
                                    Suggested: {best.suggested_contract === 'DIGITOVER' ? 'Over' : 'Under'}{' '}
                                    {best.best_side === 'over' ? best.over : best.under}
                                </span>
                                <span>Observations: {best.sample_size}</span>
                                <span>Data freshness: {freshnessLabel(best.last_time)}</span>
                                <span>Over rate: {formatPercent(best.over_rate)}</span>
                                <span>Under rate: {formatPercent(best.under_rate)}</span>
                            </div>
                        </div>
                    )}

                    <div className='ac-settings'>
                        <h3>Bot settings</h3>
                        <div className='ac-settings__grid'>
                            <label className='ac-field'>
                                <span>Stake ({currency})</span>
                                <input
                                    type='number'
                                    min='0.35'
                                    step='0.01'
                                    value={stake}
                                    onChange={event => setStake(event.target.value)}
                                />
                            </label>
                            <label className='ac-field'>
                                <span>Duration (ticks)</span>
                                <input
                                    type='number'
                                    min='1'
                                    max='10'
                                    step='1'
                                    value={duration}
                                    onChange={event => setDuration(event.target.value)}
                                />
                            </label>
                        </div>
                        <p className='ac-note'>
                            The generated bot uses the stake and duration above. Take profit, stop loss and martingale are
                            not added to this simple bot. Set them in the Bot Builder before you run it. Martingale raises
                            the stake after a loss and can lose your balance quickly.
                        </p>
                    </div>

                    {load_error && <p className='ac-alert ac-alert--error'>{load_error}</p>}
                </div>

                <footer className='ac-modal__foot'>
                    <button type='button' className='ac-btn' onClick={onClose}>
                        Close
                    </button>
                    <button
                        type='button'
                        className='ac-btn ac-btn--primary'
                        onClick={loadBot}
                        disabled={!can_load || is_loading_bot}
                        title={can_load ? 'Load the bot in the Bot Builder' : 'Scan a market first'}
                    >
                        {is_loading_bot ? 'Loading…' : 'Load Bot and Trade'}
                    </button>
                </footer>
            </section>
        </div>
    );
};

export default DigitScanner;
