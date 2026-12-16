import React from 'react';
import type { TChartMarket } from '@/pages/chart/chart-centre/chart-utils';
import { fetchSupportedContractTypes, fetchTicks, useLiveTickFeed } from './analysis-api';
import { appendTickToSeries, type TTickSeries } from './analysis-utils';
import {
    DEFAULT_SIGNAL_MIN_CONFIDENCE,
    DEFAULT_SIGNAL_MIN_SAMPLE,
    DEFAULT_SIGNAL_WINDOW,
    expireActiveSignals,
    expireSignalsByTime,
    generateSignals,
    reconcileSignals,
    type TSignal,
    type TSignalCandidate,
    type TSignalContractType,
    type TSignalMarketInput,
    type TSignalStatus,
} from './signal-engine';
import { recordSignalGenerated, signalRunKey } from './signal-performance';

export type TScanRuntimeStatus = 'idle' | 'loading' | 'running' | 'paused' | 'stopped';

export type TSignalEngineOptions = {
    markets: TChartMarket[];
    categories: string[];
    symbols?: string[];
    window_size?: number;
    min_sample?: number;
    min_confidence?: number;
    contracts?: TSignalContractType[];
};

export type TSignalEngineState = {
    status: TScanRuntimeStatus;
    signals: TSignal[];
    active_signals: TSignal[];
    history: TSignal[];
    series_count: number;
    pool_count: number;
    live_count: number;
    connection_status: ReturnType<typeof useLiveTickFeed>['status'];
    live_errors: Record<string, string>;
    last_scan_at: number | null;
    next_update_at: number | null;
    progress: string;
    error: string;
    start: () => void;
    pause: () => void;
    resume: () => void;
    stop: () => void;
    restart: () => void;
};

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

const MAX_HISTORY = 120;

/**
 * Shared automated scanning engine used by AI Smart Scan and Signal Scanner.
 * Each hook instance has its own scan state, subscriptions, filters and signals.
 */
