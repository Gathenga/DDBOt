import React from 'react';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import DisplayAmount from '@/components/display-amount/display-amount';
import { CelebrationSoundSettings } from '@/components/trade-celebration';
import { useStore } from '@/hooks/useStore';
import { loadXmlIntoBotBuilder } from '@/pages/bot-builder/load-xml-bot';
import { TChartMarket } from '@/pages/chart/chart-centre/chart-utils';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import { getMaxOpenContracts, useExecutionTiming } from '@/utils/execution-mode';
import { fetchSupportedContractTypesOrNull, fetchTicks, type TTickData, useLiveTickFeed } from './analysis-api';
import {
    appendTickToSeries,
    buildDigitBotXml,
    digitsFromPrices,
    formatPercent,
    freshnessLabel,
} from './analysis-utils';
import {
    evaluateMarket,
    getScannerStrategy,
    recommendMarket,
    SCANNER_LIMITED_SAMPLE,
    SCANNER_SELECTION_NOTE,
    SCANNER_STRATEGIES,
    type TScannerEvaluation,
} from './scanner-engine';
import {
    pauseScannerTrading,
    resetScannerTrading,
    resumeScannerTrading,
    startScannerTrading,
    stopScannerTrading,
    type TScannerRule,
    type TScannerSpeed,
    type TScannerTraderConfig,
    useScannerTraderStore,
    validateScannerConfig,
} from './scanner-trader';
import { isRealAuthorized, setRealAuthorized } from './signal-direct-trade';
import './scanner-pro.scss';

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
const MAX_MARKETS = 40;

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

const isEligibleMarket = (market: TChartMarket): boolean => {
    if (!market.is_open || market.is_suspended || !market.symbol) return false;
    return (
        market.market === 'synthetic_index' ||
        /synthetic|volatility|crash|boom|step|jump|range|drift|skew/i.test(
            `${market.market} ${market.market_label} ${market.name}`
        )
    );
};

const defaultConfigFor = (evaluation: TScannerEvaluation): TScannerTraderConfig => ({
    symbol: evaluation.symbol,
    market_name: evaluation.name,
    market: evaluation.market,
    submarket: evaluation.submarket,
    initial: { side: evaluation.side, barrier: evaluation.barrier },
    recovery: evaluation.side === 'over' ? { side: 'under', barrier: 7 } : { side: 'over', barrier: 2 },
    recovery_after_losses: 1,
    stake: 1,
    take_profit: 5,
    stop_loss: 5,
    martingale_multiplier: 2,
    max_recovery_steps: 3,
    max_consecutive_losses: 3,
    duration_ticks: 1,
    execution_speed: 'slow',
    max_concurrent_contracts: getMaxOpenContracts(),
    max_stake: 20,
    max_total_exposure: 100,
    session_minutes: 60,
    max_trades: 20,
});

const ruleLabel = (rule: TScannerRule | null) => (rule ? `${rule.side.toUpperCase()} ${rule.barrier}` : '—');

const statusLabel = (evaluation: TScannerEvaluation): string => {
    if (evaluation.quality === 'high_confidence') return 'HIGH CONFIDENCE';
    if (evaluation.quality === 'moderate') return 'SUPPORTED EDGE';
    if (evaluation.quality === 'weak') return 'LIMITED EVIDENCE';
    if (evaluation.quality === 'no_edge') return 'BELOW EVEN-CHANCE';
    return 'INSUFFICIENT DATA';
};

const limitedEvidence = (evaluation: TScannerEvaluation): boolean => evaluation.sample_size < SCANNER_LIMITED_SAMPLE;

const DigitDistribution = ({ evaluation }: { evaluation: TScannerEvaluation }) => {
    const counts = evaluation.digit_counts;
    const max = Math.max(1, ...counts);
    const min = Math.min(...counts);
    const total = evaluation.sample_size;
    return (
        <div className='ds-digits' role='list' aria-label={`Last digit frequencies for ${evaluation.name}`}>
            {counts.map((count, digit) => {
                const winning = evaluation.side === 'over' ? digit > evaluation.barrier : digit < evaluation.barrier;
                const pct = total ? (count / total) * 100 : 0;
                const is_top = total > 0 && count === max;
                const is_lowest = total > 0 && count === min && max !== min;
                return (
                    <div
                        key={digit}
                        className={`ds-digit ${winning ? 'is-win' : 'is-lose'}${is_top ? ' is-top' : ''}${is_lowest ? ' is-lowest' : ''}`}
                        role='listitem'
                        aria-label={`Digit ${digit}: ${pct.toFixed(1)} percent, ${count} ticks${is_top ? ', most frequent' : ''}${is_lowest ? ', least frequent' : ''}${winning ? ', winning digit' : ''}`}
                    >
                        <span className='ds-digit__num'>
                            {is_top && (
                                <span className='ds-digit__crown' aria-hidden='true'>
                                    ★
                                </span>
                            )}
                            {digit}
                        </span>
                        <span className='ds-digit__pct'>{pct.toFixed(1)}%</span>
                        <span className='ds-digit__count'>{count} ticks</span>
                        <span className='ds-digit__bar' aria-hidden='true'>
                            <i style={{ height: `${Math.max(5, (count / max) * 100)}%` }} />
                        </span>
                    </div>
                );
            })}
        </div>
    );
};

const fmtMs = (value: number | null | undefined): string =>
    value === null || value === undefined ? '—' : `${Math.round(value)} ms`;

