import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { TContractInfo } from '@/components/summary/summary-card.types';
import { contract_stages } from '@/constants/contract-stage';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import { getBotBlockly } from './blockly-access';
import './execution-panel.scss';

type TPanelState = 'ready' | 'starting' | 'running' | 'buying' | 'open' | 'won' | 'lost' | 'stopping' | 'stopped' | 'error';

const STATE_META: Record<TPanelState, { label: string; tone: string; hint: string; pulse?: boolean }> = {
    ready: { label: 'Ready', tone: 'neutral', hint: 'The bot is ready. Press Run to start it.' },
    starting: { label: 'Starting', tone: 'busy', hint: 'Checking the bot and opening the trading session.', pulse: true },
    running: { label: 'Running', tone: 'live', hint: 'The bot is running and waits for the next entry.', pulse: true },
    buying: { label: 'Buying', tone: 'busy', hint: 'A contract purchase is in progress.', pulse: true },
    open: { label: 'Contract open', tone: 'open', hint: 'A contract is open and waits for settlement.', pulse: true },
    won: { label: 'Won', tone: 'win', hint: 'The last contract settled with a profit.' },
    lost: { label: 'Lost', tone: 'loss', hint: 'The last contract settled with a loss.' },
    stopping: { label: 'Stopping', tone: 'stopping', hint: 'No new contracts. Waiting for the open contract to settle safely.', pulse: true },
    stopped: { label: 'Stopped', tone: 'neutral', hint: 'The bot is stopped. No new contracts will be bought.' },
    error: { label: 'Error', tone: 'loss', hint: 'The bot reported an error. Open the Journal for details.' },
};

const ExecutionPanel = observer(() => {
    const { client, dashboard, run_panel, transactions } = useStore();
    const { connectionStatus } = useApiBase();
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
                                {client?.loginid || 'Not signed in'} {client?.is_logged_in ? `· ${is_demo ? 'Demo' : 'Real'}` : ''}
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
                            <strong>{client?.currency || '—'}</strong>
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
                            <strong>{Number(stats?.total_stake ?? 0).toFixed(2)}</strong>
                        </div>
                        <div>
                            <span>Total payout</span>
                            <strong>{Number(stats?.total_payout ?? 0).toFixed(2)}</strong>
                        </div>
                        <div>
                            <span>Runs · Won · Lost</span>
                            <strong>
                                {stats?.number_of_runs ?? 0} · {stats?.won_contracts ?? 0} · {stats?.lost_contracts ?? 0}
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
                                {Number(stats?.total_profit ?? 0) >= 0 ? '+' : '-'}
                                {Math.abs(Number(stats?.total_profit ?? 0)).toFixed(2)}
                            </strong>
                        </div>
                    </div>
                    <p className='exec-panel__details-hint'>
                        {localize(
                            'Run and Stop here use the same trading engine and state as the main controls. Stop waits for an open contract to settle before the bot ends.'
                        )}
                    </p>
                </div>
            )}

            <div className='exec-panel__bar'>
                <div className='exec-panel__status' aria-live='polite'>
                    <span
                        className={classNames('exec-panel__dot', `exec-panel__dot--${meta.tone}`, { 'is-pulsing': meta.pulse })}
                        aria-hidden='true'
                    />
                    <div className='exec-panel__status-text'>
                        <strong data-testid='dt_execution_status'>{localize(meta.label)}</strong>
                        <span title={localize(meta.hint)}>{localize(meta.hint)}</span>
                    </div>
                </div>
                <div className='exec-panel__actions'>
                    {is_stop_button_visible ? (
                        <button
                            type='button'
                            className='exec-panel__button exec-panel__button--stop'
                            onClick={stop}
                            disabled={is_stopping || (is_stop_button_disabled && !run_panel.is_contracy_buying_in_progress)}
                            data-testid='dt_execution_stop'
                        >
                            <span className='exec-panel__button-icon exec-panel__button-icon--stop' aria-hidden='true' />
                            {localize('STOP')}
                        </button>
                    ) : (
                        <button
                            type='button'
                            className='exec-panel__button exec-panel__button--run'
                            onClick={onRunButtonClick}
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
