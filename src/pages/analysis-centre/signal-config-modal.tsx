import React from 'react';
import { useStore } from '@/hooks/useStore';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import { formatSignalDateTime, type TSignal } from './signal-engine';
import {
    isRealAuthorized,
    resetSignalTradeSettings,
    setRealAuthorized,
    type TDirectTradePhase,
    updateSignalTradeSettings,
    useSignalTradeStore,
} from './signal-direct-trade';
import { type TSignalTradeSettings, validateSignalTradeSettings } from './signal-execution';

const PHASE_LABEL: Record<TDirectTradePhase, string> = {
    idle: 'READY',
    preparing: 'PREPARING BOT',
    executing: 'EXECUTING TRADE',
    accepted: 'TRADE ACCEPTED',
    settling: 'WAITING FOR SETTLEMENT',
    stopping: 'STOPPING AFTER SETTLEMENT',
    settled: 'RUN COMPLETE',
    error: 'RUN FAILED',
};

type TSignalConfigModalProps = {
    signal: TSignal;
    onClose: () => void;
    onStart: (signal: TSignal) => void;
    onStop: () => void;
};

/** Expanded prediction-card configuration: settings, START BOT, STOP and live run info. */
const SignalConfigModal = ({ signal, onClose, onStart, onStop }: TSignalConfigModalProps) => {
    const session = useTradingSession();
    const { client } = useStore() ?? {};
    const { settings, trade } = useSignalTradeStore();
    const close_ref = React.useRef<HTMLButtonElement>(null);

    const loginid = client?.loginid || session.loginid || '';
    const currency = String(client?.currency || session.currency || 'USD').toUpperCase();
    const balance = Number(client?.balance ?? session.balance ?? 0);
    const is_authenticated = !!(session.is_logged_in && loginid);
    const is_demo = client?.is_virtual !== false;
    const is_real = is_authenticated && !is_demo;
    const real_authorized = isRealAuthorized(loginid);
    const validation = validateSignalTradeSettings(settings, balance);
    const update = (patch: Partial<TSignalTradeSettings>) => updateSignalTradeSettings(patch);

    const is_this_signal = trade.signal_id === signal.id;
    const is_running = trade.running && is_this_signal;
    const is_other_running = trade.running && !is_this_signal;
    const is_live = signal.status === 'active' && signal.expires_at > Date.now();
    const is_expired = !is_live;

    const records = is_this_signal ? trade.records : [];
    const total_stake = records.reduce((sum, item) => sum + (Number.isFinite(item.stake) ? item.stake : 0), 0);
    const total_profit = records.reduce((sum, item) => sum + (item.profit ?? 0), 0);
    const wins = records.filter(item => item.outcome === 'won').length;
    const losses = records.filter(item => item.outcome === 'lost').length;

    React.useEffect(() => {
        close_ref.current?.focus();
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !is_running) onClose();
        };
        document.addEventListener('keydown', on_key);
        const previous = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.removeEventListener('keydown', on_key);
            document.body.style.overflow = previous;
        };
    }, [is_running, onClose]);

    const can_start =
        !is_running &&
        !is_other_running &&
        !is_expired &&
        validation.ok &&
        is_authenticated &&
        session.is_connected &&
        (!is_real || real_authorized);

    const start_title = !is_authenticated
        ? 'Log in to a Deriv account to start the bot'
        : !session.is_connected
          ? 'Deriv is not connected'
          : is_expired
            ? 'This signal has expired. Wait for a fresh signal.'
            : validation.ok === false
              ? validation.errors[0]
              : is_real && !real_authorized
                ? 'Authorize REAL-money trading first'
                : is_other_running
                  ? 'Another signal bot is running. Stop it first.'
                  : 'Start the signal bot with these settings';

    return (
        <div className='ac-modal ac-sigcfg' onMouseDown={event => event.target === event.currentTarget && !is_running && onClose()}>
            <section
                className='ac-modal__panel ac-sigcfg__panel'
                role='dialog'
                aria-modal='true'
                aria-labelledby='signal-config-title'
            >
                <header className='ac-modal__head'>
                    <div>
                        <span className='ac-modal__eyebrow'>Signal trade configuration</span>
                        <h2 id='signal-config-title'>{signal.market_name}</h2>
                        <p>
                            {signal.symbol} · {signal.contract_label} ({signal.contract_type}) · {signal.direction}
                            {signal.prediction !== null ? ` ${signal.prediction}` : ''}
                        </p>
                    </div>
                    <button
                        ref={close_ref}
                        type='button'
                        className='ac-modal__close'
                        onClick={onClose}
                        disabled={is_running}
                        aria-label='Close configuration'
                    >
                        ×
                    </button>
                </header>

                <div className='ac-modal__body'>
                    <div className='ac-sigcfg__summary' aria-label='Selected signal'>
                        <div>
                            <span>Market</span>
                            <strong>{signal.symbol}</strong>
                        </div>
                        <div>
                            <span>Contract type</span>
                            <strong>{signal.contract_type}</strong>
                        </div>
                        <div>
                            <span>Direction</span>
                            <strong>
                                {signal.direction}
                                {signal.prediction !== null ? ` ${signal.prediction}` : ''}
                            </strong>
                        </div>
                        <div>
                            <span>Target digit / barrier</span>
                            <strong>{signal.prediction !== null ? signal.prediction : '—'}</strong>
                        </div>
                        <div>
                            <span>Recommended ticks</span>
                            <strong>
                                {signal.duration_ticks} tick{signal.duration_ticks === 1 ? '' : 's'}
                            </strong>
                        </div>
                        <div>
                            <span>Signal strength</span>
                            <strong>{signal.strength}</strong>
                        </div>
                        <div>
                            <span>Status</span>
                            <strong className={is_live ? 'is-live' : 'is-expired'}>
                                {is_live ? '● LIVE' : signal.status.toUpperCase()}
                            </strong>
                        </div>
                        <div>
                            <span>Expires</span>
                            <strong>{formatSignalDateTime(signal.expires_at)}</strong>
                        </div>
                    </div>

                    <section
                        className={`ac-trade-account${
                            !is_authenticated ? ' is-unconnected' : is_demo ? ' is-demo' : ' is-real'
                        }`}
                    >
                        <strong>
                            {!is_authenticated ? 'NO ACCOUNT CONNECTED' : is_demo ? 'DEMO ACCOUNT' : 'REAL ACCOUNT'}
                        </strong>
                        <span>
                            {is_authenticated
                                ? `${loginid} · ${Number.isFinite(balance) ? balance.toFixed(2) : '0.00'} ${currency}`
                                : 'Not signed in'}
                        </span>
                        <p>
                            {!is_authenticated
                                ? 'No Deriv account is signed in. Log in before you start the bot.'
                                : is_demo
                                  ? 'Demo money only. No real funds are used.'
                                  : 'Real money will be risked. Explicit authorization is required for this session.'}{' '}
                            All trades use this selected account.
                        </p>
                    </section>

                    {is_expired && (
                        <p className='ac-alert ac-alert--warn'>
                            This signal expired at {formatSignalDateTime(signal.expires_at)}. The bot will not reuse it.
                            Wait for a fresh live signal.
                        </p>
                    )}
                    {!is_authenticated && (
                        <p className='ac-alert ac-alert--error'>Log in to a Deriv account before you start a bot.</p>
                    )}
                    {is_real && (
                        <label className='ac-check ac-check--danger'>
                            <input
                                type='checkbox'
                                checked={real_authorized}
                                onChange={event => setRealAuthorized(loginid, event.target.checked)}
                                disabled={is_running}
                            />
                            <span>
                                I authorize REAL-money trades on {loginid} for this browser session. I understand losses
                                are real.
                            </span>
                        </label>
                    )}

                    <section className='ac-sigcfg__settings'>
                        <h3>Bot settings</h3>
                        <div className='ac-settings__grid'>
                            <label className='ac-field'>
                                <span>Stake ({currency})</span>
                                <input
                                    type='number'
                                    min='0.01'
                                    step='0.01'
                                    value={settings.stake}
                                    onChange={event => update({ stake: event.target.value })}
                                    disabled={is_running}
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
                                    disabled={is_running}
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
                                    disabled={is_running}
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
                                    disabled={is_running}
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
                                    disabled={is_running}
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
                                    disabled={is_running}
                                />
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
                                    disabled={is_running || !settings.martingale_enabled}
                                />
                            </label>
                            <label className='ac-field'>
                                <span>Maximum martingale steps</span>
                                <input
                                    type='number'
                                    min='1'
                                    max='10'
                                    step='1'
                                    value={settings.martingale_max_progression}
                                    onChange={event => update({ martingale_max_progression: event.target.value })}
                                    disabled={is_running || !settings.martingale_enabled}
                                />
                            </label>
                        </div>

                        <div className='ac-trade-toggles'>
                            <label className='ac-check'>
                                <input
                                    type='checkbox'
                                    checked={settings.martingale_enabled}
                                    onChange={event => update({ martingale_enabled: event.target.checked })}
                                    disabled={is_running}
                                />
                                <span>Martingale after a loss</span>
                            </label>
                            <label className='ac-check'>
                                <input
                                    type='checkbox'
                                    checked={settings.continuous}
                                    onChange={event => update({ continuous: event.target.checked })}
                                    disabled={is_running}
                                />
                                <span>Keep trading while the signal stays valid</span>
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

                        <p className='ac-note'>
                            The signal is revalidated with fresh Deriv ticks before every purchase. The bot stops at take
                            profit, stop loss, the trade limit, the consecutive loss limit, an expired signal, a lost
                            connection, or when you press STOP. An open contract always settles by Deriv rules.
                        </p>
                    </section>

                    <section className='ac-sigcfg__live' aria-label='Live execution' aria-live='polite'>
                        <div className='ac-sigcfg__live-head'>
                            <h3>Live execution</h3>
                            <span
                                className={`ac-trade-panel__phase is-${
                                    is_this_signal ? trade.phase : is_running ? 'preparing' : 'idle'
                                }`}
                            >
                                {is_this_signal && trade.phase !== 'idle' ? PHASE_LABEL[trade.phase] : PHASE_LABEL.idle}
                            </span>
                        </div>
                        <div className='ac-sigcfg__stats'>
                            <div>
                                <span>Trades</span>
                                <strong>{records.length}</strong>
                            </div>
                            <div>
                                <span>Total stake</span>
                                <strong>
                                    {total_stake.toFixed(2)} {currency}
                                </strong>
                            </div>
                            <div>
                                <span>Profit / loss</span>
                                <strong className={total_profit >= 0 ? 'is-up' : 'is-down'}>
                                    {total_profit.toFixed(2)} {currency}
                                </strong>
                            </div>
                            <div>
                                <span>Wins / losses</span>
                                <strong>
                                    {wins} / {losses}
                                </strong>
                            </div>
                            <div>
                                <span>Status</span>
                                <strong>{is_running ? 'RUNNING' : is_this_signal && trade.summary ? 'STOPPED' : 'IDLE'}</strong>
                            </div>
                        </div>
                        {is_this_signal && trade.status_text && (
                            <p className='ac-trade-panel__status' role='status'>
                                {trade.status_text}
                            </p>
                        )}
                        {is_this_signal && trade.error && (
                            <p className='ac-alert ac-alert--error' role='alert'>
                                {trade.error}
                            </p>
                        )}
                        {is_this_signal && trade.summary && (
                            <p
                                className={`ac-alert ${
                                    trade.summary.losses && !trade.summary.wins ? 'ac-alert--warn' : 'ac-alert--ok'
                                }`}
                            >
                                {trade.summary.trades} contract{trade.summary.trades === 1 ? '' : 's'} settled:{' '}
                                {trade.summary.wins} won, {trade.summary.losses} lost, net{' '}
                                {trade.summary.total_profit.toFixed(2)} {currency}. {trade.summary.reason}
                            </p>
                        )}
                        {records.length > 0 && (
                            <div className='ac-table-wrap'>
                                <table className='ac-table'>
                                    <caption className='ac-sr-only'>Contracts from this signal bot</caption>
                                    <thead>
                                        <tr>
                                            <th>Contract ID</th>
                                            <th>Step</th>
                                            <th>Stake</th>
                                            <th>Result</th>
                                            <th>Profit/loss</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {records.map(item => (
                                            <tr key={item.contract_id}>
                                                <td data-label='Contract ID'>{item.contract_id}</td>
                                                <td data-label='Step'>{item.step + 1}</td>
                                                <td data-label='Stake'>
                                                    {item.stake.toFixed(2)} {currency}
                                                </td>
                                                <td data-label='Result'>
                                                    {trade.active_contract_id === item.contract_id
                                                        ? 'OPEN'
                                                        : item.outcome.toUpperCase()}
                                                </td>
                                                <td data-label='Profit/loss'>
                                                    {item.profit === null
                                                        ? '—'
                                                        : `${item.profit.toFixed(2)} ${currency}`}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>
                </div>

                <footer className='ac-modal__foot ac-sigcfg__foot'>
                    <button
                        type='button'
                        className='ac-btn'
                        onClick={resetSignalTradeSettings}
                        disabled={is_running}
                    >
                        Reset defaults
                    </button>
                    <div className='ac-sigcfg__foot-actions'>
                        <button type='button' className='ac-btn' onClick={onClose} disabled={is_running}>
                            Close
                        </button>
                        {is_running ? (
                            <button type='button' className='ac-btn ac-btn--danger ac-sigcfg__stop' onClick={onStop}>
                                STOP BOT
                            </button>
                        ) : (
                            <button
                                type='button'
                                className='ac-btn ac-btn--trade ac-sigcfg__start'
                                onClick={() => onStart(signal)}
                                disabled={!can_start}
                                title={start_title}
                            >
                                {is_expired ? 'SIGNAL EXPIRED' : 'START BOT'}
                            </button>
                        )}
                    </div>
                </footer>
            </section>
        </div>
    );
};

export default SignalConfigModal;