export const useSignalEngine = (options: TSignalEngineOptions): TSignalEngineState => {
    const {
        markets,
        categories,
        symbols,
        window_size = DEFAULT_SIGNAL_WINDOW,
        min_sample = DEFAULT_SIGNAL_MIN_SAMPLE,
        min_confidence = DEFAULT_SIGNAL_MIN_CONFIDENCE,
        contracts,
    } = options;

    const symbol_filter = React.useMemo(() => (symbols ?? []).map(symbol => symbol.trim()).filter(Boolean), [symbols]);
    const pool = React.useMemo(
        () =>
            markets.filter(
                market =>
                    market.is_open &&
                    market.symbol &&
                    categories.includes(market.market) &&
                    (!symbol_filter.length || symbol_filter.includes(market.symbol))
            ),
        [markets, categories, symbol_filter]
    );
    const pool_key = pool.map(market => market.symbol).join(',');
    const contracts_key = (contracts ?? []).join(',');

    const [status, setStatus] = React.useState<TScanRuntimeStatus>('idle');
    const status_ref = React.useRef(status);
    status_ref.current = status;
    const [series, setSeries] = React.useState<Record<string, TSignalMarketInput>>({});
    const [signals, setSignals] = React.useState<TSignal[]>([]);
    const [last_scan_at, setLastScanAt] = React.useState<number | null>(null);
    const [next_update_at, setNextUpdateAt] = React.useState<number | null>(null);
    const [progress, setProgress] = React.useState('');
    const [error, setError] = React.useState('');
    const scan_serial = React.useRef(0);
    const auto_started = React.useRef(false);
    const recorded_ref = React.useRef(new Set<string>());

    const fetchPool = React.useCallback(async (target: TChartMarket[], scan_window: number) => {
        const serial = scan_serial.current + 1;
        scan_serial.current = serial;
        setStatus('loading');
        setError('');
        setProgress(`0 of ${target.length} markets checked`);
        setLastScanAt(null);
        setNextUpdateAt(null);
        let done = 0;
        const next: Record<string, TSignalMarketInput> = {};
        try {
            await mapLimit(target, 5, async market => {
                try {
                    const data = await fetchTicks(market.symbol, scan_window, true);
                    if (data.prices.length) {
                        const supported_contracts = await fetchSupportedContractTypes(market.symbol);
                        next[market.symbol] = {
                            symbol: market.symbol,
                            name: market.name,
                            market: market.market,
                            submarket: market.submarket,
                            data,
                            supported_contracts,
                        };
                    }
                } catch {
                    // No real ticks means this market is skipped. No synthetic data is created.
                } finally {
                    done += 1;
                    if (scan_serial.current === serial) setProgress(`${done} of ${target.length} markets checked`);
                }
            });
            if (scan_serial.current !== serial) return;
            setSeries(next);
            const now = Date.now();
            setLastScanAt(now);
            setStatus('running');
            setProgress('');
            if (!Object.keys(next).length) {
                setError('Deriv returned no real tick data for the selected markets.');
            }
        } catch (err) {
            if (scan_serial.current !== serial) return;
            setError((err as Error)?.message || 'The market scan failed.');
            setStatus('paused');
            setProgress('');
        }
    }, []);

    const start = React.useCallback(() => {
        if (!pool.length) {
            setError(
                'No open markets are available in the selected categories. Check the connection or select more markets.'
            );
            return;
        }
        setSignals(previous =>
            expireActiveSignals(previous, Date.now(), 'A new scan started. Old signals are no longer live.')
        );
        void fetchPool(pool, window_size);
    }, [fetchPool, pool, window_size]);

    const restart = start;

    const pause = React.useCallback(() => {
        if (status_ref.current !== 'running' && status_ref.current !== 'loading') return;
        scan_serial.current += 1;
        setStatus('paused');
        setNextUpdateAt(null);
        setProgress('');
        setSignals(previous =>
            expireActiveSignals(previous, Date.now(), 'Scanning is paused. The signal is no longer live.')
        );
    }, []);

    const resume = React.useCallback(() => {
        if (status_ref.current !== 'paused' && status_ref.current !== 'stopped') return;
        if (!Object.keys(series).length) {
            start();
            return;
        }
        setStatus('running');
        setError('');
    }, [series, start]);

    const stop = React.useCallback(() => {
        scan_serial.current += 1;
        setStatus('stopped');
        setNextUpdateAt(null);
        setProgress('');
        setSeries({});
        setSignals(previous =>
            expireActiveSignals(previous, Date.now(), 'Scanning stopped. The signal is no longer live.')
        );
    }, []);

    // Start automatically once open markets are available. Re-scan when the selected pool changes during a live scan.
    React.useEffect(() => {
        if (!pool.length) return;
        if (!auto_started.current) {
            auto_started.current = true;
            start();
            return;
        }
        if (status_ref.current === 'running' || status_ref.current === 'loading') {
            start();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pool_key, window_size]);

    const {
        live_count,
        status: connection_status,
        errors: live_errors,
    } = useLiveTickFeed(Object.keys(series), status === 'running', tick => {
        setSeries(current => {
            const entry = current[tick.symbol];
            if (!entry) return current;
            const next_data: TTickSeries = appendTickToSeries(entry.data, tick.price, tick.time, window_size);
            if (next_data === entry.data) return current;
            return { ...current, [tick.symbol]: { ...entry, data: next_data } };
        });
    });

    const candidates = React.useMemo<TSignalCandidate[]>(() => {
        if (status !== 'running' && status !== 'paused') return [];
        return generateSignals(
            Object.values(series),
            {
                window_size,
                min_sample,
                min_confidence,
                contracts: contracts_key ? (contracts_key.split(',') as TSignalContractType[]) : undefined,
            },
            Date.now()
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [series, window_size, min_sample, min_confidence, contracts_key, status]);

    React.useEffect(() => {
        if (status !== 'running') return;
        const now = Date.now();
        setSignals(previous => reconcileSignals(previous, candidates, now).signals);
    }, [candidates, status]);

    const active_signals = React.useMemo(() => signals.filter(signal => signal.status === 'active'), [signals]);

    // Record new active signals once. The side effect stays outside the state updater.
    React.useEffect(() => {
        active_signals.forEach(signal => {
            const key = signalRunKey(signal);
            if (recorded_ref.current.has(key)) return;
            recorded_ref.current.add(key);
            recordSignalGenerated(signal);
        });
    }, [active_signals]);

    React.useEffect(() => {
        if (status !== 'running') return;
        const timer = window.setInterval(() => {
            const now = Date.now();
            setNextUpdateAt(now <= (last_scan_at ?? 0) + 1000 ? now + 1000 : now + 1000);
            setSignals(previous => expireSignalsByTime(previous, now));
        }, 1000);
        return () => window.clearInterval(timer);
    }, [status, last_scan_at]);

    React.useEffect(
        () => () => {
            scan_serial.current += 1;
        },
        []
    );

    const history = React.useMemo(
        () =>
            signals
                .filter(signal => signal.status !== 'active')
                .sort((a, b) => b.updated_at - a.updated_at)
                .slice(0, MAX_HISTORY),
        [signals]
    );

    return {
        status,
        signals,
        active_signals,
        history,
        series_count: Object.keys(series).length,
        pool_count: pool.length,
        live_count,
        connection_status,
        live_errors,
        last_scan_at,
        next_update_at: status === 'running' ? next_update_at : null,
        progress,
        error,
        start,
        pause,
        resume,
        stop,
        restart,
    };
};

export const signalStatusLabel = (status: TSignalStatus): string =>
    status === 'active' ? 'LIVE' : status === 'expired' ? 'EXPIRED' : 'INVALIDATED';