const ScannerMonitor = () => {
    const trade = useScannerTraderStore();
    const telemetry = useExecutionTiming();
    const metrics = telemetry.metrics;
    const config = trade.config;
    const settled = trade.wins + trade.losses;
    const win_rate = settled ? (trade.wins / settled) * 100 : 0;
    const tp_progress =
        config && config.take_profit > 0 ? Math.min(100, Math.max(0, (trade.profit / config.take_profit) * 100)) : 0;
    const sl_progress =
        config && config.stop_loss > 0 ? Math.min(100, Math.max(0, (-trade.profit / config.stop_loss) * 100)) : 0;
    const remaining_recovery = config ? Math.max(0, config.max_recovery_steps - trade.step) : 0;
    const d = trade.diagnostics;
    const time_text = (value: number | null) =>
        value
            ? new Date(value).toLocaleTimeString(undefined, { hour12: false }) +
              `.${String(value % 1000).padStart(3, '0')}`
            : '—';

    if (trade.phase === 'idle' && !trade.config) return null;

    return (
        <section className='ds-monitor' aria-label='Live trading monitor' data-testid='ds-monitor'>
            <div className='ds-monitor__head'>
                <div>
                    <span className={`ds-pill ${trade.running ? 'is-live' : trade.error ? 'is-error' : 'is-idle'}`}>
                        <i aria-hidden='true' />{' '}
                        {trade.running
                            ? trade.paused
                                ? 'PAUSED'
                                : 'RUNNING'
                            : trade.error
                              ? 'STOPPED WITH ERROR'
                              : 'STOPPED'}
                    </span>
                    <h3>{trade.running ? 'Live trading monitor' : 'Trading session ended'}</h3>
                    <p className='ds-muted'>
                        {trade.market_name} ({trade.symbol}) · {trade.is_demo ? 'DEMO' : 'REAL'} account {trade.account}{' '}
                        · currency {trade.currency}
                    </p>
                </div>
                <div className='ds-monitor__controls'>
                    <button
                        type='button'
                        className='ds-btn'
                        onClick={pauseScannerTrading}
                        disabled={!trade.running || trade.paused}
                        data-testid='ds-pause'
                    >
                        PAUSE
                    </button>
                    <button
                        type='button'
                        className='ds-btn'
                        onClick={resumeScannerTrading}
                        disabled={!trade.running || !trade.paused}
                        data-testid='ds-resume'
                    >
                        RESUME
                    </button>
                    <button
                        type='button'
                        className='ds-btn ds-btn--danger'
                        onClick={stopScannerTrading}
                        disabled={!trade.running}
                        data-testid='ds-stop'
                    >
                        STOP TRADE
                    </button>
                </div>
            </div>

            {trade.error && (
                <p className='ds-alert ds-alert--error' role='alert'>
                    {trade.error}
                </p>
            )}
            {trade.status_text && (
                <p className='ds-status-text' role='status'>
                    {trade.status_text}
                </p>
            )}
            {trade.stop_reason && !trade.running && (
                <p className='ds-alert ds-alert--info'>Stop reason: {trade.stop_reason}</p>
            )}

            <div className='ds-stats'>
                <div>
                    <span>Current market</span>
                    <strong>{trade.market_name}</strong>
                </div>
                <div>
                    <span>Current strategy</span>
                    <strong>{ruleLabel(trade.current_rule)}</strong>
                </div>
                <div>
                    <span>Current stake</span>
                    <strong>
                        {trade.current_stake.toFixed(2)} {trade.currency}
                        <DisplayAmount amount={trade.current_stake} currency={trade.currency} />
                    </strong>
                </div>
                <div>
                    <span>Current contract</span>
                    <strong>{trade.active_contract_id ?? '—'}</strong>
                </div>
                <div>
                    <span>Trades</span>
                    <strong>{trade.trades}</strong>
                </div>
                <div>
                    <span>Winning trades</span>
                    <strong>{trade.wins}</strong>
                </div>
                <div>
                    <span>Losing trades</span>
                    <strong>{trade.losses}</strong>
                </div>
                <div>
                    <span>Win rate</span>
                    <strong>{win_rate.toFixed(1)}%</strong>
                </div>
                <div>
                    <span>Total stake</span>
                    <strong>
                        {trade.total_stake.toFixed(2)} {trade.currency}
                        <DisplayAmount amount={trade.total_stake} currency={trade.currency} />
                    </strong>
                </div>
                <div>
                    <span>Total payout</span>
                    <strong>
                        {trade.total_payout.toFixed(2)} {trade.currency}
                        <DisplayAmount amount={trade.total_payout} currency={trade.currency} />
                    </strong>
                </div>
                <div>
                    <span>Current profit / loss</span>
                    <strong className={trade.profit >= 0 ? 'is-up' : 'is-down'}>
                        {trade.profit.toFixed(2)} {trade.currency}
                        <DisplayAmount amount={trade.profit} currency={trade.currency} />
                    </strong>
                </div>
                <div>
                    <span>Martingale level</span>
                    <strong>{trade.step}</strong>
                </div>
                <div>
                    <span>Remaining recovery attempts</span>
                    <strong>{remaining_recovery}</strong>
                </div>
                <div>
                    <span>Connection</span>
                    <strong>{trade.connection_status.toUpperCase()}</strong>
                </div>
            </div>

            <div className='ds-progress-grid'>
                <div>
                    <span>
                        Take-profit progress{' '}
                        {config?.take_profit ? `(${config.take_profit.toFixed(2)} ${trade.currency})` : ''}
                    </span>
                    <div className='ds-progress'>
                        <i style={{ width: `${tp_progress}%` }} className='is-tp' />
                    </div>
                </div>
                <div>
                    <span>
                        Stop-loss progress{' '}
                        {config?.stop_loss ? `(${config.stop_loss.toFixed(2)} ${trade.currency})` : ''}
                    </span>
                    <div className='ds-progress'>
                        <i style={{ width: `${sl_progress}%` }} className='is-sl' />
                    </div>
                </div>
            </div>

            <details className='ds-diag' open={Boolean(d)}>
                <summary>Execution diagnostics (latest trade and session latency)</summary>
                {d ? (
                    <div className='ds-diag__grid' data-testid='ds-latest-diagnostics'>
                        <span>
                            Tick received <strong>{time_text(d.tick_received_at)}</strong>
                            {d.tick_server_epoch !== null ? ` (server ${d.tick_server_epoch})` : ''}
                        </span>
                        <span>
                            Signal generated <strong>{time_text(d.signal_generated_at)}</strong> ·{' '}
                            <strong>{fmtMs(d.tick_to_signal_ms)}</strong>
                        </span>
                        <span>
                            Proposal requested <strong>{time_text(d.proposal_requested_at)}</strong>
                        </span>
                        <span>
                            Proposal received <strong>{time_text(d.proposal_received_at)}</strong> ·{' '}
                            <strong>{fmtMs(d.proposal_response_ms)}</strong>
                            {d.proposal_reused ? ' · prepared quote reused' : ''}
                        </span>
                        <span>
                            Purchase requested <strong>{time_text(d.purchase_requested_at)}</strong>
                        </span>
                        <span>
                            Purchase confirmed <strong>{time_text(d.purchase_confirmed_at)}</strong> · buy ack{' '}
                            <strong>{fmtMs(d.buy_ack_ms)}</strong>
                        </span>
                        <span>
                            Contract opened <strong>{time_text(d.contract_opened_at)}</strong>
                        </span>
                        <span>
                            Contract settled <strong>{time_text(d.contract_settled_at)}</strong>
                        </span>
                        <span>
                            Total tick to purchase <strong>{fmtMs(d.total_latency_ms)}</strong>
                        </span>
                        <span>
                            Observed signal digit <strong>{d.observed_digit ?? '—'}</strong> (signal tick only)
                        </span>
                        <span>
                            Accepted entry spot <strong>{d.entry_spot ?? '—'}</strong> · Deriv entry digit{' '}
                            <strong>{d.entry_digit ?? '—'}</strong>
                        </span>
                        <span>
                            Exit spot <strong>{d.exit_spot ?? '—'}</strong> · Deriv exit digit{' '}
                            <strong>{d.exit_digit ?? '—'}</strong>
                        </span>
                        <span>
                            Execution mode <strong>{d.mode.toUpperCase()}</strong>
                        </span>
                        <span>
                            Request id <strong>{d.request_id ?? '—'}</strong>
                        </span>
                        {d.reject_reason && (
                            <span>
                                Rejected <strong>{d.reject_reason}</strong>
                            </span>
                        )}
                    </div>
                ) : (
                    <p className='ds-muted'>No contract has been quoted or purchased yet.</p>
                )}
                <div className='ds-diag__grid' data-testid='ds-execution-metrics'>
                    <span>
                        Tick → purchase avg <strong>{fmtMs(metrics.signal_to_purchase.average_ms)}</strong>
                    </span>
                    <span>
                        median <strong>{fmtMs(metrics.signal_to_purchase.median_ms)}</strong>
                    </span>
                    <span>
                        95th percentile <strong>{fmtMs(metrics.signal_to_purchase.p95_ms)}</strong>
                    </span>
                    <span>
                        Tick → signal avg <strong>{fmtMs(metrics.tick_to_signal.average_ms)}</strong>
                    </span>
                    <span>
                        Quote response avg <strong>{fmtMs(metrics.proposal_response.average_ms)}</strong>
                    </span>
                    <span>
                        Buy acknowledgement avg <strong>{fmtMs(metrics.buy_acknowledgement.average_ms)}</strong>
                    </span>
                    <span>
                        Open → settled avg <strong>{fmtMs(metrics.contract_open_to_settle.average_ms)}</strong>
                    </span>
                    <span>
                        Confirmed purchases <strong>{metrics.confirmed_purchases}</strong>
                    </span>
                    <span>
                        Rejected purchases <strong>{metrics.rejected_purchases}</strong>
                    </span>
                    <span>
                        Rejection rate <strong>{(metrics.purchase_rejection_rate * 100).toFixed(1)}%</strong>
                    </span>
                    <span>
                        Missed eligible signals <strong>{metrics.missed_signals}</strong>
                    </span>
                    <span>
                        Missed signal rate <strong>{(metrics.missed_signal_rate * 100).toFixed(1)}%</strong>
                    </span>
                    <span>
                        Skipped eligible ticks <strong>{metrics.skipped_eligible_ticks}</strong>
                    </span>
                    <span>
                        Duplicate requests blocked <strong>{metrics.duplicate_requests_blocked}</strong>
                    </span>
                    <span>
                        Prepared quotes reused <strong>{metrics.proposals_reused}</strong>
                    </span>
                    <span>
                        WebSocket reconnects <strong>{metrics.reconnects}</strong>
                    </span>
                </div>
                {telemetry.log.length > 0 && (
                    <div className='ds-table-wrap'>
                        <table className='ds-table' data-testid='ds-execution-log'>
                            <caption className='ds-sr'>Execution telemetry log</caption>
                            <thead>
                                <tr>
                                    <th>Mode</th>
                                    <th>Tick</th>
                                    <th>Tick → signal</th>
                                    <th>Quote</th>
                                    <th>Buy ack</th>
                                    <th>Tick → buy</th>
                                    <th>Outcome</th>
                                </tr>
                            </thead>
                            <tbody>
                                {telemetry.log.slice(0, 12).map(item => (
                                    <tr key={item.id}>
                                        <td>{String(item.mode).toUpperCase()}</td>
                                        <td>{item.tick_id ?? '—'}</td>
                                        <td>{fmtMs(item.tick_to_signal_ms)}</td>
                                        <td>{fmtMs(item.proposal_response_ms)}</td>
                                        <td>{fmtMs(item.buy_ack_ms)}</td>
                                        <td>{fmtMs(item.signal_to_purchase_ms ?? item.total_latency_ms)}</td>
                                        <td>
                                            {item.outcome.toUpperCase()}
                                            {item.reject_reason ? ` · ${item.reject_reason}` : ''}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <p className='ds-muted'>
                    Latency is measured from the entry tick to Deriv&apos;s purchase confirmation, using local
                    performance.now() timings and the server tick epoch. A tick-driven signal cannot guarantee entry at
                    the exact instant of the observed tick; Deriv sets the entry from the accepted purchase and contract
                    terms. FASTER modes never bypass account, currency, stake, risk or confirmation checks.
                </p>
            </details>

            {trade.records.length > 0 && (
                <div className='ds-table-wrap'>
                    <table className='ds-table'>
                        <caption className='ds-sr'>Contracts from this scanner session</caption>
                        <thead>
                            <tr>
                                <th>Contract ID</th>
                                <th>Rule</th>
                                <th>Stake</th>
                                <th>Step</th>
                                <th>Status</th>
                                <th>Profit / loss</th>
                            </tr>
                        </thead>
                        <tbody>
                            {trade.records.map(item => (
                                <tr key={item.contract_id}>
                                    <td>{item.contract_id}</td>
                                    <td>{item.rule_label}</td>
                                    <td>
                                        {item.stake.toFixed(2)} {trade.currency}
                                        <DisplayAmount amount={item.stake} currency={trade.currency} />
                                    </td>
                                    <td>{item.step}</td>
                                    <td>{item.outcome.toUpperCase()}</td>
                                    <td>
                                        {item.profit === null ? '—' : `${item.profit.toFixed(2)} ${trade.currency}`}
                                        {item.profit !== null && (
                                            <DisplayAmount amount={item.profit} currency={trade.currency} />
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
};

const DigitScanner = observer(({ markets, onClose }: TDigitScanner) => {
    const session = useTradingSession();
    const store = useStore();
    const client = store?.client;
    const dashboard = store?.dashboard;
    const trade = useScannerTraderStore();

    const [strategy_id, setStrategyId] = React.useState('over-2');
    const [series, setSeries] = React.useState<Record<string, TScannedMarket>>({});
    const [scanned_at, setScannedAt] = React.useState<number | null>(null);
    const [loading, setLoading] = React.useState(false);
    const [progress, setProgress] = React.useState('');
    const [error, setError] = React.useState('');
    const [has_scanned, setHasScanned] = React.useState(false);
    const [live_symbols, setLiveSymbols] = React.useState<string[]>([]);
    const [selected, setSelected] = React.useState<TScannerEvaluation | null>(null);
    const [config, setConfig] = React.useState<TScannerTraderConfig | null>(null);
    const [view, setView] = React.useState<'scan' | 'config'>('scan');
    const [real_confirm, setRealConfirm] = React.useState(false);
    const [builder_message, setBuilderMessage] = React.useState('');
    const [busy_builder, setBusyBuilder] = React.useState(false);
    const [unsupported_count, setUnsupportedCount] = React.useState(0);

    const close_ref = React.useRef<HTMLButtonElement>(null);
    const strategy = getScannerStrategy(strategy_id);
    const locked = trade.running;

    const loginid = client?.loginid || session.loginid || '';
    const currency = String(client?.currency || session.currency || 'USD').toUpperCase();
    const balance = Number(client?.balance ?? session.balance ?? 0);
    const is_authenticated = !!(session.is_logged_in && loginid);
    const is_demo = client?.is_virtual !== false;
    const real_authorized = isRealAuthorized(loginid);

    const close = React.useCallback(() => {
        if (trade.running) {
            setError('Stop the running trade session before you close the scanner.');
            return;
        }
        onClose();
    }, [onClose, trade.running]);

    React.useEffect(() => {
        close_ref.current?.focus();
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !trade.running) onClose();
        };
        document.addEventListener('keydown', on_key);
        const previous = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.removeEventListener('keydown', on_key);
            document.body.style.overflow = previous;
        };
    }, [onClose, trade.running]);

    const evaluations = React.useMemo<TScannerEvaluation[]>(
        () =>
            Object.entries(series).map(([symbol, entry]) =>
                evaluateMarket(
                    {
                        symbol,
                        name: entry.name,
                        market: entry.market,
                        submarket: entry.submarket,
                        digits: digitsFromPrices(entry.data.prices, entry.data.decimals),
                        times: entry.data.times,
                        prices: entry.data.prices,
                    },
                    strategy
                )
            ),
        [series, strategy]
    );

    const recommendation = React.useMemo(() => recommendMarket(evaluations), [evaluations]);
    const best = recommendation.best;
    const ranked_candidates = recommendation.ranked;

    const { live_count, status: feed_status } = useLiveTickFeed(
        live_symbols,
        has_scanned && live_symbols.length > 0,
        tick => {
            setSeries(current => {
                const entry = current[tick.symbol];
                if (!entry) return current;
                const next_data = appendTickToSeries(entry.data, tick.price, tick.time, SCAN_WINDOW);
                if (next_data === entry.data) return current;
                return { ...current, [tick.symbol]: { ...entry, data: next_data } };
            });
        }
    );

    const scan = async () => {
        if (trade.running) return;
        const seen = new Set<string>();
        const pool = markets
            .filter(isEligibleMarket)
            .filter(market => {
                if (seen.has(market.symbol)) return false;
                seen.add(market.symbol);
                return true;
            })
            .slice(0, MAX_MARKETS);
        if (!pool.length) {
            setError('No open synthetic or derived markets are available. Check the Deriv connection.');
            return;
        }
        setLoading(true);
        setError('');
        setBuilderMessage('');
        setSeries({});
        setHasScanned(false);
        setLiveSymbols([]);
        setScannedAt(null);
        setSelected(null);
        setUnsupportedCount(0);
        setView('scan');
        let done = 0;
        let unsupported = 0;
        const next: Record<string, TScannedMarket> = {};
        try {
            await mapLimit(pool, 4, async market => {
                try {
                    const data = await fetchTicks(market.symbol, SCAN_WINDOW);
                    if (!digitsFromPrices(data.prices, data.decimals).length) return;
                    // A market is only a candidate when Deriv really offers the
                    // selected contract type for it. A market that cannot trade
                    // DIGITOVER/DIGITUNDER is skipped before ranking, so the
                    // scanner never recommends a market whose quote will fail.
                    const supported = await fetchSupportedContractTypesOrNull(market.symbol);
                    if (supported !== null && !supported.includes(strategy.contract_type)) {
                        unsupported += 1;
                        return;
                    }
                    next[market.symbol] = {
                        name: market.name,
                        market: market.market,
                        submarket: market.submarket,
                        data,
                    };
                } catch {
                    // A market without real tick data is skipped. Nothing is invented.
                } finally {
                    done += 1;
                    setProgress(`${done} of ${pool.length} markets analysed`);
                }
            });
            setUnsupportedCount(unsupported);
            setSeries(next);
            setScannedAt(Date.now());
            setHasScanned(true);
            const initial = recommendMarket(
                Object.entries(next).map(([symbol, entry]) =>
                    evaluateMarket(
                        {
                            symbol,
                            name: entry.name,
                            market: entry.market,
                            submarket: entry.submarket,
                            digits: digitsFromPrices(entry.data.prices, entry.data.decimals),
                            times: entry.data.times,
                            prices: entry.data.prices,
                        },
                        strategy
                    )
                )
            );
            setLiveSymbols(initial.ranked.slice(0, 6).map(item => item.symbol));
            if (!Object.keys(next).length)
                setError('Deriv returned no tick data for the eligible markets. No result was created.');
        } finally {
            setLoading(false);
            setProgress('');
        }
    };

    const openConfig = (evaluation: TScannerEvaluation) => {
        setSelected(evaluation);
        setConfig(defaultConfigFor(evaluation));
        setError('');
        setBuilderMessage('');
        setRealConfirm(false);
        setView('config');
    };

    const loadIntoBuilder = async () => {
        if (!selected || busy_builder) return;
        if (trade.running) {
            setBuilderMessage('Stop the running trade session before you load the bot into Bot Builder.');
            return;
        }
        setBusyBuilder(true);
        setBuilderMessage('');
        try {
            const xml = buildDigitBotXml({
                symbol: selected.symbol,
                market: selected.market,
                submarket: selected.submarket,
                contract_type: selected.contract_type,
                prediction: selected.barrier,
                stake: config?.stake ?? 1,
                duration: config?.duration_ticks ?? 1,
                duration_unit: 't',
                currency,
            });
            const name = `Digit Scanner ${selected.name} ${selected.strategy_label}`;
            const result = await loadXmlIntoBotBuilder({ xml, file_name: `${name}.xml`, display_name: name });
            if (!result.ok) {
                setBuilderMessage(result.error);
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
            setBusyBuilder(false);
        }
    };

    const config_validation = React.useMemo(
        () => (config ? validateScannerConfig(config, balance, currency) : null),
        [config, balance, currency]
    );

    const update_config = (patch: Partial<TScannerTraderConfig>) =>
        setConfig(current => (current ? { ...current, ...patch } : current));

    const startTrade = async () => {
        if (!config || !config_validation?.ok) return;
        setError('');
        const started = await startScannerTrading(config, {
            loginid,
            currency,
            balance,
            is_demo,
            is_connected: session.is_connected,
            is_logged_in: is_authenticated,
            real_authorized: is_demo || (real_authorized && real_confirm),
        });
        if (!started) setError('The trade session could not start. Read the monitor message below.');
    };

    const renderEvaluationCard = (evaluation: TScannerEvaluation, index: number, featured = false) => (
        <article
            key={evaluation.symbol}
            className={`ds-market ${featured ? 'is-featured' : ''} ${evaluation.high_confidence ? 'is-high' : ''} ${index === 0 ? 'is-first' : ''}`}
            data-testid={`ds-market-${evaluation.symbol}`}
        >
            <div className='ds-market__head'>
                <span className='ds-market__rank'>#{index + 1}</span>
                <div className='ds-market__title'>
                    <h4>{evaluation.name}</h4>
                    <span className='ds-muted'>
                        {evaluation.symbol} · {evaluation.strategy_label} · {evaluation.volatility_level} volatility ·
                        data {freshnessLabel(evaluation.last_time)}
                    </span>
                </div>
                <span className={`ds-badge is-${evaluation.quality}`}>{statusLabel(evaluation)}</span>
            </div>
            <div className='ds-market__chips'>
                <span className='ds-chip ds-chip--strategy'>
                    Strategy <strong>{evaluation.strategy_label}</strong>
                </span>
                <span className={`ds-chip ds-chip--vol is-${evaluation.volatility_level.toLowerCase()}`}>
                    <strong>{evaluation.volatility_level}</strong> volatility
                </span>
                <span className='ds-chip ds-chip--conf'>
                    Confidence <strong>{evaluation.confidence}%</strong>
                </span>
                <span className='ds-chip ds-chip--signal'>
                    Signal <strong>{evaluation.signal_strength}/100</strong>
                </span>
            </div>
            <div className='ds-market__scores'>
                <div className='ds-score ds-score--main'>
                    <span>Conservative confidence</span>
                    <strong>{evaluation.confidence}%</strong>
                    <div className='ds-meter'>
                        <i style={{ width: `${evaluation.confidence}%` }} />
                    </div>
                </div>
                <div className='ds-score'>
                    <span>Empirical win rate (validation)</span>
                    <strong>{formatPercent(evaluation.out_of_sample_rate)}</strong>
                </div>
                <div className='ds-score'>
                    <span>Estimated probability</span>
                    <strong>{formatPercent(evaluation.estimated_probability)}</strong>
                </div>
                <div className='ds-score'>
                    <span>Signal strength</span>
                    <strong>{evaluation.signal_strength}/100</strong>
                </div>
                <div className='ds-score'>
                    <span>Validation sample</span>
                    <strong>
                        {evaluation.validation_size} / {evaluation.sample_size}
                    </strong>
                </div>
                <div className='ds-score'>
                    <span>Even-chance rate</span>
                    <strong>{formatPercent(evaluation.expected_rate)}</strong>
                </div>
            </div>
            <p className='ds-market__reason'>{evaluation.reason}</p>
            <details className='ds-market__details'>
                <summary>Inspect supporting analysis</summary>
                <DigitDistribution evaluation={evaluation} />
                <p className='ds-muted'>
                    Training window: {evaluation.train_size} ticks, win rate {formatPercent(evaluation.train_rate)}.
                    Validation window: {evaluation.validation_size} ticks, win rate{' '}
                    {formatPercent(evaluation.out_of_sample_rate)}. 95% confidence interval{' '}
                    {formatPercent(evaluation.confidence_interval_lower)} –{' '}
                    {formatPercent(evaluation.confidence_interval_upper)}. Estimated probability is shrunk toward the
                    even-chance rate; a confidence score is not a guarantee of the next tick.
                </p>
            </details>
            <div className='ds-market__actions'>
                {evaluation.suitable ? (
                    <button
                        type='button'
                        className='ds-btn ds-btn--primary'
                        onClick={() => openConfig(evaluation)}
                        data-testid='ds-set-load'
                    >
                        SET AND LOAD BOT
                    </button>
                ) : (
                    <span className='ds-muted'>
                        {evaluation.fresh
                            ? 'Not enough live tick data yet. More ticks are needed before this market can be loaded.'
                            : 'The tick feed is stale. Wait for fresh live ticks before loading this market.'}
                    </span>
                )}
            </div>
        </article>
    );

    return (
        <div className='ds-overlay' onMouseDown={event => event.target === event.currentTarget && close()}>
            <section
                className='ds-shell'
                role='dialog'
                aria-modal='true'
                aria-labelledby='digit-scanner-title'
                data-testid='scanner-pro'
            >
                <div className='ds-bg' aria-hidden='true'>
                    <span className='ds-bg__grid' />
                    <span className='ds-bg__orb ds-bg__orb--a' />
                    <span className='ds-bg__orb ds-bg__orb--b' />
                    <svg className='ds-bg__chart' viewBox='0 0 1200 320' preserveAspectRatio='none'>
                        <polyline
                            className='ds-bg__line ds-bg__line--a'
                            points='0,250 90,225 170,238 260,180 350,196 440,130 540,158 630,104 730,134 820,84 920,110 1010,62 1110,88 1200,44'
                        />
                        <polyline
                            className='ds-bg__line ds-bg__line--b'
                            points='0,285 100,262 190,274 280,236 380,254 470,206 560,224 660,176 760,196 860,152 960,172 1060,128 1200,150'
                        />
                    </svg>
                    <span className='ds-bg__candle ds-bg__candle--1' />
                    <span className='ds-bg__candle ds-bg__candle--2' />
                    <span className='ds-bg__candle ds-bg__candle--3' />
                    <span className='ds-bg__candle ds-bg__candle--4' />
                </div>
                <header className='ds-head'>
                    <div className='ds-head__title'>
                        <span className='ds-kicker'>
                            <i className='ds-kicker__spark' aria-hidden='true' /> LIVE DERIV TICK ANALYTICS
                        </span>
                        <h2 id='digit-scanner-title'>KHABIB FX DIGIT SCANNER</h2>
                        <p>
                            Real Deriv tick history only. Out-of-sample validation, a conservative confidence score and
                            a separate signal-strength score. Every market with enough fresh live ticks is ranked and
                            can be selected, whatever its confidence or signal strength. No guaranteed wins. Loading
                            never starts a trade.
                        </p>
                    </div>
                    <div className='ds-head__right'>
                        <div className='ds-head__status'>
                            <span className={`ds-live ${has_scanned && live_count > 0 ? 'is-live' : ''}`}>
                                <i aria-hidden='true' />{' '}
                                {has_scanned
                                    ? loading
                                        ? 'ANALYSING'
                                        : live_count > 0
                                          ? `LIVE · ${live_count} streams`
                                          : feed_status.toUpperCase()
                                    : 'READY'}
                            </span>
                            <span
                                className={`ds-scan-state ${loading ? 'is-scanning' : has_scanned ? 'is-active' : 'is-ready'}`}
                                data-testid='ds-scan-indicator'
                            >
                                <i aria-hidden='true' />{' '}
                                {loading ? 'SCANNING' : has_scanned ? 'SCANNER ACTIVE' : 'SCANNER READY'}
                            </span>
                        </div>
                        <button
                            ref={close_ref}
                            type='button'
                            className='ds-close'
                            onClick={close}
                            aria-label='Close scanner'
                            disabled={locked}
                        >
                            ×
                        </button>
                    </div>
                </header>
                <div className='ds-head__bar' aria-label='Scanner market and strategy information'>
                    <span>
                        Strategy <strong>{strategy.label}</strong>
                    </span>
                    <span>
                        Contract <strong>{strategy.contract_type}</strong>
                    </span>
                    <span>
                        Even-chance <strong>{formatPercent(strategy.expected_rate)}</strong>
                    </span>
                    <span>
                        Top market{' '}
                        <strong>{best ? best.name : has_scanned ? 'None yet' : 'Scan to rank'}</strong>
                    </span>
                    {scanned_at && (
                        <span>
                            Last scan <strong>{new Date(scanned_at).toLocaleTimeString()}</strong>
                        </span>
                    )}
                </div>

                <div className='ds-body'>
                    {view === 'scan' && (
                        <>
                            <div className='ds-panel ds-panel--controls'>
                                <div>
                                    <span className='ds-label'>1. Choose your strategy</span>
                                    <div className='ds-strategies' role='group' aria-label='Scanner strategy'>
                                        {SCANNER_STRATEGIES.map(item => (
                                            <button
                                                key={item.id}
                                                type='button'
                                                className={`ds-strategy ${strategy_id === item.id ? 'is-active' : ''}`}
                                                aria-pressed={strategy_id === item.id}
                                                onClick={() => setStrategyId(item.id)}
                                                data-testid={`ds-strategy-${item.id}`}
                                            >
                                                {item.label}
                                            </button>
                                        ))}
                                    </div>
                                    <p className='ds-muted'>
                                        Evaluating <strong>{strategy.label}</strong> · even-chance rate{' '}
                                        {formatPercent(strategy.expected_rate)} · contract {strategy.contract_type}
                                    </p>
                                    <details className='ds-sound'>
                                        <summary>Sound settings</summary>
                                        <CelebrationSoundSettings />
                                    </details>
                                </div>
                                <div className='ds-scan-row'>
                                    <button
                                        type='button'
                                        className='ds-scan-btn'
                                        onClick={scan}
                                        disabled={loading}
                                        data-testid='ds-scan'
                                    >
                                        <span className='ds-scan-btn__radar' aria-hidden='true' />
                                        {loading
                                            ? 'SCANNING MARKETS…'
                                            : has_scanned
                                              ? 'SCAN FOR BEST MARKETS AGAIN'
                                              : 'SCAN FOR BEST MARKETS'}
                                    </button>
                                    {loading && (
                                        <div className='ds-progress-line'>
                                            <span>{progress}</span>
                                            <div className='ds-progress'>
                                                <i className='is-scan' />
                                            </div>
                                        </div>
                                    )}
                                    {scanned_at && !loading && (
                                        <span className='ds-muted'>
                                            Last scan: {new Date(scanned_at).toLocaleTimeString()} · markets analysed:{' '}
                                            {Object.keys(series).length}
                                            {unsupported_count > 0
                                                ? ` · ${unsupported_count} market(s) skipped because Deriv does not offer ${strategy.contract_type} there`
                                                : ''}
                                        </span>
                                    )}
                                </div>
                            </div>

                            {error && (
                                <p className='ds-alert ds-alert--error' role='alert'>
                                    {error}
                                </p>
                            )}

                            {has_scanned && !loading && (
                                <>
                                    {best ? (
                                        <section className='ds-best' data-testid='ds-best'>
                                            <div className='ds-best__glow' aria-hidden='true' />
                                            <div className='ds-best__top'>
                                                <span className='ds-best__kicker'>★ TOP RANKED MARKET</span>
                                                <span className={`ds-badge is-${best.quality}`}>{statusLabel(best)}</span>
                                            </div>
                                            <div className='ds-best__grid'>
                                                <div className='ds-best__main'>
                                                    <h3>{best.name}</h3>
                                                    <p className='ds-best__sub'>
                                                        Selected strategy: <strong>{strategy.label}</strong> ·{' '}
                                                        {best.contract_type} · barrier {best.barrier} ·{' '}
                                                        <span className={`ds-chip--vol is-${best.volatility_level.toLowerCase()}`}>
                                                            {best.volatility_level} volatility
                                                        </span>
                                                    </p>
                                                    <p className='ds-best__reason'>{best.reason}</p>
                                                    <div className='ds-best__metrics'>
                                                        <div className='ds-best__metric is-hero'>
                                                            <span>Conservative confidence</span>
                                                            <strong>{best.confidence}%</strong>
                                                            <div className='ds-meter'>
                                                                <i style={{ width: `${best.confidence}%` }} />
                                                            </div>
                                                        </div>
                                                        <div className='ds-best__metric'>
                                                            <span>Empirical win rate</span>
                                                            <strong>{formatPercent(best.out_of_sample_rate)}</strong>
                                                        </div>
                                                        <div className='ds-best__metric'>
                                                            <span>Estimated probability</span>
                                                            <strong>{formatPercent(best.estimated_probability)}</strong>
                                                        </div>
                                                        <div className='ds-best__metric'>
                                                            <span>Signal strength</span>
                                                            <strong>{best.signal_strength}/100</strong>
                                                        </div>
                                                        <div className='ds-best__metric'>
                                                            <span>Historical sample</span>
                                                            <strong>{best.sample_size} ticks</strong>
                                                            <em>{best.validation_size} out-of-sample</em>
                                                        </div>
                                                    </div>
                                                    {!best.high_confidence && (
                                                        <p className='ds-stat-notice' data-testid='ds-below-90-note'>
                                                            Statistical notice: conservative confidence is below 90%.
                                                            {limitedEvidence(best)
                                                                ? ` The sample is small (${best.sample_size} ticks), so the evidence is limited.`
                                                                : ' Treat it with caution. It is not a guarantee.'}{' '}
                                                            This notice does not block selection or loading.
                                                        </p>
                                                    )}
                                                    {best.high_confidence && limitedEvidence(best) && (
                                                        <p className='ds-stat-notice'>
                                                            Statistical notice: the confidence is high, but the sample is small (
                                                            {best.sample_size} ticks). The evidence is limited. This
                                                            notice does not block selection or loading.
                                                        </p>
                                                    )}
                                                    <button
                                                        type='button'
                                                        className='ds-btn ds-btn--primary ds-btn--big ds-best__cta'
                                                        onClick={() => openConfig(best)}
                                                        data-testid='ds-set-load-best'
                                                    >
                                                        SET AND LOAD BOT
                                                    </button>
                                                </div>
                                                <div className='ds-best__digits'>
                                                    <div className='ds-best__digits-head'>
                                                        <span>Digit distribution</span>
                                                        <strong>{best.sample_size} ticks sampled</strong>
                                                    </div>
                                                    <DigitDistribution evaluation={best} />
                                                    <p className='ds-muted ds-center'>
                                                        Last digits in the sample. Green digits win for {strategy.label}
                                                        . Past frequency does not guarantee the next tick.
                                                    </p>
                                                </div>
                                            </div>
                                        </section>
                                    ) : (
                                        <p className='ds-stat-notice' data-testid='ds-no-high'>
                                            Statistical notice: no market has enough fresh live tick data yet for{' '}
                                            {strategy.label}. Markets without enough live ticks, with stale feeds, or
                                            without Deriv {strategy.contract_type} support cannot be scored. The
                                            ranked list below shows every market that was analysed.
                                        </p>
                                    )}

                                    {ranked_candidates.length > 0 && (
                                        <section className='ds-ranked'>
                                            <div className='ds-section-head'>
                                                <div>
                                                    <span className='ds-kicker'>INSTITUTIONAL RANKING</span>
                                                    <h3>Market ranking (strongest first)</h3>
                                                </div>
                                                <span className='ds-muted'>{SCANNER_SELECTION_NOTE}</span>
                                            </div>
                                            <div className='ds-market-grid'>
                                                {ranked_candidates.map((evaluation, index) =>
                                                    renderEvaluationCard(
                                                        evaluation,
                                                        index,
                                                        best?.symbol === evaluation.symbol
                                                    )
                                                )}
                                            </div>
                                        </section>
                                    )}

                                    {evaluations.length === 0 && !error && (
                                        <p className='ds-alert ds-alert--info'>
                                            No market returned usable real tick data. Try again in a moment.
                                        </p>
                                    )}
                                </>
                            )}

                            {!has_scanned && !loading && !error && (
                                <div className='ds-empty'>
                                    <div className='ds-empty__orb' aria-hidden='true' />
                                    <h3>Ready to scan</h3>
                                    <p>
                                        Choose a strategy above, then scan the eligible Deriv synthetic and derived
                                        markets. The scanner downloads real tick history for each market, validates on a
                                        separate out-of-sample window and ranks the markets.                                         It ranks every market with enough fresh live ticks, whatever its confidence
                                        or signal strength. Any ranked candidate can be selected and loaded.
                                    </p>
                                    <p className='ds-warn'>
                                        A statistical confidence score is not a guarantee. Trading digit contracts
                                        carries risk of loss. Martingale recovery can lose your balance quickly. Test on
                                        a demo account first.
                                    </p>
                                </div>
                            )}
                        </>
                    )}

                    {view === 'config' && selected && config && (
                        <>
                            <div className='ds-panel ds-panel--head'>
                                <button
                                    type='button'
                                    className='ds-btn'
                                    onClick={() => setView('scan')}
                                    disabled={locked}
                                >
                                    ← Back to scan
                                </button>
                                <div>
                                    <span className='ds-kicker'>SET AND LOAD BOT</span>
                                    <h3>
                                        {selected.name} · {selected.strategy_label}
                                    </h3>
                                    <p className='ds-muted'>
                                        The selected market and strategy are already filled in. Every value uses the
                                        active account currency <strong>{currency}</strong>. Converted amounts are shown
                                        in your selected display currency.
                                    </p>
                                </div>
                            </div>

                            <div className='ds-panel'>
                                <div className='ds-account'>
                                    <span
                                        className={`ds-pill ${!is_authenticated ? 'is-idle' : is_demo ? 'is-live' : 'is-error'}`}
                                    >
                                        {!is_authenticated ? 'NO ACCOUNT' : is_demo ? 'DEMO ACCOUNT' : 'REAL ACCOUNT'}
                                    </span>
                                    <span className='ds-muted'>
                                        {is_authenticated
                                            ? `${loginid} · balance ${balance.toFixed(2)} ${currency} · ${session.is_connected ? 'Deriv connected' : 'Deriv disconnected'}`
                                            : 'Sign in with Deriv to start automated trading.'}
                                        {is_authenticated && <DisplayAmount amount={balance} currency={currency} />}
                                    </span>
                                </div>

                                <div className='ds-form-grid'>
                                    <label>
                                        Market
                                        <input value={selected.name} readOnly />
                                    </label>
                                    <label>
                                        Initial strategy
                                        <input
                                            value={ruleLabel(config.initial)}
                                            readOnly
                                            data-testid='ds-config-initial'
                                        />
                                    </label>
                                    <label>
                                        Recovery strategy
                                        <select
                                            value={
                                                config.recovery
                                                    ? `${config.recovery.side}-${config.recovery.barrier}`
                                                    : 'none'
                                            }
                                            onChange={event => {
                                                const value = event.target.value;
                                                if (value === 'none') update_config({ recovery: null });
                                                else {
                                                    const [side, barrier] = value.split('-');
                                                    update_config({
                                                        recovery: {
                                                            side: side as TScannerRule['side'],
                                                            barrier: Number(barrier),
                                                        },
                                                    });
                                                }
                                            }}
                                            data-testid='ds-config-recovery'
                                        >
                                            <option value='under-7'>UNDER 7</option>
                                            <option value='over-2'>OVER 2</option>
                                            <option value='under-8'>UNDER 8</option>
                                            <option value='under-6'>UNDER 6</option>
                                            <option value='over-1'>OVER 1</option>
                                            <option value='over-3'>OVER 3</option>
                                            <option value='none'>No recovery rule</option>
                                        </select>
                                    </label>
                                    <label>
                                        Initial stake ({currency})
                                        <input
                                            type='number'
                                            min='0.01'
                                            step='0.01'
                                            value={config.stake}
                                            onChange={event => update_config({ stake: Number(event.target.value) })}
                                            data-testid='ds-config-stake'
                                        />
                                    </label>
                                    <label>
                                        Take profit ({currency})
                                        <input
                                            type='number'
                                            min='0'
                                            step='0.01'
                                            value={config.take_profit}
                                            onChange={event =>
                                                update_config({ take_profit: Number(event.target.value) })
                                            }
                                            data-testid='ds-config-tp'
                                        />
                                    </label>
                                    <label>
                                        Stop loss ({currency})
                                        <input
                                            type='number'
                                            min='0'
                                            step='0.01'
                                            value={config.stop_loss}
                                            onChange={event => update_config({ stop_loss: Number(event.target.value) })}
                                            data-testid='ds-config-sl'
                                        />
                                    </label>
                                    <label>
                                        Martingale multiplier
                                        <input
                                            type='number'
                                            min='1.01'
                                            max='3'
                                            step='0.01'
                                            value={config.martingale_multiplier}
                                            onChange={event =>
                                                update_config({ martingale_multiplier: Number(event.target.value) })
                                            }
                                            data-testid='ds-config-multiplier'
                                        />
                                    </label>
                                    <label>
                                        Maximum recovery steps
                                        <input
                                            type='number'
                                            min='1'
                                            max='10'
                                            step='1'
                                            value={config.max_recovery_steps}
                                            onChange={event =>
                                                update_config({ max_recovery_steps: Number(event.target.value) })
                                            }
                                            data-testid='ds-config-recovery-steps'
                                        />
                                    </label>
                                    <label>
                                        Recovery starts after N losses
                                        <input
                                            type='number'
                                            min='1'
                                            max='20'
                                            step='1'
                                            value={config.recovery_after_losses}
                                            onChange={event =>
                                                update_config({ recovery_after_losses: Number(event.target.value) })
                                            }
                                        />
                                    </label>
                                    <label>
                                        Maximum consecutive losses
                                        <input
                                            type='number'
                                            min='1'
                                            max='50'
                                            step='1'
                                            value={config.max_consecutive_losses}
                                            onChange={event =>
                                                update_config({ max_consecutive_losses: Number(event.target.value) })
                                            }
                                            data-testid='ds-config-max-losses'
                                        />
                                    </label>
                                    <label>
                                        Contract duration (ticks)
                                        <input
                                            type='number'
                                            min='1'
                                            max='10'
                                            step='1'
                                            value={config.duration_ticks}
                                            onChange={event =>
                                                update_config({ duration_ticks: Number(event.target.value) })
                                            }
                                            data-testid='ds-config-duration'
                                        />
                                    </label>
                                    <label>
                                        Execution speed
                                        <select
                                            value={config.execution_speed}
                                            onChange={event =>
                                                update_config({ execution_speed: event.target.value as TScannerSpeed })
                                            }
                                            data-testid='ds-config-speed'
                                        >
                                            <option value='slow'>SLOW — wait for settlement, then the next tick</option>
                                            <option value='fast'>FAST — after a purchase, skip one tick</option>
                                            <option value='super'>SUPER — every eligible tick, contracts run in parallel</option>
                                        </select>
                                    </label>
                                    <label>
                                        Maximum concurrent contracts (SUPER)
                                        <input
                                            type='number'
                                            min='1'
                                            max='10'
                                            step='1'
                                            value={config.max_concurrent_contracts ?? getMaxOpenContracts()}
                                            onChange={event =>
                                                update_config({ max_concurrent_contracts: Number(event.target.value) })
                                            }
                                            data-testid='ds-config-concurrency'
                                        />
                                    </label>
                                    <label>
                                        Maximum stake ({currency})
                                        <input
                                            type='number'
                                            min='0.01'
                                            step='0.01'
                                            value={config.max_stake}
                                            onChange={event => update_config({ max_stake: Number(event.target.value) })}
                                            data-testid='ds-config-max-stake'
                                        />
                                    </label>
                                    <label>
                                        Maximum total exposure ({currency})
                                        <input
                                            type='number'
                                            min='0.01'
                                            step='0.01'
                                            value={config.max_total_exposure}
                                            onChange={event =>
                                                update_config({ max_total_exposure: Number(event.target.value) })
                                            }
                                            data-testid='ds-config-exposure'
                                        />
                                    </label>
                                    <label>
                                        Trading session limit (minutes)
                                        <input
                                            type='number'
                                            min='1'
                                            max='1440'
                                            step='1'
                                            value={config.session_minutes}
                                            onChange={event =>
                                                update_config({ session_minutes: Number(event.target.value) })
                                            }
                                        />
                                    </label>
                                    <label>
                                        Maximum trades in the session
                                        <input
                                            type='number'
                                            min='1'
                                            max='200'
                                            step='1'
                                            value={config.max_trades}
                                            onChange={event =>
                                                update_config({ max_trades: Number(event.target.value) })
                                            }
                                        />
                                    </label>
                                </div>

                                <p className='ds-warn'>
                                    WARNING: Martingale recovery raises the stake after a loss. A long losing streak can
                                    lose your balance quickly. No bot can promise profits or winning trades. The bot
                                    stops at your take profit, stop loss, maximum consecutive losses, recovery limit,
                                    exposure limit, session limit or when you press STOP TRADE.
                                </p>

                                {is_authenticated && !is_demo && (
                                    <label className='ds-real-confirm'>
                                        <input
                                            type='checkbox'
                                            checked={real_authorized}
                                            onChange={event => setRealAuthorized(loginid, event.target.checked)}
                                        />
                                        <span>
                                            Step 1: authorize REAL-money trading on {loginid} for this browser session.
                                        </span>
                                    </label>
                                )}
                                {is_authenticated && !is_demo && (
                                    <label className='ds-real-confirm is-danger'>
                                        <input
                                            type='checkbox'
                                            checked={real_confirm}
                                            onChange={event => setRealConfirm(event.target.checked)}
                                        />
                                        <span>
                                            Step 2: I confirm I want automated REAL-account trading with {currency}{' '}
                                            stakes. I understand real losses are possible.
                                        </span>
                                    </label>
                                )}

                                {config_validation && !config_validation.ok && (
                                    <div className='ds-alert ds-alert--error' role='alert'>
                                        <strong>Check the configuration:</strong>
                                        <ul>
                                            {config_validation.errors.map(item => (
                                                <li key={item}>{item}</li>
                                            ))}
                                        </ul>
                                    </div>
                                )}
                                {error && (
                                    <p className='ds-alert ds-alert--error' role='alert'>
                                        {error}
                                    </p>
                                )}
                                {builder_message && <p className='ds-alert ds-alert--error'>{builder_message}</p>}

                                <div className='ds-actions'>
                                    <button
                                        type='button'
                                        className='ds-btn ds-btn--primary ds-btn--big'
                                        onClick={startTrade}
                                        disabled={
                                            trade.running ||
                                            !is_authenticated ||
                                            !config_validation?.ok ||
                                            (!is_demo && (!real_authorized || !real_confirm))
                                        }
                                        data-testid='ds-start-trade'
                                    >
                                        {trade.running ? 'TRADE SESSION RUNNING' : 'START TRADE'}
                                    </button>
                                    <button
                                        type='button'
                                        className='ds-btn'
                                        onClick={loadIntoBuilder}
                                        disabled={busy_builder || trade.running}
                                        data-testid='ds-load-builder'
                                    >
                                        {busy_builder ? 'Loading…' : 'Load initial bot in Bot Builder instead'}
                                    </button>
                                    {!is_authenticated && (
                                        <span className='ds-muted'>Sign in with Deriv to enable START TRADE.</span>
                                    )}
                                </div>
                                <p className='ds-muted'>
                                    The engine reacts to every real tick from one persistent Deriv WebSocket. A streaming
                                    quote is prepared in advance so an eligible tick can be bought immediately. SLOW waits
                                    for each contract to settle. FAST skips one tick after a purchase. SUPER buys on every
                                    eligible tick up to the concurrent contract limit and tracks each contract on its own
                                    until Deriv settles it. After the configured number of losses it switches to the
                                    recovery rule and increases the stake. Loading into Bot Builder uses the initial rule
                                    only.
                                </p>
                            </div>

                            <ScannerMonitor />

                            {!trade.running && trade.config && (
                                <div className='ds-actions'>
                                    <button
                                        type='button'
                                        className='ds-btn'
                                        onClick={() => {
                                            resetScannerTrading();
                                            setView('scan');
                                        }}
                                    >
                                        Return to scan results
                                    </button>
                                </div>
                            )}
                        </>
                    )}
                </div>

                <footer className='ds-foot'>
                    <span className='ds-muted'>
                        Real Deriv market data · Statistical analysis only · Not financial advice · Demo testing
                        recommended first
                    </span>
                    <button type='button' className='ds-btn' onClick={close} disabled={locked}>
                        Close
                    </button>
                </footer>
            </section>
        </div>
    );
});

export default DigitScanner;
