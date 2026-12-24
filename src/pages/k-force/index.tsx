import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { observer } from 'mobx-react-lite';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import {
    createKforceBuilderHandle,
    readKforceBuilderStrategy,
    type TKforceBuilderHandle,
    type TKforceStoreLike,
} from '@/kforce/kforce-builder';
import { kforceEngine, sanitiseKforceSettings } from '@/kforce/kforce-engine';
import {
    contractDisplayLabel,
    contractNeedsBarrier,
    digitConfirmsContract,
    isSupportedDigitContract,
    normaliseContractType,
} from '@/kforce/kforce-filter';
import {
    DEFAULT_KFORCE_SETTINGS,
    KFORCE_CONTRACT_LABELS,
    KFORCE_DIGIT_CONTRACT_TYPES,
    type TKforceBuilderStrategy,
    type TKforceEngineSnapshot,
    type TKforcePurchaseRecord,
    type TKforceSettings,
    type TKforceSignalRecord,
} from '@/kforce/kforce-types';
import './kforce.scss';

const SETTINGS_KEY = 'davies-kforce-settings-v1';

const readSettings = (): TKforceSettings => {
    try {
        const raw = window.localStorage.getItem(SETTINGS_KEY);
        if (!raw) return { ...DEFAULT_KFORCE_SETTINGS };
        return sanitiseKforceSettings(JSON.parse(raw) as Partial<TKforceSettings>);
    } catch {
        return { ...DEFAULT_KFORCE_SETTINGS };
    }
};

