import React from 'react';
import classNames from 'classnames';
import { CelebrationSoundSettings, notifyBulkSummary, notifyContractSettled } from '@/components/trade-celebration';
import { useLiveTicks } from '@/pages/analysis-centre/analysis-api';
import { calculateDigitStats, digitsFromPrices, recentParity } from '@/pages/analysis-centre/analysis-utils';
import { DISPLAY_CURRENCY_FLAGS,useDisplayMoney } from '@/utils/display-currency';
import MarketSelect from '../components/market-select';
import { buyProposal, fetchContractOffers, requestProposal, TContractOffer } from '../trading-api';
import { contractStatusLabel, useContractStatuses } from '../use-contract-status';
import { useTradingSession } from '../use-trading-session';
import { createBatchId, runBulkBatch, type TBulkItem } from './bulk-batch-engine';
import {
    buildBulkInstrument,
    BULK_DEFAULT_CONCURRENT,
    BULK_MAX_CONCURRENT,
    BULK_MAX_TRADES,
    BULK_TRADE_PRESETS,
    bulkConfirmationSpanMs,
    clampBulkConcurrency,
    defaultPredictionFor,
    getBulkContract,
    normalisePrediction,
    offeredBulkContracts,
    predictionLabel,
    readStoredBulkConcurrency,
    saveBulkConcurrency,
    summariseBulkBatch,
    validateBulkSetup,
} from './bulk-trader-utils';
import './bulk-trader.scss';

type TPhase = 'idle' | 'running' | 'paused' | 'stopping' | 'finished';
type TPanelTab = 'summary' | 'transactions' | 'journal';

type TJournalEntry = {
    at: number;
    tone: 'info' | 'success' | 'error' | 'warn';
    message: string;
};

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const ms = (value: number) => `${Math.round(value)} ms`;
const timeLabel = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour12: false });

