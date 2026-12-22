import React from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { useLiveTicks } from '@/pages/analysis-centre/analysis-api';
import { calculateDigitStats, digitsFromPrices } from '@/pages/analysis-centre/analysis-utils';
import { getBotBlockly } from '../blockly-access';
import './analytics-shortcut.scss';

/**
 * Compact Analysis Tool shortcut for the Bot Builder toolbar.
 * It reads the market that the Bot Builder trade definition uses and shows the
 * same live digit statistics as the Analysis Tool. It reuses the shared tick
 * subscription helper and closes without touching a running bot.
 */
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

const FourDotsIcon = () => (
    <svg viewBox='0 0 24 24' width='18' height='18' aria-hidden='true' focusable='false' fill='currentColor'>
        <circle cx='7' cy='7' r='2.4' />
        <circle cx='17' cy='7' r='2.4' />
        <circle cx='7' cy='17' r='2.4' />
        <circle cx='17' cy='17' r='2.4' />
    </svg>
);

const AnalyticsShortcut = observer(() => {
    const { chart_store } = useStore();
    const [is_open, setOpen] = React.useState(false);
    const [symbol, setSymbol] = React.useState('');

    React.useEffect(() => {
        if (!is_open) return;
        const sync = () => setSymbol(readBotBuilderSymbol(chart_store?.symbol));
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

    const { data, loading, error, connection_status } = useLiveTicks(symbol, 500, is_open && !!symbol);
    const stats = React.useMemo(() => {
        if (!data) return null;
        return calculateDigitStats(digitsFromPrices(data.prices, data.decimals), data.times);
    }, [data]);
    const market = api_base.active_symbols?.find(item => item.symbol === symbol);
    const market_name = (market as { display_name?: string } | undefined)?.display_name || symbol || 'No market selected';

    return (
        <>
            <button
                type='button'
                className={`toolbar__icon toolbar__analysis-trigger${is_open ? ' is-active' : ''}`}
                title='Live analysis for the Bot Builder market'
                aria-label='Open live analysis'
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
                    aria-label='Bot Builder live analysis'
                    onMouseDown={event => event.target === event.currentTarget && setOpen(false)}
                >
                    <div className='bb-analysis'>
                        <header className='bb-analysis__head'>
                            <div>
                                <span className='bb-analysis__eyebrow'>Live Analysis · Bot Builder market</span>
                                <h3>{market_name}</h3>
                                <small>
                                    {symbol ? `${symbol} · ${connection_status}` : 'Open a market in the Bot Builder trade definition.'}
                                </small>
                            </div>
                            <button
                                type='button'
                                className='bb-analysis__close'
                                aria-label='Close live analysis'
                                onClick={() => setOpen(false)}
                            >
                                ×
                            </button>
                        </header>

                        {error && !stats && <p className='bb-analysis__note bb-analysis__note--error'>{error}</p>}
                        {!error && !stats && loading && <p className='bb-analysis__note'>Reading real ticks from Deriv…</p>}

                        {stats && (
                            <>
                                <div className='bb-analysis__summary'>
                                    <span>
                                        Sample <b>{stats.sample_size}</b> ticks
                                    </span>
                                    <span>
                                        Even <b>{stats.sample_size ? ((stats.even / stats.sample_size) * 100).toFixed(1) : '0.0'}%</b>
                                    </span>
                                    <span>
                                        Odd <b>{stats.sample_size ? ((stats.odd / stats.sample_size) * 100).toFixed(1) : '0.0'}%</b>
                                    </span>
                                    <span>
                                        Last digit <b>{stats.last_digit ?? '—'}</b>
                                    </span>
                                </div>
                                <div className='bb-analysis__grid' role='list' aria-label='Digit distribution from recent ticks'>
                                    {stats.counts.map((count, digit) => (
                                        <div
                                            key={digit}
                                            role='listitem'
                                            className={`bb-analysis__digit${stats.last_digit === digit ? ' is-last' : ''}`}
                                            aria-label={`Digit ${digit}: ${(stats.percentages[digit] ?? 0).toFixed(1)} percent, ${count} ticks`}
                                        >
                                            <b>{digit}</b>
                                            <span>{(stats.percentages[digit] ?? 0).toFixed(1)}%</span>
                                            <small>{count} ticks</small>
                                        </div>
                                    ))}
                                </div>
                                <p className='bb-analysis__note'>
                                    Historical digit frequency is descriptive only. It does not predict the next tick.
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
