import React from 'react';
import { observer } from 'mobx-react-lite';
import { useStore } from '@/hooks/useStore';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import {
    isRealAuthorized,
    resetSignalTradeSettings,
    setRealAuthorized,
    stopSignalExecution,
    type TDirectTradePhase,
    updateSignalTradeSettings,
    useSignalTradeStore,
} from './signal-direct-trade';
import { type TSignalTradeSettings, validateSignalTradeSettings } from './signal-execution';

const PHASE_LABEL: Record<TDirectTradePhase, string> = {
    idle: 'Ready',
    preparing: 'Preparing bot',
    executing: 'Executing',
    accepted: 'Trade accepted',
    settling: 'Waiting for settlement',
    stopping: 'Stopping',
    settled: 'Settled',
    error: 'Failed',
};

const SignalTradePanel = observer(() => {
    const session = useTradingSession();
    const root_store = useStore();
    const client = root_store?.client;
    const { settings, trade } = useSignalTradeStore();
    const [is_editing, setEditing] = React.useState(false);

    const loginid = client?.loginid || session.loginid || '';
    const currency = String(client?.currency || session.currency || 'USD').toUpperCase();
    const balance = Number(client?.balance ?? session.balance ?? 0);
    const is_authenticated = !!(session.is_logged_in && loginid);
    const is_demo = client?.is_virtual !== false;
    const is_real = is_authenticated && !is_demo;
    const real_authorized = isRealAuthorized(loginid);
    const validation = validateSignalTradeSettings(settings, balance);
    const update = (patch: Partial<TSignalTradeSettings>) => updateSignalTradeSettings(patch);

    return (
        <section className='ac-trade-panel' aria-label='Shared signal trading settings and execution status'>
            <div className='ac-trade-panel__bar'>
                <div className='ac-trade-panel__account'>
                    <span
                        className={`ac-trade-panel__badge ${
                            !is_authenticated ? 'is-offline' : is_demo ? 'is-demo' : 'is-real'
                        }`}
                    >
                        {!is_authenticated ? 'NO ACCOUNT' : is_demo ? 'DEMO' : 'REAL'}
                    </span>
                    <span className='ac-trade-panel__account-text'>
                        {is_authenticated
                            ? `${loginid} · ${balance.toFixed(2)} ${currency}`
                            : 'Sign in to Deriv to execute a signal.'}
                    </span>
                    <span className={`ac-trade-panel__conn ${session.is_connected ? 'is-live' : 'is-offline'}`}>
                        {session.is_connected ? 'Connected' : 'Disconnected'}
                    </span>
                </div>
                <div className='ac-trade-panel__summary'>
                    <span>
                        Stake <strong>{settings.stake || '—'} {currency}</strong>
                    </span>
                    <span>
                        TP <strong>{settings.take_profit || 'off'}</strong>
                    </span>
                    <span>
                        SL <strong>{settings.stop_loss || 'off'}</strong>
                    </span>
                    <span>
                        Martingale <strong>{settings.martingale_enabled ? `on ×${settings.martingale_multiplier}` : 'off'}</strong>
                    </span>
                    <span>
                        Max trades <strong>{settings.max_trades}</strong>
                    </span>
                    <span>
                        Max losses <strong>{settings.max_consecutive_losses}</strong>
                    </span>
                    <span>
                        Speed <strong>{(settings.execution_speed || 'balanced').toUpperCase()}</strong>
                    </span>
                </div>
                <button
                    type='button'
                    className='ac-btn'
                    onClick={() => setEditing(open => !open)}
                    aria-expanded={is_editing}
                >
                    {is_editing ? 'Hide settings' : 'Trading settings'}
                </button>
            </div>

            {is_editing && (
                <div className='ac-trade-panel__editor'>
                    <div className='ac-settings__grid'>
                        <label className='ac-field'>
                            <span>Default stake ({currency})</span>
                            <input
                                type='number'
                                min='0.01'
                                step='0.01'
                                value={settings.stake}
                                onChange={event => update({ stake: event.target.value })}
                            />
                        </label>
                        <label className='ac-field'>
                            <span>Take profit ({currency})</span>
                            <input
                                type='number'
                                min='0'
                                step='0.01'
                                value={settings.take_profit}
                                onChange={event => update({ take_profit: event.target.value })}
                            />
                        </label>
                        <label className='ac-field'>
                            <span>Stop loss ({currency})</span>
                            <input
                                type='number'
                                min='0'
                                step='0.01'
                                value={settings.stop_loss}
                                onChange={event => update({ stop_loss: event.target.value })}
                            />
                        </label>
                        <label className='ac-field'>
                            <span>Maximum number of trades</span>
                            <input
                                type='number'
                                min='1'
                                max='50'
                                step='1'
                                value={settings.max_trades}
                                onChange={event => update({ max_trades: event.target.value })}
                            />
                        </label>
                        <label className='ac-field'>
                            <span>Maximum consecutive losses</span>
                            <input
                                type='number'
                                min='1'
                                max='50'
                                step='1'
                                value={settings.max_consecutive_losses}
                                onChange={event => update({ max_consecutive_losses: event.target.value })}
                            />
                        </label>
                        <label className='ac-field'>
                            <span>Maximum consecutive wins</span>
                            <input
                                type='number'
                                min='1'
                                max='50'
                                step='1'
                                value={settings.max_consecutive_wins}
                                onChange={event => update({ max_consecutive_wins: event.target.value })}
                            />
                        </label>
                        <label className='ac-field'>
                            <span>Execution speed</span>
                            <select
                                value={settings.execution_speed || 'balanced'}
                                onChange={event => update({ execution_speed: event.target.value as TSignalTradeSettings['execution_speed'] })}
                                data-testid='signal-execution-speed'
                            >
                                <option value='fast'>FAST — earliest valid purchase</option>
                                <option value='balanced'>BALANCED — validation and reliability</option>
                                <option value='conservative'>CONSERVATIVE — two fresh validations</option>
                            </select>
                        </label>
                        <label className='ac-field'>
                            <span>Martingale multiplier</span>
                            <input
                                type='number'
                                min='1.01'
                                max='3'
                                step='0.01'
                                value={settings.martingale_multiplier}
                                onChange={event => update({ martingale_multiplier: event.target.value })}
                                disabled={!settings.martingale_enabled}
                            />
                        </label>
                        <label className='ac-field'>
                            <span>Maximum martingale progression</span>
                            <input
                                type='number'
                                min='1'
                                max='10'
                                step='1'
                                value={settings.martingale_max_progression}
                                onChange={event => update({ martingale_max_progression: event.target.value })}
                                disabled={!settings.martingale_enabled}
                            />
                        </label>
                    </div>
                    <div className='ac-trade-toggles'>
                        <label className='ac-check'>
                            <input
                                type='checkbox'
                                checked={settings.martingale_enabled}
                                onChange={event => update({ martingale_enabled: event.target.checked })}
                            />
                            <span>Enable martingale after a loss</span>
                        </label>
                        <label className='ac-check'>
                            <input
                                type='checkbox'
                                checked={settings.continuous}
                                onChange={event => update({ continuous: event.target.checked })}
                            />
                            <span>Continue while the signal stays valid (up to the maximum number of trades)</span>
                        </label>
                    </div>
                    {validation.ok === false && (
                        <div className='ac-alert ac-alert--error' role='alert'>
                            <strong>Check the settings:</strong>
                            <ul className='ac-list'>
                                {validation.errors.map(item => (
                                    <li key={item}>{item}</li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {is_real && (
                        <label className='ac-check ac-check--danger'>
                            <input
                                type='checkbox'
                                checked={real_authorized}
                                onChange={event => setRealAuthorized(loginid, event.target.checked)}
                            />
                            <span>
                                I authorize REAL-money trades on {loginid} for this browser session. I understand losses
                                are real.
                            </span>
                        </label>
                    )}
                    <div className='ac-trade-panel__editor-foot'>
                        <p className='ac-note'>
                            These settings apply when you click a prediction card in AI Smart Scan or Signal Scanner and
                            press START BOT. DEMO is used by default. Deriv confirms the minimum stake in the live quote.
                        </p>
                        <button type='button' className='ac-btn' onClick={resetSignalTradeSettings}>
                            Reset defaults
                        </button>
                    </div>
                </div>
            )}

            {is_real && !real_authorized && (
                <p className='ac-alert ac-alert--warn'>
                    REAL account detected. Open Trading settings and authorize REAL trading before you start a signal
                    bot.
                </p>
            )}

            {(trade.phase !== 'idle' || trade.error || trade.summary || trade.records.length > 0) && (
                <div className='ac-trade-panel__feedback' role='status' aria-live='polite'>
                    <div className='ac-trade-panel__feedback-head'>
                        <span className={`ac-trade-panel__phase is-${trade.phase}`}>
                            {trade.phase === 'error' ? 'Execution failed' : PHASE_LABEL[trade.phase]}
                        </span>
                        {trade.market_name && (
                            <span className='ac-trade-panel__signal'>
                                {trade.market_name} ({trade.symbol}) · {trade.contract_type} · {trade.direction}
                            </span>
                        )}
                        {trade.running && (
                            <button type='button' className='ac-btn ac-btn--danger' onClick={stopSignalExecution}>
                                Stop
                            </button>
                        )}
                    </div>
                    {trade.status_text && <p className='ac-trade-panel__status'>{trade.status_text}</p>}
                    {trade.diagnostics && (
                        <details className='ac-trade-panel__diag' open={trade.running} data-testid='signal-execution-diagnostics'>
                            <summary>Execution diagnostics ({trade.diagnostics.mode.toUpperCase()})</summary>
                            <dl className='ac-trade-panel__diag-grid'>
                                <div><dt>Signal detected</dt><dd>{trade.diagnostics.signal_detected_at ? new Date(trade.diagnostics.signal_detected_at).toLocaleTimeString(undefined, { hour12: false }) : '—'}</dd></div>
                                <div><dt>Proposal requested</dt><dd>{trade.diagnostics.proposal_requested_at ? new Date(trade.diagnostics.proposal_requested_at).toLocaleTimeString(undefined, { hour12: false }) : '—'}</dd></div>
                                <div><dt>Proposal received</dt><dd>{trade.diagnostics.proposal_received_at ? new Date(trade.diagnostics.proposal_received_at).toLocaleTimeString(undefined, { hour12: false }) : '—'}</dd></div>
                                <div><dt>Purchase requested</dt><dd>{trade.diagnostics.purchase_requested_at ? new Date(trade.diagnostics.purchase_requested_at).toLocaleTimeString(undefined, { hour12: false }) : '—'}</dd></div>
                                <div><dt>Purchase confirmed</dt><dd>{trade.diagnostics.purchase_confirmed_at ? new Date(trade.diagnostics.purchase_confirmed_at).toLocaleTimeString(undefined, { hour12: false }) : '—'}</dd></div>
                                <div><dt>Total latency</dt><dd>{trade.diagnostics.total_latency_ms !== null ? `${trade.diagnostics.total_latency_ms} ms` : '—'}</dd></div>
                            </dl>
                        </details>
                    )}
                    {trade.error && (
                        <p className='ac-alert ac-alert--error' role='alert'>
                            {trade.error}
                        </p>
                    )}
                    {trade.records.length > 0 && (
                        <div className='ac-table-wrap'>
                            <table className='ac-table'>
                                <caption className='ac-sr-only'>Contracts from the last signal execution</caption>
                                <thead>
                                    <tr>
                                        <th>Contract ID</th>
                                        <th>Market</th>
                                        <th>Contract</th>
                                        <th>Stake</th>
                                        <th>Status</th>
                                        <th>Profit/loss</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {trade.records.map(item => (
                                        <tr key={item.contract_id}>
                                            <td data-label='Contract ID'>{item.contract_id}</td>
                                            <td data-label='Market'>{item.market_name}</td>
                                            <td data-label='Contract'>{item.contract_type}</td>
                                            <td data-label='Stake'>
                                                {item.stake.toFixed(2)} {trade.currency}
                                            </td>
                                            <td data-label='Status'>
                                                {trade.active_contract_id === item.contract_id
                                                    ? 'OPEN'
                                                    : item.outcome.toUpperCase()}
                                            </td>
                                            <td data-label='Profit/loss'>
                                                {item.profit === null
                                                    ? '—'
                                                    : `${item.profit.toFixed(2)} ${trade.currency}`}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {trade.summary && (
                        <p
                            className={`ac-alert ${
                                trade.summary.losses && !trade.summary.wins ? 'ac-alert--warn' : 'ac-alert--ok'
                            }`}
                        >
                            {trade.summary.trades} contract{trade.summary.trades === 1 ? '' : 's'} settled:{' '}
                            {trade.summary.wins} won, {trade.summary.losses} lost, net{' '}
                            {trade.summary.total_profit.toFixed(2)} {trade.currency}. {trade.summary.reason}
                        </p>
                    )}
                </div>
            )}
        </section>
    );
});

export default SignalTradePanel;