const BulkTrader = () => {
    const session = useTradingSession();
    const { markets, is_connected, is_logged_in, balance, currency, loginid, connection } = session;
    const native_currency = String(currency || 'USD').toUpperCase();
    const money = useDisplayMoney();
    const display_currency = money.display_currency;
    const same_currency = display_currency === native_currency;

    const [symbol, setSymbol] = React.useState('');
    const [contract_type, setContractType] = React.useState('');
    const [prediction, setPrediction] = React.useState('2');
    const [barrier, setBarrier] = React.useState('+0.10');
    const [ticks, setTicks] = React.useState('5');
    const [stake_display, setStakeDisplay] = React.useState('10');
    const [trade_count, setTradeCount] = React.useState(1);
    const [custom_count, setCustomCount] = React.useState('10');
    const [max_concurrent, setMaxConcurrent] = React.useState(() => readStoredBulkConcurrency());
    const [offers, setOffers] = React.useState<TContractOffer[]>([]);
    const [offers_loading, setOffersLoading] = React.useState(false);
    const [offers_error, setOffersError] = React.useState('');

    const [items, setItems] = React.useState<TBulkItem[]>([]);
    const [phase, setPhase] = React.useState<TPhase>('idle');
    const [form_errors, setFormErrors] = React.useState<string[]>([]);
    const [journal, setJournal] = React.useState<TJournalEntry[]>([]);
    const [panel_tab, setPanelTab] = React.useState<TPanelTab>('summary');
    const [started_at, setStartedAt] = React.useState<number | null>(null);
    const [ended_at, setEndedAt] = React.useState<number | null>(null);
    const [run_stop_reason, setRunStopReason] = React.useState('');
    const [batch_id, setBatchId] = React.useState('');

    const pause_ref = React.useRef(false);
    const stop_ref = React.useRef(false);
    const running_ref = React.useRef(false);

    const selected_market = markets.find(item => item.symbol === symbol);
    const offered_contracts = React.useMemo(() => offeredBulkContracts(offers), [offers]);
    const contract_meta = getBulkContract(contract_type);
    const is_running = phase === 'running' || phase === 'paused' || phase === 'stopping';
    const is_locked = is_running;

    const tick_feed = useLiveTicks(symbol, 300, !!symbol);
    const digits = React.useMemo(
        () => (tick_feed.data ? digitsFromPrices(tick_feed.data.prices, tick_feed.data.decimals) : []),
        [tick_feed.data]
    );
    const digit_stats = React.useMemo(() => (digits.length ? calculateDigitStats(digits) : null), [digits]);
    const last_price = tick_feed.data?.prices.length
        ? tick_feed.data.prices[tick_feed.data.prices.length - 1].toFixed(tick_feed.data.decimals)
        : null;
    const recent_digits = React.useMemo(() => recentParity(digits, 14), [digits]);
    const even_pct = digit_stats?.sample_size ? (digit_stats.even / digit_stats.sample_size) * 100 : null;
    const odd_pct = digit_stats?.sample_size ? (digit_stats.odd / digit_stats.sample_size) * 100 : null;

    const stake_number = Number(stake_display);
    const native_stake =
        Number.isFinite(stake_number) && stake_number > 0 ? money.convertToNative(stake_number, native_currency) : null;
    const total_exposure = native_stake !== null ? native_stake * trade_count : null;
    const balance_after = total_exposure !== null && balance > 0 ? balance - total_exposure : null;

    const addLog = React.useCallback((message: string, tone: TJournalEntry['tone'] = 'info') => {
        setJournal(previous => [{ at: Date.now(), tone, message }, ...previous].slice(0, 200));
    }, []);

    // Pick a real open market when the Deriv list arrives.
    React.useEffect(() => {
        if (symbol || !markets.length) return;
        const preferred =
            markets.find(item => item.symbol === '1HZ100V' && item.is_open) ??
            markets.find(item => item.market === 'synthetic_index' && item.is_open) ??
            markets.find(item => item.is_open) ??
            markets[0];
        if (preferred) setSymbol(preferred.symbol);
    }, [markets, symbol]);

    // Load the real contract list for the selected market.
    React.useEffect(() => {
        let cancelled = false;
        setOffers([]);
        setOffersError('');
        if (!symbol || !is_connected) return;
        setOffersLoading(true);
        fetchContractOffers(symbol)
            .then(next => {
                if (cancelled) return;
                setOffers(next);
                setOffersLoading(false);
                const available = offeredBulkContracts(next);
                if (!available.length && next.length === 0) {
                    setOffersError(
                        'Deriv did not return the contract list for this market. Check the connection and try again.'
                    );
                }
            })
            .catch(() => {
                if (cancelled) return;
                setOffers([]);
                setOffersLoading(false);
                setOffersError('Deriv did not return the contract list for this market.');
            });
        return () => {
            cancelled = true;
        };
    }, [symbol, is_connected]);

    // Keep the contract type compatible with the market and its prediction.
    React.useEffect(() => {
        if (!offered_contracts.length) {
            if (contract_type) setContractType('');
            return;
        }
        if (offered_contracts.some(item => item.value === contract_type)) return;
        const preferred = offered_contracts.find(item => item.value === 'DIGITOVER') ?? offered_contracts[0];
        setContractType(preferred.value);
        setPrediction(defaultPredictionFor(preferred.value));
        setBarrier('+0.10');
    }, [offered_contracts, contract_type]);

    // Reset per-run state when the market or contract changes while idle.
    React.useEffect(() => {
        if (is_running) return;
        setItems([]);
        setPhase('idle');
        setStartedAt(null);
        setEndedAt(null);
        setRunStopReason('');
        setFormErrors([]);
        setBatchId('');
        // is_running is checked above but left out of the deps so the finished
        // run keeps its transactions visible after the phase changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [symbol, contract_type, prediction, barrier, ticks, stake_display, trade_count]);

    const log = addLog;

    const chooseContract = (next: string) => {
        if (is_locked) return;
        setContractType(next);
        setPrediction(defaultPredictionFor(next));
        setBarrier('+0.10');
    };

    const choosePreset = (value: number) => {
        if (is_locked) return;
        setTradeCount(value);
        setCustomCount(String(value));
    };

    const validation_errors = React.useMemo(
        () =>
            validateBulkSetup(
                {
                    symbol,
                    contract_type,
                    prediction,
                    barrier,
                    ticks,
                    stake_display,
                    trades: trade_count,
                },
                {
                    balance_native: balance,
                    native_currency,
                    stake_native: native_stake,
                    is_logged_in,
                    is_connected,
                }
            ),
        [
            symbol,
            contract_type,
            prediction,
            barrier,
            ticks,
            stake_display,
            trade_count,
            balance,
            native_currency,
            native_stake,
            is_logged_in,
            is_connected,
        ]
    );

    const start = async () => {
        if (running_ref.current) return;
        const errors = [...validation_errors];
        if (offers_loading) errors.push('Wait for Deriv to return the contract list for this market.');
        if (offers.length && !offered_contracts.some(item => item.value === contract_type)) {
            errors.push('This market does not offer the selected contract type.');
        }
        if (errors.length) {
            setFormErrors(Array.from(new Set(errors)));
            return;
        }
        if (native_stake === null) return;
        const instrument = buildBulkInstrument(
            { symbol, contract_type, prediction, barrier, ticks, stake_display, trades: trade_count },
            native_stake
        );
        const count = Math.trunc(trade_count);
        const concurrency = clampBulkConcurrency(max_concurrent);
        const next_batch_id = createBatchId();
        running_ref.current = true;
        pause_ref.current = false;
        stop_ref.current = false;
        setFormErrors([]);
        setJournal([]);
        setRunStopReason('');
        setStartedAt(Date.now());
        setEndedAt(null);
        setBatchId(next_batch_id);
        setPanelTab('transactions');
        setPhase('running');
        const initial: TBulkItem[] = Array.from({ length: count }, (_, index) => ({
            index,
            status: 'pending',
            requested_at: Date.now(),
        }));
        setItems(initial);
        log(
            `Batch ${next_batch_id} started: ${count} × ${getBulkContract(contract_type)?.label ?? contract_type} on ${
                selected_market?.name ?? symbol
            } (${symbol}). Stake ${stake_display} ${display_currency} = ${native_stake.toFixed(
                2
            )} ${native_currency} each. Max ${concurrency} concurrent requests.`,
            'info'
        );

        const updateItem = (index: number, patch: Partial<TBulkItem>) => {
            setItems(previous => previous.map((item, item_index) => (item_index === index ? { ...item, ...patch } : item)));
        };

        try {
            const result = await runBulkBatch({
                batch_id: next_batch_id,
                count,
                instrument,
                currency: native_currency,
                buy_context: {
                    account: loginid,
                    currency: native_currency,
                    source: 'bulk-trader',
                    symbol,
                    contract_type,
                },
                max_concurrent: concurrency,
                available_balance: balance,
                requestProposal,
                buyProposal,
                checkStop: () => stop_ref.current,
                waitIfPaused: async () => {
                    while (pause_ref.current && !stop_ref.current) await delay(50);
                },
                onUpdate: updateItem,
                onLog: log,
            });
            setItems(result.items);
            const summary = summariseBulkBatch(result.items);
            const reason = result.stopped_by_user
                ? `Batch ${next_batch_id} stopped by you. ${summary.cancelled} cancelled, ${summary.bought} purchased. Already purchased contracts keep settling in this panel.`
                : `Batch ${next_batch_id} finished. Requested ${summary.requested}, purchased ${summary.bought}, rejected ${summary.failed}, cancelled ${summary.cancelled}.`;
            setRunStopReason(reason);
            setEndedAt(result.ended_at);
            setPhase('finished');
            log(reason, result.stopped_by_user || summary.failed ? 'warn' : 'success');
        } catch (error) {
            const message = error instanceof Error ? error.message : 'The batch stopped with an unexpected error.';
            setRunStopReason(`Batch ${next_batch_id} stopped with an error: ${message}`);
            setEndedAt(Date.now());
            setPhase('finished');
            log(`Batch ${next_batch_id} stopped with an error: ${message}`, 'error');
        } finally {
            running_ref.current = false;
        }
    };

    const pause = () => {
        if (phase !== 'running') return;
        pause_ref.current = true;
        setPhase('paused');
        log('Paused. Requests already sent finish normally. No new request starts until you resume.', 'warn');
    };

    const resume = () => {
        if (phase !== 'paused') return;
        pause_ref.current = false;
        setPhase('running');
        log('Resumed. Waiting requests can start again.', 'info');
    };

    const stop = () => {
        if (!is_running) return;
        stop_ref.current = true;
        pause_ref.current = false;
        setPhase('stopping');
        log(
            'Stop requested. No new purchase will be sent. Purchases already sent finish, and open contracts settle normally.',
            'warn'
        );
    };

    const reset_statistics = () => {
        if (is_running) return;
        setItems([]);
        setJournal([]);
        setPhase('idle');
        setStartedAt(null);
        setEndedAt(null);
        setRunStopReason('');
        setFormErrors([]);
        setBatchId('');
        tick_feed.refresh();
        log('Statistics reset for this Bulk Trader session. Live digit counts reload from fresh ticks.', 'info');
    };

    const purchased_ids = React.useMemo(
        () =>
            items
                .map(item => item.purchase?.contract_id)
                .filter((id): id is number => typeof id === 'number' && id > 0),
        [items]
    );
    const statuses = useContractStatuses(purchased_ids);

    // Totals come only from confirmed purchases and settled contract updates.
    const totals = React.useMemo(() => summariseBulkBatch(items, statuses), [items, statuses]);
    const confirmation_span_ms = React.useMemo(() => bulkConfirmationSpanMs(items), [items]);

    // Confirm each contract settlement once and celebrate it on its own. The
    // batch summary appears only after every purchased contract has settled.
    const celebration_ref = React.useRef<{
        batch_id: string;
        settled: Record<number, { outcome: string; profit: number }>;
        summarized: boolean;
    }>({ batch_id: '', settled: {}, summarized: false });

    React.useEffect(() => {
        if (!batch_id) return;
        const tracker = celebration_ref.current;
        if (tracker.batch_id !== batch_id) {
            tracker.batch_id = batch_id;
            tracker.settled = {};
            tracker.summarized = false;
        }
        items.forEach(item => {
            if (item.status !== 'bought' || !item.purchase) return;
            const contract_id = item.purchase.contract_id;
            const status = statuses[contract_id];
            // Only a sold contract is settled. An open contract is never
            // counted as a win or a loss. A closed contract that is neither
            // won nor lost still counts as settled for the final summary.
            if (!status || !status.is_sold) return;
            if (tracker.settled[contract_id]) return;
            const profit = Number(status.profit) || 0;
            tracker.settled[contract_id] = { outcome: status.status, profit };
            if (status.status !== 'won' && status.status !== 'lost') return;
            notifyContractSettled({
                contract_id,
                outcome: status.status,
                profit,
                currency: native_currency,
                market_name: selected_market?.name ?? symbol,
                symbol,
                rule_label: `${getBulkContract(contract_type)?.label ?? contract_type} ${prediction}`.trim(),
                source: 'bulk-trader',
            });
        });
        const bought = items.filter(item => item.status === 'bought' && item.purchase);
        const all_settled =
            bought.length > 0 && bought.every(item => Boolean(tracker.settled[item.purchase!.contract_id]));
        if (all_settled && !tracker.summarized) {
            tracker.summarized = true;
            const entries = Object.values(tracker.settled);
            const net = Math.round((entries.reduce((sum, entry) => sum + entry.profit, 0) + Number.EPSILON) * 100) / 100;
            notifyBulkSummary({
                batch_id,
                won: entries.filter(entry => entry.outcome === 'won').length,
                lost: entries.filter(entry => entry.outcome === 'lost').length,
                settled: entries.length,
                total_profit: net,
                currency: native_currency,
            });
        }
    }, [items, statuses, batch_id, native_currency, selected_market, symbol, contract_type, prediction]);

    const showDisplay = (amount: number | null | undefined) => {
        if (amount === null || amount === undefined || !Number.isFinite(amount)) return { primary: '—', secondary: '' };
        if (same_currency) return { primary: money.formatNative(amount, native_currency), secondary: '' };
        const converted = money.convert(amount, native_currency);
        if (converted === null) {
            return { primary: 'Rate unavailable', secondary: money.formatNative(amount, native_currency) };
        }
        return {
            primary: money.formatDisplay(converted),
            secondary: money.formatNative(amount, native_currency),
        };
    };

    const relevant_stats = React.useMemo(() => {
        if (!digit_stats || !digits.length) return [];
        const total = digit_stats.sample_size;
        const pct = (count: number) => `${((count / total) * 100).toFixed(1)}%`;
        const over_barrier = Number(prediction);
        const stats: Array<{ label: string; value: string }> = [
            { label: 'Even', value: pct(digit_stats.even) },
            { label: 'Odd', value: pct(digit_stats.odd) },
        ];
        if (contract_type === 'DIGITOVER' && Number.isInteger(over_barrier)) {
            stats.push({ label: `Over ${over_barrier}`, value: pct(digits.filter(d => d > over_barrier).length) });
        }
        if (contract_type === 'DIGITUNDER' && Number.isInteger(over_barrier)) {
            stats.push({ label: `Under ${over_barrier}`, value: pct(digits.filter(d => d < over_barrier).length) });
        }
        if ((contract_type === 'DIGITMATCH' || contract_type === 'DIGITDIFF') && Number.isInteger(over_barrier)) {
            const matches = digits.filter(d => d === over_barrier).length;
            stats.push({ label: `Matches ${over_barrier}`, value: pct(matches) });
            stats.push({ label: `Differs ${over_barrier}`, value: pct(total - matches) });
        }
        if (contract_type === 'CALL' || contract_type === 'PUT') {
            const prices = tick_feed.data?.prices ?? [];
            let up = 0;
            for (let index = 1; index < prices.length; index += 1) {
                if (prices[index] > prices[index - 1]) up += 1;
            }
            const comparisons = Math.max(1, prices.length - 1);
            stats.push({ label: 'Up ticks', value: `${((up / comparisons) * 100).toFixed(1)}%` });
            stats.push({ label: 'Down ticks', value: `${(((comparisons - up) / comparisons) * 100).toFixed(1)}%` });
        }
        return stats;
    }, [digit_stats, digits, contract_type, prediction, tick_feed.data]);

    const feed_label =
        tick_feed.connection_status === 'live'
            ? 'LIVE'
            : tick_feed.connection_status === 'connecting'
              ? 'CONNECTING'
              : tick_feed.connection_status === 'reconnecting'
                ? 'RECONNECTING'
                : 'DISCONNECTED';
    const live_progress =
        totals.bought + totals.failed + totals.pending > 0
            ? ((totals.bought + totals.failed) / Math.max(1, totals.requested)) * 100
            : 0;
    const last_error = form_errors[0] ?? '';

    const renderMoney = (amount: number | null | undefined, className?: string) => {
        const value = showDisplay(amount);
        return (
            <span className={classNames('bt-money', className)}>
                <strong>{value.primary}</strong>
                {value.secondary && <small>{value.secondary}</small>}
            </span>
        );
    };

    return (
        <div className='bt' data-testid='bulk-trader-upgraded'>
            <header className='bt-hero'>
                <div>
                    <span className='bt-hero__eyebrow'>Davies Bulk Terminal</span>
                    <h2>Bulk Trader</h2>
                    <p>
                        One setup, many real Deriv contracts. The batch quotes and submits together, then every
                        purchase is confirmed and tracked on its own.
                    </p>
                </div>
                <div className='bt-hero__account'>
                    <div>
                        <span>Account</span>
                        <strong>{is_logged_in ? loginid : 'Not signed in'}</strong>
                    </div>
                    <div>
                        <span>Balance</span>
                        {renderMoney(is_logged_in ? balance : null)}
                    </div>
                    <div>
                        <span>Display</span>
                        <strong>
                            {DISPLAY_CURRENCY_FLAGS[display_currency]} {display_currency}
                        </strong>
                        {!same_currency && (
                            <small className={money.rates_are_cached ? 'is-warn' : ''}>
                                {money.rates_are_cached
                                    ? 'Cached rate in use'
                                    : money.error
                                      ? 'Rate unavailable'
                                      : `1 ${display_currency} → ${native_currency} live`}
                            </small>
                        )}
                    </div>
                    <div>
                        <span>Deriv feed</span>
                        <strong className={`bt-conn is-${connection.tone}`}>
                            <i aria-hidden='true' /> {connection.label}
                        </strong>
                    </div>
                </div>
            </header>

            {!is_connected && (
                <div className='bt-alert bt-alert--warn' role='status'>
                    <strong>No Deriv connection.</strong> You can prepare the setup. Nothing can be quoted or bought
                    until the connection returns.
                </div>
            )}

            <div className='bt-layout'>
                <div className='bt-main'>
                    <section className='bt-card bt-config' aria-label='Bulk trade configuration'>
                        <header className='bt-card__head'>
                            <div>
                                <h3>Trade setup</h3>
                                <p>Only contracts that the selected Deriv market really offers are shown.</p>
                            </div>
                            <span className='bt-badge'>{offered_contracts.length || '—'} contracts available</span>
                        </header>

                        <div className='bt-form'>
                            <label className='bt-field bt-field--wide'>
                                <span>Market</span>
                                <div className='bt-market'>
                                    <MarketSelect
                                        id='bt-market'
                                        markets={markets}
                                        value={symbol}
                                        disabled={is_locked}
                                        onChange={next => {
                                            if (!is_locked) setSymbol(next);
                                        }}
                                    />
                                </div>
                                <small>
                                    {selected_market
                                        ? `${selected_market.symbol} · ${selected_market.market_label} · ${selected_market.is_open ? 'Open' : 'Closed'}`
                                        : 'Search the live Deriv market list.'}
                                </small>
                            </label>

                            <label className='bt-field'>
                                <span>Trade type</span>
                                <select
                                    id='bt-contract'
                                    className='bt-select'
                                    value={contract_type}
                                    disabled={is_locked || offers_loading || !offered_contracts.length}
                                    onChange={event => chooseContract(event.target.value)}
                                    data-testid='bt-contract'
                                >
                                    {!offered_contracts.length && (
                                        <option value=''>
                                            {offers_loading ? 'Loading contracts…' : 'No tick contracts available'}
                                        </option>
                                    )}
                                    {(['Digits', 'Up/Down'] as const).map(group => {
                                        const group_items = offered_contracts.filter(item => item.group === group);
                                        if (!group_items.length) return null;
                                        return (
                                            <optgroup key={group} label={group}>
                                                {group_items.map(item => (
                                                    <option key={item.value} value={item.value}>
                                                        {item.label}
                                                    </option>
                                                ))}
                                            </optgroup>
                                        );
                                    })}
                                </select>
                                <small>{contract_meta?.description ?? 'Choose a market to load its contracts.'}</small>
                            </label>

                            {contract_meta && contract_meta.prediction !== 'none' && (
                                <label className='bt-field'>
                                    <span>{predictionLabel(contract_type)}</span>
                                    {contract_meta.prediction === 'barrier' ? (
                                        <input
                                            id='bt-barrier'
                                            className='bt-input'
                                            type='text'
                                            inputMode='decimal'
                                            value={barrier}
                                            disabled={is_locked}
                                            onChange={event => setBarrier(event.target.value)}
                                            placeholder='+0.10'
                                            data-testid='bt-barrier'
                                        />
                                    ) : (
                                        <select
                                            id='bt-prediction'
                                            className='bt-select'
                                            value={normalisePrediction(contract_type, prediction)}
                                            disabled={is_locked}
                                            onChange={event =>
                                                setPrediction(normalisePrediction(contract_type, event.target.value))
                                            }
                                            data-testid='bt-prediction'
                                        >
                                            {Array.from(
                                                {
                                                    length:
                                                        contract_meta.prediction === 'over'
                                                            ? 9
                                                            : contract_meta.prediction === 'under'
                                                              ? 9
                                                              : 10,
                                                },
                                                (_, i) => (contract_meta.prediction === 'under' ? i + 1 : i)
                                            ).map(value => (
                                                <option key={value} value={value}>
                                                    {contract_meta.prediction === 'digit' ? `Digit ${value}` : value}
                                                </option>
                                            ))}
                                        </select>
                                    )}
                                    <small>Prediction is checked against the selected contract before any quote.</small>
                                </label>
                            )}

                            <label className='bt-field'>
                                <span>Number of ticks</span>
                                <input
                                    id='bt-ticks'
                                    className='bt-input'
                                    type='number'
                                    min={1}
                                    max={10}
                                    step={1}
                                    value={ticks}
                                    disabled={is_locked}
                                    onChange={event => setTicks(event.target.value)}
                                    data-testid='bt-ticks'
                                />
                                <small>Contract duration in ticks (1–10).</small>
                            </label>

                            <label className='bt-field'>
                                <span>
                                    Stake ({display_currency}) {DISPLAY_CURRENCY_FLAGS[display_currency]}
                                </span>
                                <div className='bt-input-wrap'>
                                    <input
                                        id='bt-stake'
                                        className='bt-input'
                                        type='number'
                                        inputMode='decimal'
                                        min={0}
                                        step='0.01'
                                        value={stake_display}
                                        disabled={is_locked}
                                        onChange={event => setStakeDisplay(event.target.value)}
                                        data-testid='bt-stake'
                                    />
                                    <b>{display_currency}</b>
                                </div>
                                <small data-testid='bt-stake-native'>
                                    {native_stake === null
                                        ? 'Waiting for a live exchange rate. No quote can be sent yet.'
                                        : same_currency
                                          ? `Deriv account stake: ${native_stake.toFixed(2)} ${native_currency}`
                                          : `Deriv will receive ${native_stake.toFixed(2)} ${native_currency} (converted from ${stake_number.toFixed(2)} ${display_currency}).`}
                                </small>
                            </label>

                            <div className='bt-field bt-field--wide'>
                                <span>Number of trades</span>
                                <div className='bt-presets' role='group' aria-label='Number of trades'>
                                    {BULK_TRADE_PRESETS.map(value => (
                                        <button
                                            key={value}
                                            type='button'
                                            className={classNames('bt-preset', { 'is-active': trade_count === value })}
                                            aria-pressed={trade_count === value}
                                            disabled={is_locked}
                                            onClick={() => choosePreset(value)}
                                            data-testid={`bt-count-${value}`}
                                        >
                                            {value} {value === 1 ? 'trade' : 'trades'}
                                        </button>
                                    ))}
                                    <label className='bt-custom-count'>
                                        <span>Custom</span>
                                        <input
                                            type='number'
                                            min={1}
                                            max={BULK_MAX_TRADES}
                                            step={1}
                                            value={custom_count}
                                            disabled={is_locked}
                                            onChange={event => {
                                                setCustomCount(event.target.value);
                                                const parsed = Number(event.target.value);
                                                if (
                                                    Number.isInteger(parsed) &&
                                                    parsed >= 1 &&
                                                    parsed <= BULK_MAX_TRADES
                                                ) {
                                                    setTradeCount(parsed);
                                                }
                                            }}
                                            onBlur={() => {
                                                const parsed = Math.max(
                                                    1,
                                                    Math.min(BULK_MAX_TRADES, Math.trunc(Number(custom_count) || 1))
                                                );
                                                setCustomCount(String(parsed));
                                                setTradeCount(parsed);
                                            }}
                                            aria-label='Custom number of trades'
                                            data-testid='bt-count-custom'
                                        />
                                    </label>
                                </div>
                                <small>
                                    From 1 to {BULK_MAX_TRADES} contracts. Stake is per contract. All valid proposals
                                    in the batch are submitted together, up to the request limit below.
                                </small>
                            </div>

                            <label className='bt-field bt-field--wide'>
                                <span>Maximum concurrent requests</span>
                                <div className='bt-parallel'>
                                    <input
                                        id='bt-max-concurrent'
                                        className='bt-input'
                                        type='number'
                                        min={1}
                                        max={BULK_MAX_CONCURRENT}
                                        step={1}
                                        value={max_concurrent}
                                        disabled={is_locked}
                                        onChange={event => {
                                            const next = clampBulkConcurrency(event.target.value);
                                            setMaxConcurrent(next);
                                            saveBulkConcurrency(next);
                                        }}
                                        data-testid='bt-max-concurrent'
                                    />
                                    <small>
                                        From 1 to {BULK_MAX_CONCURRENT} requests in flight at the same time. Default{' '}
                                        {BULK_DEFAULT_CONCURRENT} sends a batch of up to {BULK_DEFAULT_CONCURRENT}{' '}
                                        contracts at once. Extra trades start as slots become free.
                                    </small>
                                </div>
                            </label>
                        </div>

                        <div className='bt-exposure'>
                            <div>
                                <span>Stake per trade</span>
                                {renderMoney(native_stake)}
                            </div>
                            <div>
                                <span>Total exposure ({trade_count} ×)</span>
                                {renderMoney(total_exposure)}
                            </div>
                            <div>
                                <span>Balance after all stakes</span>
                                {renderMoney(is_logged_in ? balance_after : null)}
                            </div>
                        </div>

                        {offers_error && <div className='bt-alert bt-alert--warn'>{offers_error}</div>}
                        {last_error && (
                            <div className='bt-alert bt-alert--error' role='alert' data-testid='bt-validation'>
                                <strong>Check the setup.</strong>
                                <ul>
                                    {form_errors.map(error => (
                                        <li key={error}>{error}</li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        <div className='bt-controls' role='group' aria-label='Bulk execution controls'>
                            {!is_running ? (
                                <button
                                    type='button'
                                    className='bt-button bt-button--start'
                                    onClick={start}
                                    disabled={offers_loading || !contract_type}
                                    data-testid='bt-start'
                                >
                                    <i aria-hidden='true' /> START BULK TRADING
                                </button>
                            ) : phase === 'paused' ? (
                                <button
                                    type='button'
                                    className='bt-button bt-button--resume'
                                    onClick={resume}
                                    data-testid='bt-resume'
                                >
                                    ▶ RESUME
                                </button>
                            ) : (
                                <button
                                    type='button'
                                    className='bt-button bt-button--pause'
                                    onClick={pause}
                                    disabled={phase !== 'running'}
                                    data-testid='bt-pause'
                                >
                                    ❚❚ PAUSE
                                </button>
                            )}
                            <button
                                type='button'
                                className='bt-button bt-button--stop'
                                onClick={stop}
                                disabled={!is_running}
                                data-testid='bt-stop'
                            >
                                ■ STOP
                            </button>
                            <button
                                type='button'
                                className='bt-button bt-button--ghost'
                                onClick={reset_statistics}
                                disabled={is_running}
                                data-testid='bt-reset'
                            >
                                ↺ RESET STATISTICS
                            </button>
                        </div>

                        {phase !== 'idle' && (
                            <div className='bt-progress' aria-live='polite'>
                                <div className='bt-progress__head'>
                                    <strong data-testid='bt-phase'>
                                        {phase === 'running'
                                            ? 'BULK RUNNING'
                                            : phase === 'paused'
                                              ? 'PAUSED'
                                              : phase === 'stopping'
                                                ? 'STOPPING SAFELY'
                                                : 'BATCH FINISHED'}
                                    </strong>
                                    <span>
                                        {totals.submitted}/{totals.requested} submitted · {totals.bought} purchased ·{' '}
                                        {totals.failed} rejected · {totals.pending} pending · {totals.settled} settled
                                    </span>
                                </div>
                                <div className='bt-progress__track'>
                                    <span style={{ width: `${live_progress}%` }} />
                                </div>
                                <p data-testid='bt-run-message'>
                                    {run_stop_reason || `Started ${started_at ? timeLabel(started_at) : ''}`}
                                </p>
                            </div>
                        )}
                    </section>

                    <section className='bt-card bt-digits' aria-label='Live digit statistics'>
                        <header className='bt-card__head'>
                            <div>
                                <h3>Live digit statistics</h3>
                                <p>
                                    Computed only from real ticks received for{' '}
                                    {selected_market?.name ?? 'the selected market'}.
                                </p>
                            </div>
                            <span className={`bt-live is-${tick_feed.connection_status}`} data-testid='bt-feed-status'>
                                <i aria-hidden='true' /> {feed_label}
                            </span>
                        </header>

                        {!symbol && <p className='bt-empty'>Select a market to load live digit statistics.</p>}
                        {symbol && tick_feed.error && !digit_stats && (
                            <p className='bt-empty bt-empty--error'>{tick_feed.error}</p>
                        )}
                        {symbol && !digit_stats && !tick_feed.error && (
                            <p className='bt-empty'>Waiting for real ticks from Deriv…</p>
                        )}

                        {digit_stats && (
                            <>
                                <div className='bt-ticker'>
                                    <div>
                                        <span>Market price</span>
                                        <strong data-testid='bt-last-price'>{last_price ?? '—'}</strong>
                                    </div>
                                    <div>
                                        <span>Last digit</span>
                                        <strong className='bt-ticker__digit' data-testid='bt-last-digit'>
                                            {digit_stats.last_digit ?? '—'}
                                        </strong>
                                    </div>
                                    <div>
                                        <span>Sample</span>
                                        <strong>{digit_stats.sample_size} ticks</strong>
                                    </div>
                                    <div>
                                        <span>Even / Odd</span>
                                        <strong>
                                            {even_pct?.toFixed(1)}% / {odd_pct?.toFixed(1)}%
                                        </strong>
                                    </div>
                                </div>

                                <div className='bt-circles' role='list' aria-label='Digit frequency over recent ticks'>
                                    {digit_stats.counts.map((count, digit) => {
                                        const pct = digit_stats.percentages[digit];
                                        const is_last = digit_stats.last_digit === digit;
                                        return (
                                            <div
                                                key={digit}
                                                role='listitem'
                                                className={classNames('bt-circle', {
                                                    'is-last': is_last,
                                                    'is-top': count === Math.max(...digit_stats.counts) && count > 0,
                                                })}
                                                aria-label={`Digit ${digit}: ${pct.toFixed(1)} percent, ${count} ticks${is_last ? ', last digit' : ''}`}
                                            >
                                                <div
                                                    className='bt-circle__ring'
                                                    style={
                                                        { '--pct': `${Math.min(100, pct * 4)}%` } as React.CSSProperties
                                                    }
                                                >
                                                    <span>{digit}</span>
                                                </div>
                                                <strong>{pct.toFixed(1)}%</strong>
                                                <small>{count} ticks</small>
                                            </div>
                                        );
                                    })}
                                </div>

                                <div className='bt-stats-row'>
                                    {relevant_stats.map(item => (
                                        <div key={item.label} className='bt-stat-chip'>
                                            <span>{item.label}</span>
                                            <strong>{item.value}</strong>
                                        </div>
                                    ))}
                                </div>

                                <div className='bt-recent'>
                                    <span>Recent outcomes</span>
                                    <div>
                                        {recent_digits.map((item, index) => (
                                            <i key={`${index}-${item.digit}`} className={`is-${item.parity}`}>
                                                {item.digit}
                                            </i>
                                        ))}
                                    </div>
                                    <small>
                                        Past digits do not predict the next digit. These are descriptive counts only.
                                    </small>
                                </div>
                            </>
                        )}
                    </section>

                    <details className='bt-sound'>
                        <summary>Win and loss notification sound settings</summary>
                        <CelebrationSoundSettings />
                    </details>
                </div>

                <aside className='bt-side' aria-label='Transactions and performance'>
                    <div className='bt-side__tabs' role='tablist'>
                        {(['summary', 'transactions', 'journal'] as TPanelTab[]).map(tab => (
                            <button
                                key={tab}
                                type='button'
                                role='tab'
                                aria-selected={panel_tab === tab}
                                className={panel_tab === tab ? 'is-active' : ''}
                                onClick={() => setPanelTab(tab)}
                                data-testid={`bt-tab-${tab}`}
                            >
                                {tab === 'summary' ? 'Summary' : tab === 'transactions' ? 'Transactions' : 'Journal'}
                            </button>
                        ))}
                    </div>

                    <div className='bt-side__body'>
                        {panel_tab === 'summary' && (
                            <div className='bt-summary' data-testid='bt-summary'>
                                <div className='bt-summary__grid'>
                                    <div>
                                        <span>Requested</span>
                                        <strong>{totals.requested}</strong>
                                    </div>
                                    <div>
                                        <span>Submitted</span>
                                        <strong>{totals.submitted}</strong>
                                    </div>
                                    <div>
                                        <span>Purchased</span>
                                        <strong className='is-up'>{totals.bought}</strong>
                                    </div>
                                    <div>
                                        <span>Rejected / failed</span>
                                        <strong className={totals.failed ? 'is-down' : ''}>{totals.failed}</strong>
                                    </div>
                                    <div>
                                        <span>Pending requests</span>
                                        <strong>{totals.pending}</strong>
                                    </div>
                                    <div>
                                        <span>Cancelled</span>
                                        <strong>{totals.cancelled}</strong>
                                    </div>
                                    <div>
                                        <span>Completed (settled)</span>
                                        <strong>{totals.settled}</strong>
                                    </div>
                                    <div>
                                        <span>Open (awaiting settlement)</span>
                                        <strong>{totals.open}</strong>
                                    </div>
                                    <div>
                                        <span>Contracts won</span>
                                        <strong className='is-up'>{totals.won}</strong>
                                    </div>
                                    <div>
                                        <span>Contracts lost</span>
                                        <strong className={totals.lost ? 'is-down' : ''}>{totals.lost}</strong>
                                    </div>
                                </div>
                                <div className='bt-summary__money'>
                                    <div>
                                        <span>Total stake (confirmed purchases)</span>
                                        {renderMoney(totals.total_stake)}
                                    </div>
                                    <div>
                                        <span>Total payout (settled contracts)</span>
                                        {renderMoney(totals.total_payout)}
                                    </div>
                                    <div>
                                        <span>Total profit / loss (settled)</span>
                                        {renderMoney(
                                            totals.total_profit,
                                            totals.total_profit > 0 ? 'is-up' : totals.total_profit < 0 ? 'is-down' : ''
                                        )}
                                    </div>
                                </div>
                                <p className='bt-side__note'>
                                    Totals use confirmed Deriv purchases and settled contract updates only. Open
                                    contracts are not counted as wins or losses.
                                </p>
                            </div>
                        )}

                        {panel_tab === 'transactions' && (
                            <div className='bt-transactions' data-testid='bt-transactions'>
                                {batch_id && items.length > 0 && (
                                    <section className='bt-batch' data-testid='bt-batch'>
                                        <header>
                                            <span>BATCH EXECUTION</span>
                                            <strong data-testid='bt-batch-id'>{batch_id}</strong>
                                        </header>
                                        <div className='bt-batch__grid'>
                                            <div>
                                                <span>Requested</span>
                                                <strong>{totals.requested}</strong>
                                            </div>
                                            <div>
                                                <span>Submitted</span>
                                                <strong>{totals.submitted}</strong>
                                            </div>
                                            <div>
                                                <span>Purchased</span>
                                                <strong className='is-up'>{totals.bought}</strong>
                                            </div>
                                            <div>
                                                <span>Pending</span>
                                                <strong>{totals.pending}</strong>
                                            </div>
                                            <div>
                                                <span>Rejected / failed</span>
                                                <strong className={totals.failed ? 'is-down' : ''}>{totals.failed}</strong>
                                            </div>
                                            <div>
                                                <span>Open / settled</span>
                                                <strong>
                                                    {totals.open} / {totals.settled}
                                                </strong>
                                            </div>
                                        </div>
                                        <div className='bt-batch__money'>
                                            <div>
                                                <span>Total stake</span>
                                                {renderMoney(totals.total_stake)}
                                            </div>
                                            <div>
                                                <span>Total payout</span>
                                                {renderMoney(totals.total_payout)}
                                            </div>
                                            <div>
                                                <span>Batch profit / loss</span>
                                                {renderMoney(
                                                    totals.total_profit,
                                                    totals.total_profit > 0
                                                        ? 'is-up'
                                                        : totals.total_profit < 0
                                                          ? 'is-down'
                                                          : ''
                                                )}
                                            </div>
                                        </div>
                                        <p className='bt-batch__meta'>
                                            Up to {clampBulkConcurrency(max_concurrent)} concurrent requests · first to
                                            last confirmation:{' '}
                                            {confirmation_span_ms !== null ? ms(confirmation_span_ms) : '—'}
                                            {phase !== 'idle' && phase !== 'finished'
                                                ? ' · confirmations can arrive in any order'
                                                : ''}
                                        </p>
                                    </section>
                                )}
                                {!items.length && (
                                    <p className='bt-empty'>No trades yet. Start a batch to see every contract here.</p>
                                )}
                                {items.map(item => {
                                    const status = item.purchase ? statuses[item.purchase.contract_id] : undefined;
                                    const label =
                                        item.status === 'bought'
                                            ? status
                                                ? contractStatusLabel(status)
                                                : 'Purchased'
                                            : item.status === 'submitting'
                                              ? item.error
                                                  ? 'Retrying'
                                                  : 'Submitted'
                                              : item.status === 'quoted'
                                                ? 'Quote ready'
                                                : item.status === 'quoting'
                                                  ? item.error
                                                      ? 'Retrying quote'
                                                      : 'Quoting'
                                                  : item.status === 'pending'
                                                    ? 'Requested'
                                                    : item.status === 'failed'
                                                      ? 'Rejected'
                                                      : item.status === 'cancelled'
                                                        ? 'Cancelled'
                                                        : item.status;
                                    const tone =
                                        item.status === 'failed'
                                            ? 'is-down'
                                            : item.status === 'bought'
                                              ? status?.is_sold
                                                  ? status.status === 'won'
                                                      ? 'is-up'
                                                      : 'is-down'
                                                  : 'is-open'
                                              : '';
                                    return (
                                        <article key={item.index} className='bt-tx' data-testid={`bt-tx-${item.index}`}>
                                            <header>
                                                <span>#{item.index + 1}</span>
                                                <strong>
                                                    {getBulkContract(contract_type)?.label ?? contract_type}{' '}
                                                    {contract_meta?.prediction !== 'none' &&
                                                    contract_meta?.prediction !== 'barrier'
                                                        ? prediction
                                                        : contract_meta?.prediction === 'barrier'
                                                          ? barrier
                                                          : ''}
                                                </strong>
                                                <em className={tone}>{label}</em>
                                            </header>
                                            {item.proposal && (
                                                <dl>
                                                    <div>
                                                        <dt>Entry spot</dt>
                                                        <dd>{status?.entry_spot ?? item.proposal.spot ?? '—'}</dd>
                                                    </div>
                                                    <div>
                                                        <dt>Exit spot</dt>
                                                        <dd>
                                                            {status?.is_sold
                                                                ? (status.exit_tick ?? '—')
                                                                : (status?.current_spot ?? 'Open')}
                                                        </dd>
                                                    </div>
                                                    <div>
                                                        <dt>Purchase price</dt>
                                                        <dd>
                                                            {renderMoney(
                                                                item.purchase?.buy_price ?? item.proposal.ask_price
                                                            )}
                                                        </dd>
                                                    </div>
                                                    <div>
                                                        <dt>Payout</dt>
                                                        <dd>
                                                            {renderMoney(
                                                                status?.is_sold ? status.payout : item.proposal.payout
                                                            )}
                                                        </dd>
                                                    </div>
                                                    {status?.is_sold && (
                                                        <div>
                                                            <dt>Result</dt>
                                                            <dd className={status.profit >= 0 ? 'is-up' : 'is-down'}>
                                                                {renderMoney(status.profit)}
                                                            </dd>
                                                        </div>
                                                    )}
                                                    <div>
                                                        <dt>Contract</dt>
                                                        <dd>{item.purchase?.contract_id ?? 'Not bought'}</dd>
                                                    </div>
                                                    <div>
                                                        <dt>Timing</dt>
                                                        <dd>
                                                            {item.quote_ms !== undefined
                                                                ? `quote ${ms(item.quote_ms)}`
                                                                : '—'}
                                                            {item.buy_ms !== undefined
                                                                ? ` · buy ${ms(item.buy_ms)}`
                                                                : ''}
                                                        </dd>
                                                    </div>
                                                </dl>
                                            )}
                                            {item.error && <p className='bt-tx__error'>{item.error}</p>}
                                        </article>
                                    );
                                })}
                            </div>
                        )}

                        {panel_tab === 'journal' && (
                            <div className='bt-journal' data-testid='bt-journal'>
                                {!journal.length && <p className='bt-empty'>No journal entries yet.</p>}
                                {journal.map((entry, index) => (
                                    <div key={`${entry.at}-${index}`} className={`bt-journal__row is-${entry.tone}`}>
                                        <time>{timeLabel(entry.at)}</time>
                                        <span>{entry.message}</span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                    {ended_at && started_at && (
                        <footer className='bt-side__foot'>
                            Session duration: {((ended_at - started_at) / 1000).toFixed(1)} s · {native_currency}{' '}
                            account
                        </footer>
                    )}
                </aside>
            </div>
        </div>
    );
};

export default BulkTrader;