const formatClock = (at: number | null | undefined): string => {
    if (!at) return '—';
    const date = new Date(at);
    const pad = (value: number, size = 2) => String(value).padStart(size, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
};

const fmtMs = (value: number | null | undefined): string =>
    value === null || value === undefined || !Number.isFinite(value) ? '—' : `${Math.round(value * 10) / 10} ms`;

const fmtMoney = (value: number | null | undefined, currency: string, signed = false): string => {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    const sign = signed && value > 0 ? '+' : '';
    return `${sign}${value.toFixed(2)} ${currency}`;
};

const contractLabel = (contract_type: string, barrier: number | null, fallback?: number | null): string => {
    const point = contractNeedsBarrier(contract_type)
        ? barrier !== null && Number.isFinite(barrier)
            ? barrier
            : fallback !== null && fallback !== undefined && Number.isFinite(fallback)
              ? fallback
              : null
        : null;
    return contractDisplayLabel(contract_type, point);
};

const optionsForStrategy = (strategy: TKforceBuilderStrategy | null): string[] => {
    if (!strategy) return [];
    const supported = strategy.purchase_contract_types.filter(type => isSupportedDigitContract(type));
    return Array.from(new Set(supported.map(normaliseContractType)));
};

const statusTone = (status: TKforceEngineSnapshot['status']): string => {
    switch (status) {
        case 'running':
            return 'live';
        case 'paused':
            return 'paused';
        case 'starting':
        case 'stopping':
            return 'busy';
        case 'error':
            return 'bad';
        default:
            return 'neutral';
    }
};

const decisionTone = (decision: TKforceSignalRecord['decision']): string => {
    switch (decision) {
        case 'dispatched':
            return 'live';
        case 'shadow':
            return 'info';
        case 'rejected':
        case 'uncertain':
            return 'bad';
        case 'skipped':
            return 'muted';
        default:
            return 'busy';
    }
};

const purchaseTone = (status: TKforcePurchaseRecord['status']): string => {
    switch (status) {
        case 'won':
            return 'good';
        case 'lost':
            return 'bad';
        case 'open':
        case 'sending':
            return 'live';
        case 'uncertain':
            return 'paused';
        default:
            return 'muted';
    }
};

const StatTile = ({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) => (
    <div className='kforce-stat'>
        <span className='kforce-stat__label'>{label}</span>
        <strong className='kforce-stat__value'>{value}</strong>
        {hint && <span className='kforce-stat__hint'>{hint}</span>}
    </div>
);

const LatencyTile = ({
    label,
    summary,
    hint,
}: {
    label: string;
    summary: { samples: number; average_ms: number | null; median_ms: number | null; p95_ms: number | null };
    hint?: string;
}) => (
    <div className='kforce-latency'>
        <span className='kforce-latency__label'>{label}</span>
        <div className='kforce-latency__row'>
            <strong>{fmtMs(summary.average_ms)}</strong>
            <small>avg</small>
        </div>
        <div className='kforce-latency__meta'>
            <span>median {fmtMs(summary.median_ms)}</span>
            <span>p95 {fmtMs(summary.p95_ms)}</span>
        </div>
        <span className='kforce-latency__hint'>{hint || `${summary.samples} sample${summary.samples === 1 ? '' : 's'}`}</span>
    </div>
);

const KForcePage = observer(() => {
    const store = useStore();
    const { connectionStatus } = useApiBase();
    const snapshot = useSyncExternalStore(kforceEngine.subscribe, kforceEngine.getSnapshot, kforceEngine.getSnapshot);
    const [settings, setSettings] = useState<TKforceSettings>(readSettings);
    const [start_error, setStartError] = useState('');
    const [live_strategy, setLiveStrategy] = useState<TKforceBuilderStrategy | null>(() => readKforceBuilderStrategy(store as unknown as TKforceStoreLike));
    const handle_ref = useRef<TKforceBuilderHandle | null>(null);

    const client = store?.client;
    const loginid = String(client?.loginid || '');
    const currency = String(client?.currency || 'USD').toUpperCase();
    const is_demo = client?.is_virtual !== false;
    const connected = connectionStatus === CONNECTION_STATUS.OPENED;
    const balance = Number(client?.balance);
    const client_balance = Number.isFinite(balance) ? balance : 0;

    // Keep the Bot Builder status and the live strategy preview fresh. This also
    // lets the engine notice at once when the Bot Builder analysis stops.
    useEffect(() => {
        if (!store) return undefined;
        const handle = createKforceBuilderHandle(store as unknown as TKforceStoreLike);
        handle_ref.current = handle;
        const tick = () => {
            try {
                kforceEngine.syncBuilder(handle.getStatus());
                setLiveStrategy(handle.getStrategy());
            } catch {
                // The workspace can be between reloads.
            }
        };
        tick();
        const id = window.setInterval(tick, 500);
        return () => window.clearInterval(id);
    }, [store]);

    useEffect(() => {
        try {
            window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
        } catch {
            // Storage can be blocked.
        }
    }, [settings]);

    const contract_options = useMemo(() => {
        const from_strategy = optionsForStrategy(live_strategy);
        return from_strategy.length ? from_strategy : [...KFORCE_DIGIT_CONTRACT_TYPES];
    }, [live_strategy]);

    // Follow the strategy. K-FORCE can only execute a contract that the Bot
    // Builder strategy purchases. When the saved selection is not in the
    // strategy's purchase blocks, switch to the first supported one so the
    // start button works without a manual change.
    useEffect(() => {
        const selected = normaliseContractType(settings.selected_contract_type);
        if (contract_options.length > 0 && selected && contract_options.includes(selected)) return;
        const first = contract_options[0];
        if (first && first !== selected) setSettings(prev => ({ ...prev, selected_contract_type: first }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [contract_options]);

    const active = ['starting', 'running', 'paused', 'stopping'].includes(snapshot.status);
    const selected_contract = normaliseContractType(settings.selected_contract_type);
    const preview_barrier = live_strategy && contractNeedsBarrier(selected_contract) ? live_strategy.prediction : null;
    const session_barrier = snapshot.settings.selected_contract_type === selected_contract
        ? snapshot.strategy?.prediction ?? null
        : null;

    const patchSetting = useCallback(<K extends keyof TKforceSettings>(key: K, value: TKforceSettings[K]) => {
        setSettings(prev => ({ ...prev, [key]: value }));
    }, []);

    const onStart = async () => {
        setStartError('');
        const handle = handle_ref.current ?? (store ? createKforceBuilderHandle(store as unknown as TKforceStoreLike) : null);
        if (!handle) {
            setStartError('The Bot Builder controls are not available yet. Wait a moment and try again.');
            return;
        }
        const result = await kforceEngine.start({
            settings,
            account: { loginid, currency, balance: client_balance, is_demo, connected },
            builder: handle,
        });
        if (!result.ok) setStartError(result.error);
    };

    const onPause = () => kforceEngine.pause();
    const onResume = () => kforceEngine.resume();
    const onStop = () => {
        void kforceEngine.stop();
    };
    const onClear = () => {
        setStartError('');
        kforceEngine.reset();
    };

    const stats = snapshot.stats;
    const selected_for_session = snapshot.settings.selected_contract_type || selected_contract;
    const open_purchases = snapshot.purchases.filter(item => item.status === 'open' || item.status === 'sending');
    const completed_purchases = snapshot.purchases.filter(item => !['open', 'sending'].includes(item.status));
    const builder = snapshot.builder;
    // While a session runs, show the strategy captured at its start. While
    // idle or stopped, show the strategy now in the Bot Builder workspace.
    const session_live = snapshot.status !== 'idle' && snapshot.status !== 'stopped';
    const strategy_summary = session_live && snapshot.strategy ? snapshot.strategy : live_strategy ?? snapshot.strategy;

    const digit_qualifies = (digit: number): boolean => {
        if (!isSupportedDigitContract(selected_contract)) return false;
        const barrier = contractNeedsBarrier(selected_contract) ? preview_barrier : null;
        return digitConfirmsContract(selected_contract, digit, barrier);
    };

    const skipped_entries = Object.entries(stats.skipped_by_reason).sort((a, b) => b[1] - a[1]);

    return (
        <main className='kforce-page'>
            <header className='kforce-hero'>
                <div className='kforce-hero__text'>
                    <span className='kforce-hero__eyebrow'>KHABIB FX TRADING HUB · AUTONOMOUS TRADE EXECUTOR</span>
                    <h1>
                        K-FORCE <span>Bot Builder integration</span>
                    </h1>
                    <p>
                        The Bot Builder keeps its strategy and its analysis. It sends each live purchase signal to K-FORCE.
                        K-FORCE checks the contract type, the digit and the risk limits, then executes the trade on its own.
                        While K-FORCE is active, the Bot Builder does not place its own purchases.
                    </p>
                    <div className='kforce-hero__chips'>
                        <span className={`kforce-chip kforce-chip--${statusTone(snapshot.status)}`} data-testid='kforce-status'>
                            {snapshot.status.toUpperCase()}
                        </span>
                        <span className={`kforce-chip ${snapshot.shadow ? 'kforce-chip--info' : 'kforce-chip--live'}`}>
                            {snapshot.shadow ? 'SHADOW MODE · NO PURCHASES' : 'LIVE EXECUTION'}
                        </span>
                        <span className='kforce-chip'>
                            {loginid || 'Not signed in'} · {is_demo ? 'Demo' : 'Real'} · {currency}
                        </span>
                        <span className='kforce-chip'>
                            Selected contract: {contractLabel(selected_for_session, session_barrier, preview_barrier)}
                        </span>
                    </div>
                </div>
                <div className='kforce-hero__stats'>
                    <StatTile label='Session P/L' value={fmtMoney(stats.realized_pnl, snapshot.account?.currency || currency, true)} />
                    <StatTile label='Trades' value={stats.trades} hint={`${stats.wins} won · ${stats.losses} lost`} />
                    <StatTile label='Open exposure' value={fmtMoney(stats.exposure, snapshot.account?.currency || currency)} hint={`${stats.open_contracts} open`} />
                    <StatTile label='Signals observed' value={stats.signals_observed} hint={`${stats.eligible_signals} eligible`} />
                </div>
            </header>

            {snapshot.stop_reason && ['stopping', 'stopped', 'error'].includes(snapshot.status) && (
                <section className='kforce-banner kforce-banner--warn' role='status'>
                    <strong>{snapshot.status === 'stopped' ? 'Session stopped:' : 'Stopping:'}</strong> {snapshot.stop_reason}
                </section>
            )}
            {snapshot.status === 'running' && snapshot.shadow && (
                <section className='kforce-banner kforce-banner--info' role='status'>
                    Shadow mode is on. K-FORCE runs the full check on every Bot Builder signal and records the decision, but it
                    sends no proposal and no purchase. Turn shadow mode off to trade on the demo account.
                </section>
            )}
            {(start_error || snapshot.last_error) && (
                <section className='kforce-banner kforce-banner--error' role='alert'>
                    {start_error || snapshot.last_error}
                </section>
            )}

            <section className='kforce-panel kforce-controls' aria-labelledby='kforce-controls-heading'>
                <div className='kforce-panel__head'>
                    <div>
                        <h2 id='kforce-controls-heading'>Execution control</h2>
                        <p>Start K-FORCE to start the Bot Builder analysis. Pause stops new purchases. Emergency stop ends the session.</p>
                    </div>
                    <div className='kforce-controls__buttons'>
                        <button
                            type='button'
                            className='kforce-btn kforce-btn--primary'
                            onClick={onStart}
                            disabled={active}
                            data-testid='kforce-start'
                        >
                            Start K-FORCE
                        </button>
                        <button
                            type='button'
                            className='kforce-btn'
                            onClick={onPause}
                            disabled={snapshot.status !== 'running'}
                            data-testid='kforce-pause'
                        >
                            Pause
                        </button>
                        <button
                            type='button'
                            className='kforce-btn'
                            onClick={onResume}
                            disabled={snapshot.status !== 'paused'}
                            data-testid='kforce-resume'
                        >
                            Resume
                        </button>
                        <button
                            type='button'
                            className='kforce-btn kforce-btn--danger'
                            onClick={onStop}
                            disabled={!active}
                            data-testid='kforce-stop'
                        >
                            EMERGENCY STOP
                        </button>
                        {!active && (snapshot.signals.length > 0 || snapshot.purchases.length > 0 || snapshot.status === 'stopped' || snapshot.status === 'error') && (
                            <button type='button' className='kforce-btn kforce-btn--ghost' onClick={onClear} data-testid='kforce-clear'>
                                Clear session
                            </button>
                        )}
                    </div>
                </div>

                <div className='kforce-controls__decision' role='status' aria-live='polite'>
                    <span className='kforce-controls__decision-label'>Now</span>
                    <p>{snapshot.decision}</p>
                </div>

                <div className='kforce-settings'>
                    <label className='kforce-field'>
                        <span>Selected contract (K-FORCE executes only this type)</span>
                        <select
                            value={selected_contract}
                            onChange={event => patchSetting('selected_contract_type', event.target.value)}
                            disabled={active}
                            data-testid='kforce-contract-select'
                        >
                            {contract_options.map(option => (
                                <option key={option} value={option}>
                                    {KFORCE_CONTRACT_LABELS[option as keyof typeof KFORCE_CONTRACT_LABELS] || option} ({option})
                                </option>
                            ))}
                            {selected_contract && !contract_options.includes(selected_contract) && (
                                <option value={selected_contract}>{selected_contract}</option>
                            )}
                        </select>
                    </label>
                    <label className='kforce-field kforce-field--check'>
                        <input
                            type='checkbox'
                            checked={settings.shadow}
                            onChange={event => patchSetting('shadow', event.target.checked)}
                            disabled={active}
                            data-testid='kforce-shadow-toggle'
                        />
                        <span>Shadow mode (no purchases, checks only)</span>
                    </label>
                    {!is_demo && (
                        <label className='kforce-field kforce-field--check kforce-field--warn'>
                            <input
                                type='checkbox'
                                checked={settings.real_authorized}
                                onChange={event => patchSetting('real_authorized', event.target.checked)}
                                disabled={active}
                                data-testid='kforce-real-toggle'
                            />
                            <span>I authorise K-FORCE to trade on this REAL Deriv account</span>
                        </label>
                    )}
                    <label className='kforce-field'>
                        <span>Max stake</span>
                        <input
                            type='number'
                            min={0}
                            step='0.01'
                            value={settings.max_stake}
                            onChange={event => patchSetting('max_stake', Number(event.target.value))}
                            disabled={active}
                        />
                    </label>
                    <label className='kforce-field'>
                        <span>Max open contracts</span>
                        <input
                            type='number'
                            min={1}
                            step={1}
                            value={settings.max_open_contracts}
                            onChange={event => patchSetting('max_open_contracts', Number(event.target.value))}
                            disabled={active}
                        />
                    </label>
                    <label className='kforce-field'>
                        <span>Max exposure (open stake)</span>
                        <input
                            type='number'
                            min={0}
                            step='0.01'
                            value={settings.max_exposure}
                            onChange={event => patchSetting('max_exposure', Number(event.target.value))}
                            disabled={active}
                        />
                    </label>
                    <label className='kforce-field'>
                        <span>Session stop loss</span>
                        <input
                            type='number'
                            min={0}
                            step='0.01'
                            value={settings.stop_loss}
                            onChange={event => patchSetting('stop_loss', Number(event.target.value))}
                            disabled={active}
                        />
                    </label>
                    <label className='kforce-field'>
                        <span>Session take profit (0 = off)</span>
                        <input
                            type='number'
                            min={0}
                            step='0.01'
                            value={settings.take_profit}
                            onChange={event => patchSetting('take_profit', Number(event.target.value))}
                            disabled={active}
                        />
                    </label>
                    <label className='kforce-field'>
                        <span>Max losses in a row (0 = off)</span>
                        <input
                            type='number'
                            min={0}
                            step={1}
                            value={settings.max_consecutive_losses}
                            onChange={event => patchSetting('max_consecutive_losses', Number(event.target.value))}
                            disabled={active}
                        />
                    </label>
                    <label className='kforce-field'>
                        <span>Max trades (0 = no cap)</span>
                        <input
                            type='number'
                            min={0}
                            step={1}
                            value={settings.max_trades}
                            onChange={event => patchSetting('max_trades', Number(event.target.value))}
                            disabled={active}
                        />
                    </label>
                </div>
            </section>

            <div className='kforce-grid kforce-grid--two'>
                <section className='kforce-panel' aria-labelledby='kforce-builder-heading'>
                    <div className='kforce-panel__head'>
                        <div>
                            <h2 id='kforce-builder-heading'>Bot Builder connection</h2>
                            <p>The Bot Builder stays the strategy and signal source.</p>
                        </div>
                        <span className={`kforce-chip ${builder.analysis_running ? 'kforce-chip--live' : 'kforce-chip--muted'}`}>
                            {builder.analysis_running ? 'ANALYSIS RUNNING' : 'ANALYSIS IDLE'}
                        </span>
                    </div>
                    <div className='kforce-kv-grid'>
                        <div className='kforce-kv'>
                            <span>Bot Builder workspace</span>
                            <strong className={builder.mounted ? 'is-ok' : 'is-bad'}>{builder.mounted ? 'Connected' : 'Not loaded'}</strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Bot Builder analysis</span>
                            <strong data-testid='kforce-analysis-state' className={builder.analysis_running ? 'is-ok' : ''}>
                                {builder.analysis_running ? 'Running' : 'Not running'}
                            </strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Trade engine</span>
                            <strong className={builder.engine_ready ? 'is-ok' : 'is-bad'}>{builder.engine_ready ? 'Ready' : 'Not ready'}</strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Execution control</span>
                            <strong data-testid='kforce-exclusive-state' className={builder.analysis_running && active ? 'is-warn' : ''}>
                                {active ? 'K-FORCE (Bot Builder purchases disabled)' : 'Bot Builder'}
                            </strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Strategy</span>
                            <strong>{strategy_summary?.name || '—'}</strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Market</span>
                            <strong>{strategy_summary?.symbol ? `${strategy_summary.symbol} · ${strategy_summary.market || '—'}` : '—'}</strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Trade type</span>
                            <strong>
                                {strategy_summary?.trade_type
                                    ? `${strategy_summary.trade_type_category || '—'} › ${strategy_summary.trade_type}`
                                    : '—'}
                            </strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Purchase blocks in strategy</span>
                            <strong>
                                {strategy_summary?.purchase_contract_types?.length
                                    ? strategy_summary.purchase_contract_types.join(', ')
                                    : '—'}
                            </strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Selected contract type</span>
                            <strong>{contractLabel(selected_contract, preview_barrier)}</strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Stake · duration</span>
                            <strong>
                                {strategy_summary?.stake !== null && strategy_summary?.stake !== undefined
                                    ? `${strategy_summary.stake} ${strategy_summary.currency || currency}`
                                    : '—'}{' '}
                                ·{' '}
                                {strategy_summary?.duration !== null && strategy_summary?.duration !== undefined
                                    ? `${strategy_summary.duration} ${strategy_summary.duration_unit || 't'}`
                                    : '—'}
                            </strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Barrier prediction</span>
                            <strong>
                                {contractNeedsBarrier(selected_contract) && preview_barrier !== null
                                    ? preview_barrier
                                    : contractNeedsBarrier(selected_contract)
                                      ? 'Not set in the strategy'
                                      : 'Not needed'}
                            </strong>
                        </div>
                        <div className='kforce-kv'>
                            <span>Trade options source</span>
                            <strong>{strategy_summary?.live_trade_options ? 'Live Bot Builder engine' : 'Strategy workspace'}</strong>
                        </div>
                    </div>
                    {live_strategy && (!live_strategy.workspace_ready || live_strategy.error) && (
                        <p className='kforce-note kforce-note--warn'>{live_strategy.error || 'The Bot Builder workspace is still loading.'}</p>
                    )}
                </section>

                <section className='kforce-panel' aria-labelledby='kforce-digits-heading'>
                    <div className='kforce-panel__head'>
                        <div>
                            <h2 id='kforce-digits-heading'>Live observed digits</h2>
                            <p>
                                Last digits for {snapshot.strategy?.symbol || live_strategy?.symbol || '—'}. A green digit confirms{' '}
                                {contractLabel(selected_contract, preview_barrier)}.
                            </p>
                        </div>
                        <span className={`kforce-chip ${snapshot.tick_status === 'live' ? 'kforce-chip--live' : 'kforce-chip--muted'}`}>
                            {String(snapshot.tick_status || 'idle').toUpperCase()}
                        </span>
                    </div>
                    {snapshot.ticks.length === 0 ? (
                        <p className='kforce-empty'>No live ticks yet. Start K-FORCE to see the digits that arrive.</p>
                    ) : (
                        <>
                            <div className='kforce-digits' data-testid='kforce-digits'>
                                {snapshot.ticks.map(tick => {
                                    const ok = digit_qualifies(tick.digit);
                                    return (
                                        <div
                                            key={tick.epoch}
                                            className={`kforce-digit ${ok ? 'is-qualified' : 'is-skipped'}`}
                                            title={`Tick ${tick.epoch} · quote ${tick.quote} · digit ${tick.digit}`}
                                        >
                                            <span className='kforce-digit__value'>{tick.digit}</span>
                                            <span className='kforce-digit__quote'>{tick.quote}</span>
                                            <span className='kforce-digit__time'>{formatClock(tick.received_at).slice(0, 8)}</span>
                                        </div>
                                    );
                                })}
                            </div>
                            {snapshot.last_tick && (
                                <p className='kforce-note' data-testid='kforce-last-tick'>
                                    Last tick {snapshot.last_tick.epoch}: quote {snapshot.last_tick.quote}, digit {snapshot.last_tick.digit} ·{' '}
                                    {digit_qualifies(snapshot.last_tick.digit)
                                        ? `qualifies for ${contractLabel(selected_contract, preview_barrier)}`
                                        : `does not qualify for ${contractLabel(selected_contract, preview_barrier)}`}
                                </p>
                            )}
                        </>
                    )}
                </section>
            </div>

            <section className='kforce-panel' aria-labelledby='kforce-signals-heading'>
                <div className='kforce-panel__head'>
                    <div>
                        <h2 id='kforce-signals-heading'>Bot Builder signals and K-FORCE decisions</h2>
                        <p>Every purchase signal from the Bot Builder is recorded, with the decision and the reason.</p>
                    </div>
                    <div className='kforce-count-chips'>
                        <span className='kforce-chip kforce-chip--muted'>observed {stats.signals_observed}</span>
                        <span className='kforce-chip kforce-chip--info'>shadow {stats.shadow_signals}</span>
                        <span className='kforce-chip kforce-chip--live'>dispatched {stats.dispatched_signals}</span>
                        <span className='kforce-chip kforce-chip--muted'>skipped {stats.skipped_signals}</span>
                        <span className='kforce-chip kforce-chip--paused'>duplicates blocked {stats.duplicates_blocked}</span>
                    </div>
                </div>
                {snapshot.signals.length === 0 ? (
                    <p className='kforce-empty'>
                        No Bot Builder signal yet. When the purchase condition of the strategy is true on a tick, the signal appears here.
                    </p>
                ) : (
                    <div className='kforce-table-wrap'>
                        <table className='kforce-table' data-testid='kforce-signals-table'>
                            <thead>
                                <tr>
                                    <th>Time</th>
                                    <th>Signal tick</th>
                                    <th>Digit</th>
                                    <th>Signal contract</th>
                                    <th>Decision</th>
                                    <th>Stake</th>
                                    <th>Contract</th>
                                    <th>Reason</th>
                                </tr>
                            </thead>
                            <tbody>
                                {snapshot.signals.map(record => (
                                    <tr key={record.signal_id} data-decision={record.decision}>
                                        <td>{formatClock(record.at)}</td>
                                        <td>{record.tick_epoch ?? '—'}</td>
                                        <td>
                                            <strong>{record.digit ?? '—'}</strong>
                                            {record.quote !== null && <small> · {record.quote}</small>}
                                        </td>
                                        <td>{record.contract_type}</td>
                                        <td>
                                            <span className={`kforce-badge kforce-badge--${decisionTone(record.decision)}`}>
                                                {record.decision.toUpperCase()}
                                            </span>
                                        </td>
                                        <td>{record.stake}</td>
                                        <td>{record.contract_id ?? '—'}</td>
                                        <td className='kforce-table__reason'>{record.reason}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                {skipped_entries.length > 0 && (
                    <div className='kforce-reasons'>
                        <span className='kforce-reasons__title'>Why signals were skipped</span>
                        <div className='kforce-reasons__list'>
                            {skipped_entries.map(([code, count]) => (
                                <span key={code} className='kforce-chip kforce-chip--muted'>
                                    {code.replace(/_/g, ' ')} · {count}
                                </span>
                            ))}
                        </div>
                    </div>
                )}
            </section>

            <section className='kforce-panel' aria-labelledby='kforce-purchases-heading'>
                <div className='kforce-panel__head'>
                    <div>
                        <h2 id='kforce-purchases-heading'>Purchase requests, Deriv confirmations and accepted entry spots</h2>
                        <p>
                            The signal tick, the buy request dispatch, the Deriv purchase acknowledgement and the Deriv-confirmed
                            entry spot are recorded separately.
                        </p>
                    </div>
                    <div className='kforce-count-chips'>
                        <span className='kforce-chip kforce-chip--live'>confirmed {stats.purchases_confirmed}</span>
                        <span className='kforce-chip kforce-chip--bad'>rejected {stats.purchases_rejected}</span>
                        <span className='kforce-chip kforce-chip--paused'>unknown {stats.purchases_uncertain}</span>
                    </div>
                </div>
                {snapshot.purchases.length === 0 ? (
                    <p className='kforce-empty'>No purchase request has been sent in this session.</p>
                ) : (
                    <div className='kforce-table-wrap'>
                        <table className='kforce-table' data-testid='kforce-purchases-table'>
                            <thead>
                                <tr>
                                    <th>Contract</th>
                                    <th>Status</th>
                                    <th>Signal tick · digit</th>
                                    <th>Buy request sent</th>
                                    <th>Deriv ack</th>
                                    <th>Proposal</th>
                                    <th>Stake</th>
                                    <th>Accepted entry spot · digit</th>
                                    <th>Entry tick</th>
                                    <th>Same tick?</th>
                                    <th>P/L</th>
                                    <th>Note</th>
                                </tr>
                            </thead>
                            <tbody>
                                {snapshot.purchases.map(item => (
                                    <tr key={item.purchase_id} data-status={item.status}>
                                        <td>
                                            <strong>{item.contract_id ?? '—'}</strong>
                                            <small>
                                                {' '}
                                                · {contractLabel(item.contract_type, session_barrier ?? preview_barrier, item.tick_digit)}
                                            </small>
                                        </td>
                                        <td>
                                            <span className={`kforce-badge kforce-badge--${purchaseTone(item.status)}`}>
                                                {item.status.toUpperCase()}
                                            </span>
                                        </td>
                                        <td>
                                            {item.tick_epoch ?? '—'} · <strong>{item.tick_digit ?? '—'}</strong>
                                        </td>
                                        <td>
                                            {formatClock(item.dispatch_at)}
                                            {item.signal_to_dispatch_ms !== null && <small> · +{fmtMs(item.signal_to_dispatch_ms)}</small>}
                                        </td>
                                        <td>
                                            {formatClock(item.ack_at)}
                                            {item.dispatch_to_ack_ms !== null && <small> · {fmtMs(item.dispatch_to_ack_ms)}</small>}
                                        </td>
                                        <td>
                                            {item.proposal_mode ? item.proposal_mode : '—'}
                                            {item.attempts > 1 && <small> · {item.attempts} attempts</small>}
                                        </td>
                                        <td>{item.stake}</td>
                                        <td>
                                            {item.entry_spot !== null ? (
                                                <>
                                                    <strong>{item.entry_spot}</strong> · digit <strong>{item.entry_digit}</strong>
                                                </>
                                            ) : (
                                                '—'
                                            )}
                                        </td>
                                        <td>{item.entry_epoch ?? '—'}</td>
                                        <td>
                                            {item.entry_matches_signal_tick === true
                                                ? 'Yes (Deriv-confirmed same tick)'
                                                : item.entry_matches_signal_tick === false
                                                  ? 'No (later tick)'
                                                  : 'Not confirmed'}
                                        </td>
                                        <td className={item.profit !== null ? (item.profit > 0 ? 'is-ok' : 'is-bad') : ''}>
                                            {item.profit !== null ? fmtMoney(item.profit, snapshot.account?.currency || currency, true) : '—'}
                                        </td>
                                        <td className='kforce-table__reason'>{item.error ? `${item.error} ` : ''}{item.note || ''}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <div className='kforce-grid kforce-grid--two'>
                <section className='kforce-panel' aria-labelledby='kforce-open-heading'>
                    <div className='kforce-panel__head'>
                        <div>
                            <h2 id='kforce-open-heading'>Open contracts</h2>
                            <p>Real contracts that Deriv confirmed and that have not settled yet.</p>
                        </div>
                        <span className='kforce-chip kforce-chip--live'>{open_purchases.length} open</span>
                    </div>
                    {open_purchases.length === 0 ? (
                        <p className='kforce-empty'>No open contract.</p>
                    ) : (
                        <div className='kforce-cards' data-testid='kforce-open-contracts'>
                            {open_purchases.map(item => (
                                <article key={item.purchase_id} className='kforce-card'>
                                    <div className='kforce-card__head'>
                                        <strong>Contract {item.contract_id ?? 'pending'}</strong>
                                        <span className={`kforce-badge kforce-badge--${purchaseTone(item.status)}`}>{item.status.toUpperCase()}</span>
                                    </div>
                                    <p>
                                        {item.symbol} · {contractLabel(item.contract_type, session_barrier ?? preview_barrier, item.tick_digit)} · stake {item.stake}{' '}
                                        {snapshot.account?.currency || currency}
                                    </p>
                                    <p>
                                        Signal tick {item.tick_epoch ?? '—'} (digit {item.tick_digit ?? '—'}) · entry spot{' '}
                                        {item.entry_spot ?? 'waiting for Deriv'} · entry digit {item.entry_digit ?? '—'}
                                    </p>
                                    <p>
                                        Buy request {formatClock(item.dispatch_at)} · ack {formatClock(item.ack_at)}
                                        {item.payout ? ` · payout ${item.payout}` : ''}
                                    </p>
                                </article>
                            ))}
                        </div>
                    )}
                </section>

                <section className='kforce-panel' aria-labelledby='kforce-results-heading'>
                    <div className='kforce-panel__head'>
                        <div>
                            <h2 id='kforce-results-heading'>Completed results</h2>
                            <p>Settled contracts, rejections and unknown outcomes.</p>
                        </div>
                        <span className='kforce-chip kforce-chip--muted'>
                            {stats.wins} won · {stats.losses} lost
                        </span>
                    </div>
                    {completed_purchases.length === 0 ? (
                        <p className='kforce-empty'>No completed result yet.</p>
                    ) : (
                        <div className='kforce-cards' data-testid='kforce-completed-results'>
                            {completed_purchases.map(item => (
                                <article key={item.purchase_id} className='kforce-card'>
                                    <div className='kforce-card__head'>
                                        <strong>Contract {item.contract_id ?? '—'}</strong>
                                        <span className={`kforce-badge kforce-badge--${purchaseTone(item.status)}`}>
                                            {item.status.toUpperCase()}
                                        </span>
                                    </div>
                                    <p>
                                        {item.symbol} · {contractLabel(item.contract_type, session_barrier ?? preview_barrier, item.tick_digit)} · stake {item.stake}{' '}
                                        {snapshot.account?.currency || currency}
                                        {item.payout ? ` · payout ${item.payout}` : ''}
                                    </p>
                                    <p>
                                        Entry {item.entry_spot ?? '—'} (digit {item.entry_digit ?? '—'}) → exit {item.exit_spot ?? '—'} (digit{' '}
                                        {item.exit_digit ?? '—'}) ·{' '}
                                        {item.entry_matches_signal_tick === true
                                            ? 'entry on the signal tick (Deriv-confirmed)'
                                            : item.entry_matches_signal_tick === false
                                              ? 'entry on a later tick'
                                              : 'exact-tick entry not confirmed'}
                                    </p>
                                    <p>
                                        {item.profit !== null ? (
                                            <strong className={item.profit > 0 ? 'is-ok' : 'is-bad'}>
                                                {fmtMoney(item.profit, snapshot.account?.currency || currency, true)}
                                            </strong>
                                        ) : (
                                            'No profit reported'
                                        )}
                                        {item.settled_at ? ` · settled ${formatClock(item.settled_at)}` : ''}
                                    </p>
                                    {(item.note || item.error) && <p className='kforce-card__note'>{item.error ? `${item.error} ` : ''}{item.note || ''}</p>}
                                </article>
                            ))}
                        </div>
                    )}
                </section>
            </div>

            <section className='kforce-panel' aria-labelledby='kforce-performance-heading'>
                <div className='kforce-panel__head'>
                    <div>
                        <h2 id='kforce-performance-heading'>Execution latency and performance</h2>
                        <p>Measured on this device with the real times of the signal tick, the buy request and the Deriv acknowledgement.</p>
                    </div>
                </div>
                <div className='kforce-latency-grid'>
                    <LatencyTile label='Signal tick to buy request sent' summary={stats.latency.signal_to_dispatch_ms} />
                    <LatencyTile label='Buy request to Deriv acknowledgement' summary={stats.latency.dispatch_to_ack_ms} />
                    <LatencyTile label='Signal tick to Deriv acknowledgement' summary={stats.latency.tick_to_ack_ms} />
                </div>
                <div className='kforce-performance-grid'>
                    <StatTile label='Ticks observed' value={stats.ticks_observed} />
                    <StatTile label='Signals observed' value={stats.signals_observed} />
                    <StatTile label='Eligible signals' value={stats.eligible_signals} hint='passed the contract and digit filter' />
                    <StatTile label='Shadow decisions' value={stats.shadow_signals} />
                    <StatTile label='Purchases confirmed' value={stats.purchases_confirmed} />
                    <StatTile label='Purchases rejected' value={stats.purchases_rejected} />
                    <StatTile label='Unknown outcomes' value={stats.purchases_uncertain} />
                    <StatTile label='Settled' value={stats.settled} hint={`${stats.wins} won · ${stats.losses} lost`} />
                    <StatTile label='Net profit / loss' value={fmtMoney(stats.realized_pnl, snapshot.account?.currency || currency, true)} />
                    <StatTile label='Duplicates blocked' value={stats.duplicates_blocked} hint='same signal, same tick' />
                    <StatTile
                        label='Entry on the signal tick'
                        value={stats.entry_matches_tick}
                        hint={`${stats.entry_later_tick} later tick · ${stats.entry_unconfirmed} not confirmed`}
                    />
                    <StatTile label='Skipped signals' value={stats.skipped_signals} />
                </div>
                <p className='kforce-note'>
                    Exact-tick execution is claimed only when Deriv confirms the contract entry on the same tick epoch as the
                    signal (proposal_open_contract entry tick time). A “not confirmed” entry means Deriv did not report the entry
                    tick for that contract.
                </p>
            </section>

            <section className='kforce-panel' aria-labelledby='kforce-events-heading'>
                <div className='kforce-panel__head'>
                    <div>
                        <h2 id='kforce-events-heading'>Session events</h2>
                        <p>Newest first. Only real engine events are shown.</p>
                    </div>
                </div>
                {snapshot.events.length === 0 ? (
                    <p className='kforce-empty'>No event yet.</p>
                ) : (
                    <div className='kforce-events' data-testid='kforce-events'>
                        {snapshot.events.map((entry, index) => (
                            <div key={`${entry.at}-${index}`} className={`kforce-events__row kforce-events__row--${entry.level}`}>
                                <span>{formatClock(entry.at)}</span>
                                <p>{entry.message}</p>
                            </div>
                        ))}
                    </div>
                )}
            </section>

            <footer className='kforce-footer'>
                <p>
                    K-FORCE only executes signals that the Bot Builder itself produced. It checks the selected contract type,
                    the digit rule (Even / Odd / Over / Under / Matches / Differs) and the session risk limits. It never retries
                    a purchase whose outcome is unknown. Shadow mode sends nothing. Demo accounts are the default. Real trading
                    needs the explicit authorisation box and carries risk.
                </p>
                <p>
                    Engine: K-FORCE v1 · Signal source: Bot Builder interpreter · Account: {loginid || 'not signed in'} (
                    {is_demo ? 'demo' : 'real'}) · Balance shown by the app: {fmtMoney(client_balance, currency)}
                </p>
            </footer>
        </main>
    );
});

export default KForcePage;
