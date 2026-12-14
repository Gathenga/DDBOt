import React from 'react';
import { load, save_types } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { TChartMarket } from '@/pages/chart/chart-centre/chart-utils';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import { fetchTicks } from './analysis-api';
import {
    analyseMarket,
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

const DigitScanner = ({ markets, onClose }: TDigitScanner) => {
    const { currency } = useTradingSession();
    const store = useStore();
    const dashboard = store?.dashboard;

    const [category_id, setCategory] = React.useState(DIGIT_CATEGORIES[0].id);
    const [best, setBest] = React.useState<TMarketScan | null>(null);
    const [scanned_at, setScannedAt] = React.useState<number | null>(null);
    const [loading, setLoading] = React.useState(false);
    const [error, setError] = React.useState('');
    const [has_scanned, setHasScanned] = React.useState(false);

    const [stake, setStake] = React.useState('1');
    const [take_profit, setTakeProfit] = React.useState('');
    const [stop_loss, setStopLoss] = React.useState('');
    const [duration, setDuration] = React.useState('5');
    const [load_error, setLoadError] = React.useState('');
    const [loaded, setLoaded] = React.useState(false);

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

    const scan = async () => {
        const pool = markets.filter(market => market.is_open).slice(0, 18);
        if (!pool.length) {
            setError('No open markets are available. Check the Deriv connection.');
            return;
        }
        setLoading(true);
        setError('');
        setBest(null);
        setHasScanned(false);
        setLoaded(false);
        setLoadError('');
        try {
            const scans: TMarketScan[] = [];
            for (const market of pool) {
                try {
                    const data = await fetchTicks(market.symbol, 500);
                    scans.push(
                        analyseMarket(
                            {
                                symbol: market.symbol,
                                name: market.name,
                                market: market.market,
                                submarket: market.submarket,
                                digits: digitsFromPrices(data.prices, data.decimals),
                                times: data.times,
                                last_price: data.prices[data.prices.length - 1],
                            },
                            category.over,
                            category.under
                        )
                    );
                } catch {
                    // A market without ticks is skipped. It is never invented.
                }
            }
            setBest(pickBestMarket(scans, 200, 0.03));
            setScannedAt(Date.now());
            setHasScanned(true);
            if (!scans.length) setError('Deriv returned no tick data for the available markets.');
        } finally {
            setLoading(false);
        }
    };

    const stake_value = Number(stake);
    const duration_value = Number(duration);
    const can_load =
        !!best && Number.isFinite(stake_value) && stake_value > 0 && Number.isFinite(duration_value) && duration_value > 0;

    const loadBot = async () => {
        if (!best || !can_load) return;
        setLoadError('');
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
            await load({
                block_string: xml,
                file_name: `Digit Scanner ${best.name}`,
                workspace: (window as any).Blockly?.derivWorkspace,
                from: save_types.LOCAL,
                drop_event: null,
                strategy_id: null,
                showIncompatibleStrategyDialog: null,
            });
            dashboard?.setActiveTab(1);
            window.location.hash = 'bot_builder';
            setLoaded(true);
            onClose();
        } catch (err) {
            setLoadError((err as Error)?.message || 'The bot could not be loaded. Try another market.');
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
                                onClick={() => {
                                    setCategory(item.id);
                                    setBest(null);
                                    setHasScanned(false);
                                }}
                            >
                                {item.label}
                            </button>
                        ))}
                    </div>

                    <div className='ac-toolbar'>
                        <button type='button' className='ac-btn ac-btn--primary' onClick={scan} disabled={loading}>
                            {loading ? 'Scanning…' : has_scanned ? 'Rescan' : 'Scan Best Market'}
                        </button>
                        {scanned_at && !loading && (
                            <span className='ac-muted'>Last scan: {new Date(scanned_at).toLocaleTimeString()}</span>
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
                            <label className='ac-field'>
                                <span>Take profit (optional)</span>
                                <input
                                    type='number'
                                    min='0'
                                    step='0.01'
                                    value={take_profit}
                                    placeholder='Not added to the bot'
                                    onChange={event => setTakeProfit(event.target.value)}
                                />
                            </label>
                            <label className='ac-field'>
                                <span>Stop loss (optional)</span>
                                <input
                                    type='number'
                                    min='0'
                                    step='0.01'
                                    value={stop_loss}
                                    placeholder='Not added to the bot'
                                    onChange={event => setStopLoss(event.target.value)}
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
                    {loaded && <p className='ac-alert ac-alert--ok'>Bot loaded in the Bot Builder. It has not started.</p>}
                </div>

                <footer className='ac-modal__foot'>
                    <button type='button' className='ac-btn' onClick={onClose}>
                        Close
                    </button>
                    <button
                        type='button'
                        className='ac-btn ac-btn--primary'
                        onClick={loadBot}
                        disabled={!can_load}
                        title={can_load ? 'Load the bot in the Bot Builder' : 'Scan a market first'}
                    >
                        Load Bot and Trade
                    </button>
                </footer>
            </section>
        </div>
    );
};

export default DigitScanner;
