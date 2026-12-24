import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { TContractInfo } from '@/components/summary/summary-card.types';
import { contract_stages } from '@/constants/contract-stage';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { useKforceExclusive } from '@/kforce/use-kforce-bridge';
import { formatDisplayAmount, formatNativeAmount, useDisplayMoney } from '@/utils/display-currency';
import { EXECUTION_MODES, TExecutionMode, useExecutionTiming } from '@/utils/execution-mode';
import { localize } from '@deriv-com/translations';
import { getBotBlockly } from './blockly-access';
import './execution-panel.scss';

type TPanelState =
    | 'ready'
    | 'starting'
    | 'running'
    | 'buying'
    | 'open'
    | 'won'
    | 'lost'
    | 'stopping'
    | 'stopped'
    | 'error';

const STATE_META: Record<TPanelState, { label: string; tone: string; hint: string; pulse?: boolean }> = {
    ready: { label: 'Ready', tone: 'neutral', hint: 'The bot is ready. Press Run to start it.' },
    starting: {
        label: 'Starting',
        tone: 'busy',
        hint: 'Checking the bot and opening the trading session.',
        pulse: true,
    },
    running: { label: 'Running', tone: 'live', hint: 'The bot is running and waits for the next entry.', pulse: true },
    buying: { label: 'Buying', tone: 'busy', hint: 'A contract purchase is in progress.', pulse: true },
    open: { label: 'Contract open', tone: 'open', hint: 'A contract is open and waits for settlement.', pulse: true },
    won: { label: 'Won', tone: 'win', hint: 'The last contract settled with a profit.' },
    lost: { label: 'Lost', tone: 'loss', hint: 'The last contract settled with a loss.' },
    stopping: {
        label: 'Stopping',
        tone: 'stopping',
        hint: 'No new contracts. Waiting for the open contract to settle safely.',
        pulse: true,
    },
    stopped: { label: 'Stopped', tone: 'neutral', hint: 'The bot is stopped. No new contracts will be bought.' },
    error: { label: 'Error', tone: 'loss', hint: 'The bot reported an error. Open the Journal for details.' },
};

const formatMs = (value: number | null | undefined): string =>
    value === null || value === undefined ? '—' : `${Math.round(value)} ms`;

const MODE_LABEL: Record<TExecutionMode, string> = { slow: 'SLOW', fast: 'FAST', super: 'SUPER' };
const MODE_HINT: Record<TExecutionMode, string> = {
    slow: 'SLOW: normal execution. Every unique tick is evaluated with normal retry waits.',
    fast: 'FAST: skip one tick, capture the next, evaluate and trade. Then repeat.',
    super: 'SUPER: evaluate every unique tick, keep contracts open in parallel up to the limit, and handle settlement separately.',
};

