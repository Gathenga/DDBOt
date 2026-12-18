import React from 'react';
import { getMarketGroups, type TChartMarket } from '@/pages/chart/chart-centre/chart-utils';
import type { TLiveTickStatus } from '@/utils/live-ticks';
import { WINDOW_OPTIONS } from './analysis-utils';
import SignalCard from './signal-card';
import {
    DEFAULT_SIGNAL_MIN_CONFIDENCE,
    DEFAULT_SIGNAL_MIN_SAMPLE,
    DEFAULT_SIGNAL_WINDOW,
    formatSignalDateTime,
    SIGNAL_CONTRACT_TYPES,
    SIGNAL_DIRECTIONS,
    SIGNAL_STRENGTHS,
    STRENGTH_ORDER,
    type TSignal,
    type TSignalContractType,
    type TSignalDirection,
    type TSignalStrength,
    type TVolatilityLevel,
} from './signal-engine';
import SignalPerformancePanel from './signal-performance-panel';
import SignalTradeModal from './signal-trade-modal';
import { useDirectSignalTrade } from './use-direct-signal-trade';
import { type TScanRuntimeStatus, useSignalEngine } from './use-signal-engine';

const STATUS_LABEL: Record<TScanRuntimeStatus, string> = {
    idle: 'READY',
    loading: 'LOADING MARKET HISTORY',
    running: 'SCANNING LIVE',
    paused: 'PAUSED',
    stopped: 'STOPPED',
};

const LIVE_LABEL: Record<TLiveTickStatus, string> = {
    live: 'LIVE',
    connecting: 'CONNECTING',
    reconnecting: 'RECONNECTING',
    disconnected: 'DISCONNECTED',
};

const THRESHOLDS = [
    { value: 40, label: 'Weak evidence and above (40%)' },
    { value: 55, label: 'Default quality threshold (55%)' },
    { value: 68, label: 'Moderate and above (68%)' },
    { value: 82, label: 'Strong and above (82%)' },
    { value: 92, label: 'Very strong only (92%)' },
];

type TSignalScannerProps = {
    markets: TChartMarket[];
};

