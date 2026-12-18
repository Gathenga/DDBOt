import React from 'react';
import type { TChartMarket } from '@/pages/chart/chart-centre/chart-utils';
import { getMarketGroups } from '@/pages/chart/chart-centre/chart-utils';
import type { TLiveTickStatus } from '@/utils/live-ticks';
import { WINDOW_OPTIONS } from './analysis-utils';
import SignalCard from './signal-card';
import {
    DEFAULT_SIGNAL_MIN_CONFIDENCE,
    DEFAULT_SIGNAL_MIN_SAMPLE,
    DEFAULT_SIGNAL_WINDOW,
    formatSignalDateTime,
    SIGNAL_CONTRACT_TYPES,
    type TSignal,
    type TSignalContractType,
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

const CONFIDENCE_OPTIONS = [
    { value: 40, label: '40% — include weak evidence' },
    { value: 55, label: '55% — default quality threshold' },
    { value: 68, label: '68% — moderate and above' },
    { value: 82, label: '82% — strong and above' },
    { value: 92, label: '92% — very strong only' },
];

type TSmartScanProps = {
    markets: TChartMarket[];
};

const SmartScan = ({ markets }: TSmartScanProps) => {
    const groups = React.useMemo(() => getMarketGroups(markets), [markets]);
    const [categories, setCategories] = React.useState<string[]>(['synthetic_index']);
    const [selected_markets, setSelectedMarkets] = React.useState<string[]>([]);
    const [window_size, setWindowSize] = React.useState(DEFAULT_SIGNAL_WINDOW);
    const [min_sample, setMinSample] = React.useState(DEFAULT_SIGNAL_MIN_SAMPLE);
    const [min_confidence, setMinConfidence] = React.useState(DEFAULT_SIGNAL_MIN_CONFIDENCE);
    const [contracts, setContracts] = React.useState<TSignalContractType[]>([]);
    const [selected_signal, setSelectedSignal] = React.useState<TSignal | null>(null);

    const available_markets = React.useMemo(
        () => markets.filter(market => market.is_open && categories.includes(market.market)),
        [markets, categories]
    );

    React.useEffect(() => {
        setSelectedMarkets(previous =>
            previous.filter(symbol => available_markets.some(market => market.symbol === symbol))
        );
    }, [available_markets]);

    const toggleCategory = (value: string) => {
        setCategories(previous =>
            previous.includes(value) ? previous.filter(item => item !== value) : [...previous, value]
        );
    };

    const toggleContract = (value: TSignalContractType) => {
        setContracts(previous =>
            previous.includes(value) ? previous.filter(item => item !== value) : [...previous, value]
        );
    };

    const engine = useSignalEngine({
        markets,
        categories,
        symbols: selected_markets,
        window_size,
        min_sample,
        min_confidence,
        contracts: contracts.length ? contracts : undefined,
    });
    const direct = useDirectSignalTrade();

    const strong_count = engine.active_signals.filter(
        signal => signal.strength === 'STRONG' || signal.strength === 'VERY STRONG'
    ).length;
    const expired_count = engine.history.filter(signal => signal.status === 'expired').length;
    const invalidated_count = engine.history.filter(signal => signal.status === 'invalidated').length;
    const can_pause = engine.status === 'running' || engine.status === 'loading';
    const can_resume = engine.status === 'paused' || engine.status === 'stopped';
    const can_stop = engine.status === 'running' || engine.status === 'loading' || engine.status === 'paused';

    return (
        <section className='ac-panel ac-smart-scan'>
            <div className='ac-scan-dashboard' aria-label='AI Smart Scan summary'>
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
                    <span>Expired</span>
                    <strong>{expired_count}</strong>
                </div>
                <div>
                    <span>Invalidated</span>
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
                <div>
                    <span>Live tick streams</span>
                    <strong>
                        {engine.live_count} / {engine.series_count}
                    </strong>
                </div>
            </div>

            <div className='ac-toolbar'>
                <span className={`ac-live-status ac-live-status--${engine.connection_status}`} role='status'>
                    <span className='ac-live-status__dot' aria-hidden='true' />
                    {LIVE_LABEL[engine.connection_status]}
                </span>
                {engine.progress && <span className='ac-muted'>{engine.progress}</span>}
                {engine.status === 'running' && (
                    <span className='ac-muted'>
                        Signals update automatically on live ticks. Expired and invalidated signals leave the live list.
                    </span>
                )}
            </div>

            <div className='ac-toolbar ac-toolbar--controls' role='group' aria-label='Scanning controls'>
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
                <h3>Scan scope and quality threshold</h3>
                <div className='ac-chips' role='group' aria-label='AI Smart Scan market categories'>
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
                    <label className='ac-field ac-field--wide'>
                        <span>Specific markets (optional — Ctrl/Cmd-click to select more than one)</span>
                        <select
                            multiple
                            size={4}
                            value={selected_markets}
                            onChange={event =>
                                setSelectedMarkets(
                                    Array.from(event.target.selectedOptions)
                                        .map(option => option.value)
                                        .filter(Boolean)
                                )
                            }
                        >
                            {available_markets.map(market => (
                                <option key={market.symbol} value={market.symbol}>
                                    {market.name} ({market.symbol})
                                </option>
                            ))}
                        </select>
                    </label>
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
                        <span>Minimum evidence confidence</span>
                        <select value={min_confidence} onChange={event => setMinConfidence(Number(event.target.value))}>
                            {CONFIDENCE_OPTIONS.map(option => (
                                <option key={option.value} value={option.value}>
                                    {option.label}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
                {selected_markets.length > 0 && (
                    <button type='button' className='ac-chip' onClick={() => setSelectedMarkets([])}>
                        Clear specific markets ({selected_markets.length})
                    </button>
                )}
                <div className='ac-chips' role='group' aria-label='Contract types'>
                    {SIGNAL_CONTRACT_TYPES.map(item => (
                        <button
                            key={item.value}
                            type='button'
                            className={`ac-chip ${contracts.includes(item.value) ? 'is-active' : ''}`}
                            aria-pressed={contracts.includes(item.value)}
                            onClick={() => toggleContract(item.value)}
                        >
                            {item.label} ({item.value})
                        </button>
                    ))}
                </div>
                <p className='ac-note'>
                    No contract is selected: the scanner tests every contract type. Select contracts to restrict the
                    scan. Changing the categories, markets or window restarts the live scan with fresh history.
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
                    No market meets the current evidence threshold. The scanner does not invent signals to fill the
                    cards. Lower the threshold or widen the market selection to see weaker evidence.
                </p>
            )}

            <div className='ac-signal-grid'>
                {engine.active_signals.map(signal => (
                    <SignalCard
                        key={`${signal.id}-${signal.generated_at}`}
                        signal={signal}
                        on_execute={direct.configure}
                        on_inspect={setSelectedSignal}
                        is_executing={direct.running && direct.executing_signal_id === signal.id}
                    />
                ))}
            </div>

            {engine.history.length > 0 && (
                <details className='ac-history'>
                    <summary>Expired and invalidated signals ({engine.history.length})</summary>
                    <div className='ac-signal-grid ac-signal-grid--history'>
                        {engine.history.slice(0, 12).map(signal => (
                            <SignalCard
                                key={`${signal.id}-${signal.generated_at}-${signal.status}`}
                                signal={signal}
                                on_inspect={setSelectedSignal}
                                show_actions={false}
                            />
                        ))}
                    </div>
                </details>
            )}

            <SignalPerformancePanel />

            <p className='ac-note'>
                Confidence is a multiple-comparison adjusted statistical evidence score against a fair random tick
                model. It is not the probability of winning. Synthetic markets are random. Past digit frequency does not
                make a digit more likely next. An overdue digit is shown only as an observation and is not used as a
                reason to trade. This is analysis, not financial advice.
            </p>

            {selected_signal && <SignalTradeModal signal={selected_signal} onClose={() => setSelectedSignal(null)} />}
        </section>
    );
};

export default SmartScan;