const ExecutionPanel = observer(() => {
    const { client, dashboard, run_panel, transactions } = useStore();
    const { connectionStatus } = useApiBase();
    const {
        mode,
        setMode,
        timing,
        history,
        stats: exec_stats,
        metrics,
        log,
        max_open_contracts,
        setMaxOpenContracts,
    } = useExecutionTiming();
    const { display_currency, convert } = useDisplayMoney();
    const kforce_exclusive = useKforceExclusive();
    const native_currency = String(client?.currency || 'USD').toUpperCase();
    const showMoney = (value: number, signed = false) => {
        const converted = convert(value, native_currency);
        const display =
            display_currency === native_currency
                ? formatNativeAmount(value, native_currency)
                : converted === null
                  ? `Rate unavailable · ${formatNativeAmount(value, native_currency)}`
                  : `${signed && converted > 0 ? '+' : ''}${formatDisplayAmount(converted, display_currency)}`;
        return { display, native: converted === null ? '' : formatNativeAmount(value, native_currency) };
    };
    const [is_open, setOpen] = React.useState(false);
    const [was_running, setWasRunning] = React.useState(false);
    const [stopped_once, setStoppedOnce] = React.useState(false);
    const {
        is_running,
        is_stop_button_visible,
        is_stop_button_disabled,
        contract_stage,
        has_open_contract,
        error_type,
        onRunButtonClick,
        onStopBotClick,
    } = run_panel;
    const is_bot_builder = (dashboard?.active_tab ?? 0) === 1;
    const is_visible = is_bot_builder;

    React.useEffect(() => {
        if (is_running) {
            setWasRunning(true);
            setStoppedOnce(false);
        } else if (was_running) {
            setStoppedOnce(true);
            setWasRunning(false);
        }
    }, [is_running, was_running]);

    // Tell the workspace CSS that the compact panel is present, so the canvas
    // gets enough bottom space and blocks never sit behind the panel.
    React.useEffect(() => {
        document.body.classList.toggle('davies-execution-panel-active', is_visible);
        const timer = window.setTimeout(() => {
            const blockly = getBotBlockly();
            blockly?.svgResize?.(blockly.derivWorkspace);
        }, 80);
        return () => {
            window.clearTimeout(timer);
            document.body.classList.remove('davies-execution-panel-active');
        };
    }, [is_visible]);

    React.useEffect(() => {
        const blockly = getBotBlockly();
        blockly?.svgResize?.(blockly.derivWorkspace);
    }, [is_open]);

    const last_contract = React.useMemo(() => {
        const list = transactions?.transactions ?? [];
        const row = list.find(item => {
            if (item.type !== 'contract') return false;
            return typeof item.data === 'object' && item.data !== null;
        });
        return (row?.data as TContractInfo | undefined) ?? null;
    }, [transactions?.transactions]);

    const stats = transactions?.statistics;

    const panel_state = React.useMemo<TPanelState>(() => {
        if (error_type !== undefined) return 'error';
        if (contract_stage === contract_stages.IS_STOPPING) return 'stopping';
        if (contract_stage === contract_stages.STARTING) return 'starting';
        if (contract_stage === contract_stages.PURCHASE_SENT) return 'buying';
        if (contract_stage === contract_stages.PURCHASE_RECEIVED && has_open_contract) return 'open';
        if (is_running) return 'running';
        if (last_contract?.is_completed) {
            return (Number(last_contract.profit) || 0) >= 0 ? 'won' : 'lost';
        }
        if (stopped_once) return 'stopped';
        return 'ready';
    }, [error_type, contract_stage, has_open_contract, is_running, last_contract, stopped_once]);

    const meta = STATE_META[panel_state];
    const connection_ok = connectionStatus === CONNECTION_STATUS.OPENED;
    const is_demo = Boolean(client?.is_virtual);
    const is_stopping = panel_state === 'stopping';

    const stop = () => {
        if (is_stop_button_disabled && !run_panel.is_contracy_buying_in_progress) return;
        onStopBotClick();
    };

    return (
        <div
            className={classNames('exec-panel', `exec-panel--${meta.tone}`, { 'exec-panel--expanded': is_open })}
            data-testid='dt_execution_panel'
            data-state={panel_state}
            role='region'
            aria-label={localize('Bot execution controls')}
        >
            {is_open && (
                <div className='exec-panel__details' data-testid='dt_execution_panel_details'>
                    <div className='exec-panel__details-grid'>
                        <div>
                            <span>Account</span>
                            <strong>
                                {client?.loginid || 'Not signed in'}{' '}
                                {client?.is_logged_in ? `· ${is_demo ? 'Demo' : 'Real'}` : ''}
                            </strong>
                        </div>
                        <div>
                            <span>Deriv connection</span>
                            <strong className={connection_ok ? 'is-ok' : 'is-bad'}>
                                {connection_ok ? 'Connected' : 'Not connected'}
                            </strong>
                        </div>
                        <div>
                            <span>Currency</span>
                            <strong>
                                {native_currency || '—'}
                                {display_currency !== native_currency ? ` · shown in ${display_currency}` : ''}
                            </strong>
                        </div>
                        <div>
                            <span>Execution mode</span>
                            <strong data-testid='dt_execution_mode_label'>{MODE_LABEL[mode]}</strong>
                        </div>
                        <div>
                            <span>Last contract</span>
                            <strong>{last_contract?.contract_id ? String(last_contract.contract_id) : '—'}</strong>
                        </div>
                        <div>
                            <span>Entry spot</span>
                            <strong>{last_contract?.entry_tick ?? '—'}</strong>
                        </div>
                        <div>
                            <span>Exit spot</span>
                            <strong>{last_contract?.is_completed ? (last_contract.exit_tick ?? '—') : 'Open'}</strong>
                        </div>
                        <div>
                            <span>Total stake</span>
                            <strong>
                                {showMoney(Number(stats?.total_stake ?? 0)).display}
                                {showMoney(Number(stats?.total_stake ?? 0)).native && (
                                    <small>{showMoney(Number(stats?.total_stake ?? 0)).native}</small>
                                )}
                            </strong>
                        </div>
                        <div>
                            <span>Total payout</span>
                            <strong>
                                {showMoney(Number(stats?.total_payout ?? 0)).display}
                                {showMoney(Number(stats?.total_payout ?? 0)).native && (
                                    <small>{showMoney(Number(stats?.total_payout ?? 0)).native}</small>
                                )}
                            </strong>
                        </div>
                        <div>
                            <span>Runs · Won · Lost</span>
                            <strong>
                                {stats?.number_of_runs ?? 0} · {stats?.won_contracts ?? 0} ·{' '}
                                {stats?.lost_contracts ?? 0}
                            </strong>
                        </div>
                        <div>
                            <span>Total profit / loss</span>
                            <strong
                                className={classNames({
                                    'is-ok': Number(stats?.total_profit ?? 0) > 0,
                                    'is-bad': Number(stats?.total_profit ?? 0) < 0,
                                })}
                            >
                                {showMoney(Number(stats?.total_profit ?? 0), true).display}
                                {showMoney(Number(stats?.total_profit ?? 0)).native && (
                                    <small>{showMoney(Number(stats?.total_profit ?? 0)).native}</small>
                                )}
                            </strong>
                        </div>
                    </div>
                    <div className='exec-panel__timing' data-testid='dt_execution_timing'>
                        <div className='exec-panel__timing-head'>
                            <span>Execution timing</span>
                            <em>{timing ? `${timing.mode.toUpperCase()} · last cycle` : 'No cycle yet'}</em>
                        </div>
                        <div className='exec-panel__timing-grid'>
                            <div>
                                <span>Tick received</span>
                                <strong>
                                    {timing?.tick_received_at
                                        ? new Date(timing.tick_received_at).toLocaleTimeString()
                                        : '—'}
                                </strong>
                            </div>
                            <div>
                                <span>Tick processed</span>
                                <strong>
                                    {timing?.tick_processed_at && timing.tick_received_at
                                        ? `+${formatMs(timing.tick_processed_at - timing.tick_received_at)}`
                                        : '—'}
                                </strong>
                            </div>
                            <div>
                                <span>Proposal requested</span>
                                <strong>
                                    {timing?.proposal_requested_at && timing.tick_received_at
                                        ? `+${formatMs(timing.proposal_requested_at - timing.tick_received_at)}`
                                        : '—'}
                                </strong>
                            </div>
                            <div>
                                <span>Proposal received</span>
                                <strong>
                                    {timing?.proposal_received_at && timing.proposal_requested_at
                                        ? `+${formatMs(timing.proposal_received_at - timing.proposal_requested_at)}`
                                        : '—'}
                                </strong>
                            </div>
                            <div>
                                <span>Purchase requested</span>
                                <strong>
                                    {timing?.purchase_requested_at && timing.tick_received_at
                                        ? `+${formatMs(timing.purchase_requested_at - timing.tick_received_at)}`
                                        : '—'}
                                </strong>
                            </div>
                            <div>
                                <span>Purchase confirmed</span>
                                <strong>
                                    {timing?.purchase_confirmed_at && timing.tick_received_at
                                        ? `+${formatMs(timing.purchase_confirmed_at - timing.tick_received_at)}`
                                        : '—'}
                                </strong>
                            </div>
                            <div>
                                <span>Total tick to purchase</span>
                                <strong data-testid='dt_execution_latency'>{formatMs(timing?.total_latency_ms)}</strong>
                            </div>
                            <div>
                                <span>Contract settled</span>
                                <strong>{timing?.settlement_at ? new Date(timing.settlement_at).toLocaleTimeString() : '—'}</strong>
                            </div>
                            <div>
                                <span>Between purchase confirmations</span>
                                <strong>{formatMs(timing?.purchase_interval_ms)}</strong>
                            </div>
                            <div>
                                <span>Tick to signal</span>
                                <strong>{formatMs(timing?.tick_to_signal_ms)}</strong>
                            </div>
                            <div>
                                <span>Proposal response</span>
                                <strong>{formatMs(timing?.proposal_response_ms)}</strong>
                            </div>
                            <div>
                                <span>Buy acknowledgement</span>
                                <strong>{formatMs(timing?.buy_ack_ms)}</strong>
                            </div>
                            <div>
                                <span>Contract opened</span>
                                <strong>
                                    {timing?.contract_opened_at
                                        ? new Date(timing.contract_opened_at).toLocaleTimeString()
                                        : '—'}
                                </strong>
                            </div>
                            <div>
                                <span>Contract settled</span>
                                <strong>
                                    {timing?.contract_settled_at
                                        ? new Date(timing.contract_settled_at).toLocaleTimeString()
                                        : '—'}
                                </strong>
                            </div>
                        </div>
                        <p className='exec-panel__timing-average' data-testid='dt_execution_latency_summary'>
                            Tick to purchase — avg {formatMs(metrics.signal_to_purchase.average_ms)} · median{' '}
                            {formatMs(metrics.signal_to_purchase.median_ms)} · p95{' '}
                            {formatMs(metrics.signal_to_purchase.p95_ms)} · tick to signal avg{' '}
                            {formatMs(metrics.tick_to_signal.average_ms)} · quote avg{' '}
                            {formatMs(metrics.proposal_response.average_ms)} · buy ack avg{' '}
                            {formatMs(metrics.buy_acknowledgement.average_ms)} · open to settle avg{' '}
                            {formatMs(metrics.contract_open_to_settle.average_ms)}
                        </p>
                        <p className='exec-panel__timing-average' data-testid='dt_execution_quality_counters'>
                            Rejected purchases {metrics.rejected_purchases} (
                            {(metrics.purchase_rejection_rate * 100).toFixed(1)}%) · missed signals{' '}
                            {metrics.missed_signals} ({(metrics.missed_signal_rate * 100).toFixed(1)}%) · skipped
                            eligible ticks {metrics.skipped_eligible_ticks} · duplicate requests blocked{' '}
                            {metrics.duplicate_requests_blocked} · prepared quotes reused {metrics.proposals_reused} ·
                            WebSocket reconnects {metrics.reconnects}
                        </p>
                        {log.length > 0 && (
                            <div className='exec-panel__log' data-testid='dt_execution_log'>
                                <table>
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
                                        {log.slice(0, 8).map(item => (
                                            <tr key={item.id}>
                                                <td>{String(item.mode).toUpperCase()}</td>
                                                <td>{item.tick_id ?? '—'}</td>
                                                <td>{formatMs(item.tick_to_signal_ms)}</td>
                                                <td>{formatMs(item.proposal_response_ms)}</td>
                                                <td>{formatMs(item.buy_ack_ms)}</td>
                                                <td>{formatMs(item.signal_to_purchase_ms ?? item.total_latency_ms)}</td>
                                                <td>
                                                    {item.outcome}
                                                    {item.reject_reason ? ` · ${item.reject_reason}` : ''}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <div className='exec-panel__concurrency'>
                            <label htmlFor='dt_max_open_contracts'>
                                <span>Max open contracts (SUPER)</span>
                                <select
                                    id='dt_max_open_contracts'
                                    data-testid='dt_max_open_contracts'
                                    value={max_open_contracts}
                                    onChange={event => setMaxOpenContracts(Number(event.target.value))}
                                >
                                    {Array.from({ length: 10 }, (_, index) => index + 1).map(value => (
                                        <option key={value} value={value}>
                                            {value}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        <p className='exec-panel__timing-average' data-testid='dt_execution_counters'>
                            Ticks received {exec_stats.signals_received} · processed {exec_stats.signals_evaluated} · eligible{' '}
                            signals {exec_stats.eligible_signals} · mode/queue skipped {exec_stats.signals_skipped} · proposals{' '}
                            {exec_stats.proposals_requested} · purchases requested {exec_stats.purchases_requested} · confirmed{' '}
                            {exec_stats.purchases_confirmed} · failed {exec_stats.purchases_failed}
                        </p>
                        <p className='exec-panel__timing-average' data-testid='dt_execution_concurrency_counters'>
                            Open contracts {exec_stats.open_contracts} · skipped by concurrency limit{' '}
                            {exec_stats.concurrency_skipped} · settlements {exec_stats.settlements} · avg tick-to-purchase{' '}
                            {formatMs(history.find(item => item.mode === mode)?.average_latency_ms)} · avg between confirmations{' '}
                            {formatMs(exec_stats.average_confirmation_interval_ms)}
                        </p>
                        <p className='exec-panel__timing-average'>
                            SLOW average: {formatMs(history.find(item => item.mode === 'slow')?.average_latency_ms)} (
                            {history.find(item => item.mode === 'slow')?.samples ?? 0}) · FAST average:{' '}
                            {formatMs(history.find(item => item.mode === 'fast')?.average_latency_ms)} (
                            {history.find(item => item.mode === 'fast')?.samples ?? 0}) · SUPER average:{' '}
                            {formatMs(history.find(item => item.mode === 'super')?.average_latency_ms)} (
                            {history.find(item => item.mode === 'super')?.samples ?? 0})
                        </p>
                    </div>
                    <p className='exec-panel__details-hint'>
                        {localize(
                            'Run and Stop here use the same trading engine and state as the main controls. Stop waits for an open contract to settle before the bot ends.'
                        )}
                    </p>
                </div>
            )}

            {kforce_exclusive && (
                <div className='exec-panel__kforce-note' data-testid='dt_execution_kforce_note' role='status'>
                    K-FORCE holds execution control. Bot Builder analysis still runs and sends its signals to K-FORCE. The
                    Bot Builder purchase path is disabled, so no trade is sent twice. Use the K-FORCE page to pause or
                    stop.
                </div>
            )}
            <div className='exec-panel__bar'>
                <div className='exec-panel__status' aria-live='polite'>
                    <span
                        className={classNames('exec-panel__dot', `exec-panel__dot--${meta.tone}`, {
                            'is-pulsing': meta.pulse,
                        })}
                        aria-hidden='true'
                    />
                    <div className='exec-panel__status-text'>
                        <strong data-testid='dt_execution_status'>{localize(meta.label)}</strong>
                        <span title={localize(meta.hint)}>{localize(meta.hint)}</span>
                    </div>
                </div>
                <div className='exec-panel__actions'>
                    <div className='exec-panel__speed' role='group' aria-label={localize('Execution mode')}>
                        {EXECUTION_MODES.map(item => (
                            <button
                                key={item}
                                type='button'
                                className={classNames('exec-panel__speed-button', `exec-panel__speed-button--${item}`, {
                                    'is-active': mode === item,
                                })}
                                aria-pressed={mode === item}
                                onClick={() => setMode(item)}
                                disabled={(exec_stats.purchase_pending || is_running) && mode !== item}
                                data-testid={`dt_execution_mode_${item}`}
                                title={
                                    is_running && mode !== item
                                        ? 'Stop the bot before you change the execution mode.'
                                        : exec_stats.purchase_pending && mode !== item
                                          ? 'Wait for the outstanding purchase to finish before you change the mode.'
                                          : MODE_HINT[item]
                                }
                            >
                                {MODE_LABEL[item]}
                            </button>
                        ))}
                    </div>
                    {is_stop_button_visible ? (
                        <button
                            type='button'
                            className='exec-panel__button exec-panel__button--stop'
                            onClick={stop}
                            disabled={
                                kforce_exclusive ||
                                is_stopping ||
                                (is_stop_button_disabled && !run_panel.is_contracy_buying_in_progress)
                            }
                            data-testid='dt_execution_stop'
                        >
                            <span
                                className='exec-panel__button-icon exec-panel__button-icon--stop'
                                aria-hidden='true'
                            />
                            {localize('STOP')}
                        </button>
                    ) : (
                        <button
                            type='button'
                            className='exec-panel__button exec-panel__button--run'
                            onClick={onRunButtonClick}
                            disabled={kforce_exclusive}
                            data-testid='dt_execution_run'
                        >
                            <span className='exec-panel__button-icon exec-panel__button-icon--run' aria-hidden='true' />
                            {localize('RUN')}
                        </button>
                    )}
                    <button
                        type='button'
                        className={classNames('exec-panel__settings', { 'is-active': is_open })}
                        onClick={() => setOpen(open => !open)}
                        aria-expanded={is_open}
                        aria-controls='exec-panel-details'
                        aria-label={is_open ? localize('Hide execution settings') : localize('Show execution settings')}
                        title={is_open ? 'Hide execution settings' : 'Execution settings'}
                        data-testid='dt_execution_settings'
                    >
                        <svg viewBox='0 0 24 24' width='18' height='18' aria-hidden='true' focusable='false'>
                            <path
                                fill='currentColor'
                                d='M19.14 12.94a7.43 7.43 0 0 0 .05-.94 7.43 7.43 0 0 0-.05-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.03 7.03 0 0 0-1.63-.94l-.36-2.54a.49.49 0 0 0-.5-.42h-3.84a.49.49 0 0 0-.5.42l-.36 2.54c-.58.22-1.12.54-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.65 8.84a.5.5 0 0 0 .12.64l2.03 1.58a7.43 7.43 0 0 0-.05.94c0 .32.02.63.05.94l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32a.5.5 0 0 0 .6.22l2.39-.96c.5.4 1.05.72 1.63.94l.36 2.54a.49.49 0 0 0 .5.42h3.84a.49.49 0 0 0 .5-.42l.36-2.54c.58-.22 1.12-.54 1.63-.94l2.39.96a.5.5 0 0 0 .6-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58ZM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7Z'
                            />
                        </svg>
                    </button>
                </div>
            </div>
        </div>
    );
});

export default ExecutionPanel;