const SignalScanner = ({ markets }: TSignalScannerProps) => {
    const groups = React.useMemo(() => getMarketGroups(markets), [markets]);
    const [categories, setCategories] = React.useState<string[]>(['synthetic_index']);
    const [window_size, setWindowSize] = React.useState(DEFAULT_SIGNAL_WINDOW);
    const [min_sample, setMinSample] = React.useState(DEFAULT_SIGNAL_MIN_SAMPLE);
    const [min_confidence, setMinConfidence] = React.useState(DEFAULT_SIGNAL_MIN_CONFIDENCE);
    const [scan_contracts, setScanContracts] = React.useState<TSignalContractType[]>([]);

    const [filter_market, setFilterMarket] = React.useState('ALL');
    const [filter_contract, setFilterContract] = React.useState<'ALL' | TSignalContractType>('ALL');
    const [filter_strength, setFilterStrength] = React.useState<'ALL' | TSignalStrength>('ALL');
    const [filter_direction, setFilterDirection] = React.useState<'ALL' | TSignalDirection>('ALL');
    const [filter_duration, setFilterDuration] = React.useState<'ALL' | number>('ALL');
    const [filter_volatility, setFilterVolatility] = React.useState<'ALL' | TVolatilityLevel>('ALL');

    const [selected_signal, setSelectedSignal] = React.useState<TSignal | null>(null);

    const toggleCategory = (value: string) => {
        setCategories(previous =>
            previous.includes(value) ? previous.filter(item => item !== value) : [...previous, value]
        );
    };
    const toggleScanContract = (value: TSignalContractType) => {
        setScanContracts(previous =>
            previous.includes(value) ? previous.filter(item => item !== value) : [...previous, value]
        );
    };

    const engine = useSignalEngine({
        markets,
        categories,
        window_size,
        min_sample,
        min_confidence,
        contracts: scan_contracts.length ? scan_contracts : undefined,
    });
    const direct = useDirectSignalTrade();

    const passes = React.useCallback(
        (signal: TSignal) => {
            if (filter_market !== 'ALL' && signal.symbol !== filter_market) return false;
            if (filter_contract !== 'ALL' && signal.contract_type !== filter_contract) return false;
            if (filter_strength !== 'ALL' && signal.strength !== filter_strength) return false;
            if (filter_direction !== 'ALL' && signal.direction !== filter_direction) return false;
            if (filter_duration !== 'ALL' && signal.duration_ticks !== filter_duration) return false;
            if (filter_volatility !== 'ALL' && signal.volatility_level !== filter_volatility) return false;
            return true;
        },
        [filter_market, filter_contract, filter_strength, filter_direction, filter_duration, filter_volatility]
    );

    const visible_active = React.useMemo(
        () =>
            [...engine.active_signals]
                .filter(passes)
                .sort(
                    (a, b) =>
                        STRENGTH_ORDER[b.strength] - STRENGTH_ORDER[a.strength] ||
                        b.confidence - a.confidence ||
                        b.edge - a.edge
                ),
        [engine.active_signals, passes]
    );
    const visible_history = React.useMemo(
        () => engine.history.filter(passes).sort((a, b) => b.updated_at - a.updated_at),
        [engine.history, passes]
    );

    const strong_count = engine.active_signals.filter(
        signal => signal.strength === 'STRONG' || signal.strength === 'VERY STRONG'
    ).length;
    const expired_count = engine.history.filter(signal => signal.status === 'expired').length;
    const invalidated_count = engine.history.filter(signal => signal.status === 'invalidated').length;
    const can_pause = engine.status === 'running' || engine.status === 'loading';
    const can_resume = engine.status === 'paused' || engine.status === 'stopped';
    const can_stop = engine.status === 'running' || engine.status === 'loading' || engine.status === 'paused';

    const filter_market_options = React.useMemo(() => {
        const ids = new Set<string>();
        [...engine.signals].forEach(signal => ids.add(`${signal.symbol}|${signal.market_name}`));
        return Array.from(ids)
            .map(value => {
                const [symbol, name] = value.split('|');
                return { symbol, name };
            })
            .sort((a, b) => a.name.localeCompare(b.name));
    }, [engine.signals]);

    const clear_filters = () => {
        setFilterMarket('ALL');
        setFilterContract('ALL');
        setFilterStrength('ALL');
        setFilterDirection('ALL');
        setFilterDuration('ALL');
        setFilterVolatility('ALL');
    };

    return (
        <section className='ac-panel ac-signal-scanner'>
            <div className='ac-scan-dashboard' aria-label='Signal Scanner summary'>
                <div>
                    <span>Markets scanned</span>
                    <strong>
                        {engine.series_count} <small>of {engine.pool_count}</small>
                    </strong>
                </div>
                <div>
                    <span>Active signals</span>
                    <strong>{engine.active_signals.length}</strong>
                </div>
                <div>
                    <span>Strong signals</span>
                    <strong>{strong_count}</strong>
                </div>
                <div>
                    <span>Expired signals</span>
                    <strong>{expired_count}</strong>
                </div>
                <div>
                    <span>Invalidated signals</span>
                    <strong>{invalidated_count}</strong>
                </div>
                <div>
                    <span>Scanning status</span>
                    <strong>{STATUS_LABEL[engine.status]}</strong>
                </div>
                <div>
                    <span>Last completed scan</span>
                    <strong>{engine.last_scan_at ? formatSignalDateTime(engine.last_scan_at) : '—'}</strong>
                </div>
                <div>
                    <span>Next scan/update</span>
                    <strong>
                        {engine.status === 'running'
                            ? 'On the next live tick'
                            : engine.status === 'loading'
                              ? 'After history loads'
                              : 'Paused or stopped'}
                    </strong>
                </div>
            </div>

            <div className='ac-toolbar'>
                <span className={`ac-live-status ac-live-status--${engine.connection_status}`} role='status'>
                    <span className='ac-live-status__dot' aria-hidden='true' />
                    {LIVE_LABEL[engine.connection_status]}
                </span>
                <span className='ac-muted'>
                    Live tick streams: {engine.live_count} of {engine.series_count}
                </span>
                {engine.progress && <span className='ac-muted'>{engine.progress}</span>}
            </div>

            <div className='ac-toolbar ac-toolbar--controls' role='group' aria-label='Signal Scanner scanning controls'>
                <button
                    type='button'
                    className='ac-btn ac-btn--primary'
                    onClick={engine.start}
                    disabled={engine.status === 'loading' || engine.status === 'running'}
                >
                    START SCANNING
                </button>
                <button type='button' className='ac-btn' onClick={engine.pause} disabled={!can_pause}>
                    PAUSE SCANNING
                </button>
                <button type='button' className='ac-btn' onClick={engine.resume} disabled={!can_resume}>
                    RESUME SCANNING
                </button>
                <button type='button' className='ac-btn' onClick={engine.stop} disabled={!can_stop}>
                    STOP SCANNING
                </button>
            </div>

            <div className='ac-settings'>
                <h3>Scanner market scope</h3>
                <div className='ac-chips' role='group' aria-label='Signal Scanner market categories'>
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
                <div className='ac-toolbar ac-toolbar--wrap'>
                    <label className='ac-field'>
                        <span>Analysis window</span>
                        <select value={window_size} onChange={event => setWindowSize(Number(event.target.value))}>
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
                        <span>Quality threshold</span>
                        <select value={min_confidence} onChange={event => setMinConfidence(Number(event.target.value))}>
                            {THRESHOLDS.map(option => (
                                <option key={option.value} value={option.value}>
                                    {option.label}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
                <div className='ac-chips' role='group' aria-label='Contracts to scan'>
                    {SIGNAL_CONTRACT_TYPES.map(item => (
                        <button
                            key={item.value}
                            type='button'
                            className={`ac-chip ${scan_contracts.includes(item.value) ? 'is-active' : ''}`}
                            aria-pressed={scan_contracts.includes(item.value)}
                            onClick={() => toggleScanContract(item.value)}
                        >
                            {item.label} ({item.value})
                        </button>
                    ))}
                </div>
            </div>

            <div className='ac-settings ac-filters'>
                <div className='ac-filters__head'>
                    <h3>Signal filters</h3>
                    <button type='button' className='ac-chip' onClick={clear_filters}>
                        Clear filters
                    </button>
                </div>
                <div className='ac-settings__grid'>
                    <label className='ac-field'>
                        <span>Market</span>
                        <select value={filter_market} onChange={event => setFilterMarket(event.target.value)}>
                            <option value='ALL'>All markets</option>
                            {filter_market_options.map(item => (
                                <option key={item.symbol} value={item.symbol}>
                                    {item.name} ({item.symbol})
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className='ac-field'>
                        <span>Contract type</span>
                        <select
                            value={filter_contract}
                            onChange={event => setFilterContract(event.target.value as typeof filter_contract)}
                        >
                            <option value='ALL'>All contract types</option>
                            {SIGNAL_CONTRACT_TYPES.map(item => (
                                <option key={item.value} value={item.value}>
                                    {item.label} ({item.value})
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className='ac-field'>
                        <span>Signal strength</span>
                        <select
                            value={filter_strength}
                            onChange={event => setFilterStrength(event.target.value as typeof filter_strength)}
                        >
                            <option value='ALL'>All strengths</option>
                            {SIGNAL_STRENGTHS.map(item => (
                                <option key={item} value={item}>
                                    {item}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className='ac-field'>
                        <span>Trading direction</span>
                        <select
                            value={filter_direction}
                            onChange={event => setFilterDirection(event.target.value as typeof filter_direction)}
                        >
                            <option value='ALL'>All directions</option>
                            {SIGNAL_DIRECTIONS.map(item => (
                                <option key={item} value={item}>
                                    {item}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className='ac-field'>
                        <span>Recommended tick duration</span>
                        <select
                            value={filter_duration}
                            onChange={event =>
                                setFilterDuration(event.target.value === 'ALL' ? 'ALL' : Number(event.target.value))
                            }
                        >
                            <option value='ALL'>All durations</option>
                            <option value={1}>1 tick</option>
                            <option value={5}>5 ticks</option>
                        </select>
                    </label>
                    <label className='ac-field'>
                        <span>Market volatility</span>
                        <select
                            value={filter_volatility}
                            onChange={event => setFilterVolatility(event.target.value as typeof filter_volatility)}
                        >
                            <option value='ALL'>All volatility levels</option>
                            <option value='low'>Low</option>
                            <option value='medium'>Medium</option>
                            <option value='high'>High</option>
                        </select>
                    </label>
                </div>
                <p className='ac-note'>
                    Filters affect the displayed signals. Minimum evidence confidence is the quality threshold above.
                    Showing {visible_active.length} of {engine.active_signals.length} active signals.
                </p>
            </div>

            {engine.error && <p className='ac-alert ac-alert--error'>{engine.error}</p>}
            {engine.status === 'loading' && (
                <p className='ac-empty'>
                    Loading real tick history from Deriv for {engine.pool_count} selected markets… {engine.progress}
                </p>
            )}
            {engine.status !== 'loading' && engine.series_count > 0 && engine.active_signals.length === 0 && (
                <p className='ac-alert ac-alert--warn'>
                    No market meets the current quality threshold. The scanner does not fabricate opportunities. Lower
                    the threshold or change the scan scope.
                </p>
            )}

            {engine.active_signals.length > 0 && visible_active.length === 0 && (
                <p className='ac-alert ac-alert--warn'>
                    No active signal matches the current filters. Clear the filters to see all active signals.
                </p>
            )}

            {visible_active.length > 0 && (
                <div className='ac-table-wrap'>
                    <table className='ac-table ac-rank-table'>
                        <caption className='ac-sr-only'>Ranked active signals</caption>
                        <thead>
                            <tr>
                                <th>Rank</th>
                                <th>Market</th>
                                <th>Contract</th>
                                <th>Direction</th>
                                <th>Strength</th>
                                <th>Confidence</th>
                                <th>Duration</th>
                                <th>Volatility</th>
                                <th>Expires</th>
                                <th>Status</th>
                            </tr>
                        </thead>
                        <tbody>
                            {visible_active.map((signal, index) => (
                                <tr key={`${signal.id}-${signal.generated_at}`}>
                                    <td data-label='Rank'>#{index + 1}</td>
                                    <td data-label='Market'>
                                        {signal.market_name} ({signal.symbol})
                                    </td>
                                    <td data-label='Contract'>{signal.contract_type}</td>
                                    <td data-label='Direction'>
                                        {signal.direction}
                                        {signal.prediction !== null ? ` ${signal.prediction}` : ''}
                                    </td>
                                    <td data-label='Strength'>{signal.strength}</td>
                                    <td data-label='Confidence'>{signal.confidence}%</td>
                                    <td data-label='Duration'>
                                        {signal.duration_ticks} tick{signal.duration_ticks === 1 ? '' : 's'}
                                    </td>
                                    <td data-label='Volatility'>{signal.volatility_level}</td>
                                    <td data-label='Expires'>{formatSignalDateTime(signal.expires_at)}</td>
                                    <td data-label='Status'>
                                        <span className='ac-signal__status ac-signal__status--active'>● LIVE</span>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            <div className='ac-signal-grid'>
                {visible_active.map(signal => (
                    <SignalCard
                        key={`${signal.id}-${signal.generated_at}`}
                        signal={signal}
                        on_execute={direct.configure}
                        on_inspect={setSelectedSignal}
                        is_executing={direct.running && direct.executing_signal_id === signal.id}
                    />
                ))}
            </div>

            {visible_history.length > 0 && (
                <details className='ac-history'>
                    <summary>Expired and invalidated signals ({visible_history.length})</summary>
                    <div className='ac-table-wrap'>
                        <table className='ac-table'>
                            <caption className='ac-sr-only'>Signal history</caption>
                            <thead>
                                <tr>
                                    <th>Market</th>
                                    <th>Contract</th>
                                    <th>Direction</th>
                                    <th>Strength</th>
                                    <th>Status</th>
                                    <th>Reason</th>
                                    <th>Updated</th>
                                </tr>
                            </thead>
                            <tbody>
                                {visible_history.slice(0, 30).map(signal => (
                                    <tr key={`${signal.id}-${signal.generated_at}-${signal.status}`}>
                                        <td data-label='Market'>
                                            {signal.market_name} ({signal.symbol})
                                        </td>
                                        <td data-label='Contract'>{signal.contract_type}</td>
                                        <td data-label='Direction'>
                                            {signal.direction}
                                            {signal.prediction !== null ? ` ${signal.prediction}` : ''}
                                        </td>
                                        <td data-label='Strength'>{signal.strength}</td>
                                        <td data-label='Status'>{signal.status.toUpperCase()}</td>
                                        <td data-label='Reason'>{signal.status_reason ?? '—'}</td>
                                        <td data-label='Updated'>{formatSignalDateTime(signal.updated_at)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </details>
            )}

            <SignalPerformancePanel />

            <p className='ac-note'>
                The Signal Scanner shares the real Deriv tick feed with AI Smart Scan but has its own scan state,
                ranking, filters and history. Confidence is adjusted evidence against random behaviour, not a guarantee
                or win probability. Duplicate signals for the same market and condition are prevented while the signal
                is active.
            </p>

            {selected_signal && <SignalTradeModal signal={selected_signal} onClose={() => setSelectedSignal(null)} />}
        </section>
    );
};

export default SignalScanner;
