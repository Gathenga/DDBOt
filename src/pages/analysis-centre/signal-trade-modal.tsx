import React from 'react';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { notifyContractSettled } from '@/components/trade-celebration';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { loadXmlIntoBotBuilder } from '@/pages/bot-builder/load-xml-bot';
import { buyProposal, requestProposal } from '@/pages/trading-tools/trading-api';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import { buildDigitBotXml } from './analysis-utils';
import { formatSignalDateTime, type TSignal } from './signal-engine';
import {
    DEFAULT_SIGNAL_TRADE_SETTINGS,
    fetchLiveBalance,
    revalidateBeforeExecution,
    stakeForStep,
    type TSignalTradeSettings,
    validateSignalTradeSettings,
    waitForContractSettlement,
} from './signal-execution';
import { recordSignalExecution, recordSignalOutcome } from './signal-performance';

type TTradeLogEntry = {
    contract_id: number;
    stake: number;
    payout: number;
    outcome: 'open' | 'won' | 'lost' | 'unknown';
    profit: number | null;
    step: number;
    started_at: number;
};

type TExecutionSummary = {
    trades: number;
    wins: number;
    losses: number;
    total_profit: number;
    reason: string;
};

type TSignalTradeModalProps = {
    signal: TSignal;
    onClose: () => void;
};

const SignalTradeModal = ({ signal, onClose }: TSignalTradeModalProps) => {
    const session = useTradingSession();
    const client = useStore()?.client;
    const native_currency = String(client?.currency || session.currency || 'USD').toUpperCase();
    const loginid = client?.loginid || session.loginid || '';
    const native_balance = Number(client?.balance ?? session.balance ?? 0);
    const is_authenticated = !!(session.is_logged_in && loginid);
    const is_demo = !!client?.is_virtual;
    const is_real = is_authenticated && !is_demo;
    const [real_confirmed, setRealConfirmed] = React.useState(false);
    const [config_status, setConfigStatus] = React.useState<{ ok: boolean; text: string } | null>(null);
    const [settings, setSettings] = React.useState<TSignalTradeSettings>({
        ...DEFAULT_SIGNAL_TRADE_SETTINGS,
        stake: '1',
    });
    const [show_config, setShowConfig] = React.useState(false);
    const [is_running, setRunning] = React.useState(false);
    const [error, setError] = React.useState('');
    const [status_text, setStatusText] = React.useState('');
    const [log, setLog] = React.useState<TTradeLogEntry[]>([]);
    const [summary, setSummary] = React.useState<TExecutionSummary | null>(null);
    const [active_contract, setActiveContract] = React.useState<number | null>(null);
    const stop_ref = React.useRef(false);
    const close_ref = React.useRef<HTMLButtonElement>(null);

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
            stop_ref.current = true;
        };
    }, [is_running, onClose]);

    const update = (patch: Partial<TSignalTradeSettings>) => {
        setSettings(previous => ({ ...previous, ...patch }));
        setError('');
        setSummary(null);
    };

    const validation = validateSignalTradeSettings(settings, native_balance);
    const validated = validation.ok ? validation.value : null;
    const preview_stake = validated?.stake ?? (Number(settings.stake) > 0 ? Number(settings.stake) : 1);
    const xml = React.useMemo(
        () =>
            buildDigitBotXml({
                symbol: signal.symbol,
                market: signal.market,
                submarket: signal.submarket,
                contract_type: signal.contract_type,
                prediction: signal.prediction ?? 0,
                stake: preview_stake,
                duration: signal.duration_ticks,
                duration_unit: 't',
                currency: native_currency,
            }),
        [signal, preview_stake, native_currency]
    );

    const load_config = async () => {
        setConfigStatus(null);
        const loaded_config = await loadXmlIntoBotBuilder({
            xml,
            file_name: `Signal ${signal.symbol} ${signal.contract_type}.xml`,
            display_name: `Signal ${signal.symbol} ${signal.contract_type}`,
        });
        if (!loaded_config.ok) {
            setConfigStatus({ ok: false, text: `The Bot Builder rejected this configuration: ${loaded_config.error}` });
            return;
        }
        setConfigStatus({ ok: true, text: 'Loaded into the existing Bot Builder as the active bot configuration.' });
    };

    const execute = async () => {
        if (is_running) return;
        setError('');
        setSummary(null);
        setLog([]);
        setStatusText('');
        stop_ref.current = false;

        const checked = validateSignalTradeSettings(settings, native_balance);
        if (!checked.ok) {
            setError(checked.errors.join(' '));
            return;
        }
        if (!session.is_connected || !api_base.api) {
            setError('Deriv is not connected. No trade was sent.');
            return;
        }
        if (!session.is_logged_in || !loginid) {
            setError('Log in to a Deriv account before you trade. No trade was sent.');
            return;
        }
        if (is_real && !real_confirmed) {
            setError('This is a REAL account. Tick the real-money authorization box before trading.');
            return;
        }
        if (signal.status !== 'active' || signal.expires_at <= Date.now()) {
            setError('The signal is expired or no longer live. No trade was sent. Request a new signal.');
            return;
        }

        const config = checked.value;
        setRunning(true);
        setStatusText('Loading the signal bot into the existing Bot Builder...');

        const loaded = await loadXmlIntoBotBuilder({
            xml,
            file_name: `Signal ${signal.symbol} ${signal.contract_type}.xml`,
            display_name: `Signal ${signal.symbol} ${signal.contract_type}`,
        });
        if (!loaded.ok) {
            setRunning(false);
            setStatusText('');
            setError(`The Bot Builder could not load this configuration: ${loaded.error} No trade was sent.`);
            return;
        }

        let trades = 0;
        let wins = 0;
        let losses = 0;
        let consecutive_losses = 0;
        let consecutive_wins = 0;
        let total_profit = 0;
        let step = 0;
        let stop_reason = 'Trade run finished.';
        let current_stake = stakeForStep(config, 0);
        const instrument_base = {
            symbol: signal.symbol,
            contract_type: signal.contract_type,
            duration: String(signal.duration_ticks),
            duration_unit: 't' as const,
            prediction: signal.prediction !== null ? String(signal.prediction) : '0',
        };

        try {
            while (!stop_ref.current) {
                if (!config.continuous && trades >= 1) {
                    stop_reason = 'One trade completed. Continuous execution is off.';
                    break;
                }
                if (trades >= config.max_trades) {
                    stop_reason = `Configured number of trades reached (${config.max_trades}).`;
                    break;
                }
                if (config.take_profit !== null && total_profit >= config.take_profit) {
                    stop_reason = `Take profit reached (${total_profit.toFixed(2)} ${native_currency}).`;
                    break;
                }
                if (config.stop_loss !== null && total_profit <= -config.stop_loss) {
                    stop_reason = `Stop loss reached (${total_profit.toFixed(2)} ${native_currency}).`;
                    break;
                }

                setStatusText('Revalidating the signal with fresh Deriv ticks...');
                const revalidated = await revalidateBeforeExecution(signal);
                if (!revalidated.ok) {
                    stop_reason = revalidated.reason;
                    setError(stop_reason);
                    break;
                }

                const live_balance = await fetchLiveBalance();
                const available = live_balance !== null ? live_balance : native_balance;
                if (!Number.isFinite(available) || available <= 0) {
                    stop_reason = 'The account balance is not available. No trade was sent.';
                    setError(stop_reason);
                    break;
                }
                if (current_stake > available) {
                    stop_reason = `The stake ${current_stake.toFixed(2)} ${native_currency} is more than the available balance ${available.toFixed(2)} ${native_currency}.`;
                    setError(stop_reason);
                    break;
                }
                if (current_stake > config.max_potential_stake) {
                    stop_reason = 'The next stake is more than the configured maximum potential stake.';
                    setError(stop_reason);
                    break;
                }

                setStatusText('Requesting the live Deriv quote...');
                const quote = await requestProposal(
                    { ...instrument_base, stake: String(current_stake) },
                    native_currency
                );
                if (!quote.ok) {
                    stop_reason = `Deriv rejected the quote: ${quote.error}`;
                    setError(stop_reason);
                    break;
                }

                setStatusText(`Submitting the ${is_demo ? 'DEMO' : 'REAL'} purchase to Deriv...`);
                const bought = await buyProposal(quote.proposal, {
                    account: loginid,
                    currency: native_currency,
                    source: 'signal-trader',
                    symbol: signal.symbol,
                    contract_type: signal.contract_type,
                });
                if (!bought.ok) {
                    stop_reason = `Deriv rejected the purchase: ${bought.error}`;
                    setError(stop_reason);
                    break;
                }

                trades += 1;
                const contract_id = bought.purchase.contract_id;
                const entry: TTradeLogEntry = {
                    contract_id,
                    stake: bought.purchase.buy_price,
                    payout: bought.purchase.payout,
                    outcome: 'open',
                    profit: null,
                    step,
                    started_at: Date.now(),
                };
                setLog(previous => [entry, ...previous]);
                setActiveContract(contract_id);
                recordSignalExecution({
                    id: signal.id,
                    symbol: signal.symbol,
                    market_name: signal.market_name,
                    contract_type: signal.contract_type,
                    strength: signal.strength,
                    direction: signal.direction,
                    generated_at: signal.generated_at,
                    account: loginid,
                    currency: native_currency,
                    contract_id,
                    stake: bought.purchase.buy_price,
                });
                botNotification(
                    `Contract ${contract_id} bought on ${is_demo ? 'DEMO' : 'REAL'} account for ${bought.purchase.buy_price.toFixed(2)} ${native_currency}.`,
                    undefined,
                    { type: 'success', autoClose: 5000 }
                );

                setStatusText(`Waiting for Deriv to settle contract ${contract_id}...`);
                const settled = await waitForContractSettlement(contract_id, loginid);
                if (!settled.ok) {
                    setLog(previous =>
                        previous.map(item =>
                            item.contract_id === contract_id ? { ...item, outcome: 'unknown' } : item
                        )
                    );
                    recordSignalOutcome(contract_id, 'unknown', null);
                    stop_reason = settled.error;
                    setError(stop_reason);
                    break;
                }
                const result = settled.settlement;
                const profit = result.profit ?? 0;
                total_profit = Math.round((total_profit + profit + Number.EPSILON) * 100) / 100;
                setLog(previous =>
                    previous.map(item =>
                        item.contract_id === contract_id
                            ? { ...item, outcome: result.outcome, profit: result.profit }
                            : item
                    )
                );
                recordSignalOutcome(contract_id, result.outcome, result.profit);
                setActiveContract(null);
                if (result.outcome === 'won' || result.outcome === 'lost') {
                    notifyContractSettled({
                        contract_id,
                        outcome: result.outcome,
                        profit: result.profit ?? 0,
                        currency: native_currency,
                        market_name: signal.market_name,
                        symbol: signal.symbol,
                        rule_label: signal.contract_type,
                        source: 'signal-scanner',
                    });
                }

                if (result.outcome === 'won') {
                    wins += 1;
                    consecutive_wins += 1;
                    consecutive_losses = 0;
                } else if (result.outcome === 'lost') {
                    losses += 1;
                    consecutive_losses += 1;
                    consecutive_wins = 0;
                } else {
                    stop_reason = 'The contract closed with a status that is not a win or loss. Trading stopped.';
                    break;
                }

                if (consecutive_wins >= config.max_consecutive_wins) {
                    stop_reason = `Maximum consecutive wins reached (${config.max_consecutive_wins}).`;
                    break;
                }
                if (consecutive_losses >= config.max_consecutive_losses) {
                    stop_reason = `Maximum consecutive losses reached (${config.max_consecutive_losses}).`;
                    break;
                }
                if (config.take_profit !== null && total_profit >= config.take_profit) {
                    stop_reason = `Take profit reached (${total_profit.toFixed(2)} ${native_currency}).`;
                    break;
                }
                if (config.stop_loss !== null && total_profit <= -config.stop_loss) {
                    stop_reason = `Stop loss reached (${total_profit.toFixed(2)} ${native_currency}).`;
                    break;
                }

                if (stop_ref.current) {
                    stop_reason = 'Stopped by the user after the open contract settled.';
                    break;
                }

                if (result.outcome === 'lost' && config.martingale_enabled) {
                    step += 1;
                    if (step > config.martingale_max_progression) {
                        stop_reason = `Maximum martingale progression reached (${config.martingale_max_progression} steps).`;
                        break;
                    }
                    current_stake = stakeForStep(config, step);
                } else if (result.outcome === 'won') {
                    step = 0;
                    current_stake = stakeForStep(config, 0);
                }

                if (!config.continuous) {
                    stop_reason = 'One trade completed. Continuous execution is off.';
                    break;
                }
            }
            if (stop_ref.current) stop_reason = 'Stopped by the user. The open contract was allowed to settle.';
        } finally {
            setRunning(false);
            setActiveContract(null);
            setStatusText('');
            setSummary({ trades, wins, losses, total_profit, reason: stop_reason });
        }
    };

    const result_label = summary
        ? `${summary.trades} contract${summary.trades === 1 ? '' : 's'} settled: ${summary.wins} won, ${summary.losses} lost, net ${summary.total_profit.toFixed(2)} ${native_currency}. ${summary.reason}`
        : '';

    return (
        <div
            className='ac-modal'
            onMouseDown={event => event.target === event.currentTarget && !is_running && onClose()}
        >
            <section
                className='ac-modal__panel ac-trade-modal'
                role='dialog'
                aria-modal='true'
                aria-labelledby='signal-trade-title'
            >
                <header className='ac-modal__head'>
                    <div>
                        <span className='ac-modal__eyebrow'>Load Bot and Trade</span>
                        <h2 id='signal-trade-title'>{signal.market_name}</h2>
                        <p>
                            {signal.symbol} · {signal.contract_label} · {signal.direction}
                            {signal.prediction !== null ? ` ${signal.prediction}` : ''}
                        </p>
                    </div>
                    <button
                        ref={close_ref}
                        type='button'
                        className='ac-modal__close'
                        onClick={onClose}
                        disabled={is_running}
                        aria-label='Close'
                    >
                        ×
                    </button>
                </header>

                <div className='ac-modal__body'>
                    <section className='ac-trade-signal'>
                        <h3>Signal loaded from AI Smart Scan</h3>
                        <dl className='ac-trade-facts'>
                            <div>
                                <dt>Market</dt>
                                <dd>
                                    {signal.market_name} ({signal.symbol})
                                </dd>
                            </div>
                            <div>
                                <dt>Contract type</dt>
                                <dd>{signal.contract_type}</dd>
                            </div>
                            <div>
                                <dt>Trading direction</dt>
                                <dd>
                                    {signal.direction}
                                    {signal.prediction !== null ? ` ${signal.prediction}` : ''}
                                </dd>
                            </div>
                            <div>
                                <dt>Entry digit / condition</dt>
                                <dd>
                                    {signal.entry_digit !== null ? `Last digit ${signal.entry_digit}. ` : ''}
                                    {signal.entry_condition}
                                </dd>
                            </div>
                            <div>
                                <dt>Exit / settlement target</dt>
                                <dd>{signal.exit_condition}</dd>
                            </div>
                            <div>
                                <dt>Recommended duration</dt>
                                <dd>
                                    {signal.duration_ticks} tick{signal.duration_ticks === 1 ? '' : 's'}
                                </dd>
                            </div>
                            <div>
                                <dt>Signal strength</dt>
                                <dd>
                                    {signal.strength} · evidence confidence {signal.confidence}% (not a win probability)
                                </dd>
                            </div>
                            <div>
                                <dt>Signal validity</dt>
                                <dd>
                                    {signal.status.toUpperCase()} · expires {formatSignalDateTime(signal.expires_at)}
                                </dd>
                            </div>
                        </dl>
                    </section>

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
                                ? `${loginid} · ${native_balance.toFixed(2)} ${native_currency}`
                                : 'Not signed in'}
                        </span>
                        <p>
                            {!is_authenticated
                                ? 'No Deriv account is connected. No contract can be bought until you log in.'
                                : is_demo
                                  ? 'No real money is used. The stake below is in the account-native demo currency.'
                                  : 'Real money will be risked. Stakes and payouts stay in the account-native currency.'}{' '}
                            Display currency never changes the Deriv stake or account currency.
                        </p>
                    </section>

                    {!is_authenticated && (
                        <p className='ac-alert ac-alert--error'>
                            Log in to a Deriv account before you trade. No trade can be sent while logged out.
                        </p>
                    )}
                    {is_real && (
                        <label className='ac-check ac-check--danger'>
                            <input
                                type='checkbox'
                                checked={real_confirmed}
                                onChange={event => setRealConfirmed(event.target.checked)}
                                disabled={is_running}
                            />
                            <span>I authorize REAL-money trades on {loginid}. I understand losses are real.</span>
                        </label>
                    )}

                    <section className='ac-trade-settings'>
                        <h3>Trading parameters</h3>
                        <div className='ac-settings__grid'>
                            <label className='ac-field'>
                                <span>Stake per trade ({native_currency})</span>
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
                                <span>Take profit ({native_currency})</span>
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
                                <span>Stop loss ({native_currency})</span>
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
                                <span>Number of trades</span>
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
                        </div>

                        <div className='ac-trade-toggles'>
                            <label className='ac-check'>
                                <input
                                    type='checkbox'
                                    checked={settings.martingale_enabled}
                                    onChange={event => update({ martingale_enabled: event.target.checked })}
                                    disabled={is_running}
                                />
                                <span>Enable martingale after a loss</span>
                            </label>
                            <label className='ac-check'>
                                <input
                                    type='checkbox'
                                    checked={settings.continuous}
                                    onChange={event => update({ continuous: event.target.checked })}
                                    disabled={is_running}
                                />
                                <span>Continue while the signal stays valid (up to the number of trades)</span>
                            </label>
                        </div>

                        {settings.martingale_enabled && (
                            <div className='ac-settings__grid'>
                                <label className='ac-field'>
                                    <span>Martingale multiplier</span>
                                    <input
                                        type='number'
                                        min='1.01'
                                        max='3'
                                        step='0.01'
                                        value={settings.martingale_multiplier}
                                        onChange={event => update({ martingale_multiplier: event.target.value })}
                                        disabled={is_running}
                                    />
                                </label>
                                <label className='ac-field'>
                                    <span>Maximum progression (steps)</span>
                                    <input
                                        type='number'
                                        min='1'
                                        max='10'
                                        step='1'
                                        value={settings.martingale_max_progression}
                                        onChange={event => update({ martingale_max_progression: event.target.value })}
                                        disabled={is_running}
                                    />
                                </label>
                            </div>
                        )}

                        <label className='ac-field'>
                            <span>Signal expiry handling</span>
                            <select
                                value={settings.expiry_handling}
                                onChange={event =>
                                    update({
                                        expiry_handling: event.target.value as TSignalTradeSettings['expiry_handling'],
                                    })
                                }
                                disabled={is_running}
                            >
                                <option value='stop_now'>
                                    Stop before the next entry if the signal expires or becomes invalid
                                </option>
                                <option value='settle_open'>Let an open contract settle, then stop new entries</option>
                            </select>
                        </label>

                        <ul className='ac-list ac-trade-risk'>
                            <li>
                                Maximum potential stake with these settings:{' '}
                                <strong>
                                    {validated ? validated.max_potential_stake.toFixed(2) : '—'} {native_currency}
                                </strong>
                                . Stakes never go above this amount.
                            </li>
                            <li>
                                Take profit and stop loss stop new trades. An open contract always settles by Deriv
                                rules.
                            </li>
                            <li>
                                Deriv confirms the minimum stake for the selected market and account currency in the
                                live quote. If the quote rejects the stake, the trade is not sent.
                            </li>
                        </ul>
                    </section>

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
                    {error && (
                        <p className='ac-alert ac-alert--error' role='alert'>
                            {error}
                        </p>
                    )}
                    {status_text && (
                        <p className='ac-alert ac-alert--warn' role='status'>
                            {status_text}
                        </p>
                    )}
                    {summary && (
                        <p
                            className={`ac-alert ${summary.losses && !summary.wins ? 'ac-alert--warn' : 'ac-alert--ok'}`}
                            role='status'
                        >
                            {result_label}
                        </p>
                    )}

                    {log.length > 0 && (
                        <div className='ac-table-wrap'>
                            <table className='ac-table'>
                                <caption className='ac-sr-only'>Real contracts from this signal run</caption>
                                <thead>
                                    <tr>
                                        <th>Contract ID</th>
                                        <th>Step</th>
                                        <th>Stake</th>
                                        <th>Payout</th>
                                        <th>Result</th>
                                        <th>Profit/loss</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {log.map(item => (
                                        <tr key={item.contract_id}>
                                            <td data-label='Contract ID'>{item.contract_id}</td>
                                            <td data-label='Step'>{item.step + 1}</td>
                                            <td data-label='Stake'>
                                                {item.stake.toFixed(2)} {native_currency}
                                            </td>
                                            <td data-label='Payout'>
                                                {item.payout ? `${item.payout.toFixed(2)} ${native_currency}` : '—'}
                                            </td>
                                            <td data-label='Result'>
                                                {active_contract === item.contract_id
                                                    ? 'OPEN'
                                                    : item.outcome.toUpperCase()}
                                            </td>
                                            <td data-label='Profit/loss'>
                                                {item.profit === null
                                                    ? '—'
                                                    : `${item.profit.toFixed(2)} ${native_currency}`}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}

                    <section className='ac-trade-preview'>
                        <button
                            type='button'
                            className='ac-btn'
                            onClick={() => setShowConfig(open => !open)}
                            aria-expanded={show_config}
                        >
                            {show_config ? 'Hide generated bot configuration' : 'Inspect generated bot configuration'}
                        </button>
                        {show_config && (
                            <>
                                <p className='ac-note'>
                                    This is the real DBot XML loaded into the existing Bot Builder before execution. It
                                    uses the selected market, contract type, prediction, duration and account-currency
                                    stake. The popup execution loop applies take profit, stop loss, limits and
                                    martingale to each real Deriv trade.
                                </p>
                                <pre className='ac-trade-xml'>{xml}</pre>
                            </>
                        )}
                        <button type='button' className='ac-btn' onClick={load_config} disabled={is_running}>
                            Load configuration into Bot Builder
                        </button>
                        {config_status && (
                            <p
                                className={`ac-alert ${config_status.ok ? 'ac-alert--ok' : 'ac-alert--error'}`}
                                role='status'
                            >
                                {config_status.text}
                            </p>
                        )}
                    </section>
                </div>

                <footer className='ac-modal__foot'>
                    <button type='button' className='ac-btn' onClick={onClose} disabled={is_running}>
                        Close
                    </button>
                    {is_running && (
                        <button
                            type='button'
                            className='ac-btn'
                            onClick={() => {
                                stop_ref.current = true;
                                setStatusText('Stopping after the current contract settles...');
                            }}
                        >
                            Stop after current contract
                        </button>
                    )}
                    <button
                        type='button'
                        className='ac-btn ac-btn--trade'
                        onClick={execute}
                        disabled={
                            is_running ||
                            !validation.ok ||
                            !is_authenticated ||
                            !session.is_connected ||
                            (is_real && !real_confirmed) ||
                            signal.status !== 'active' ||
                            signal.expires_at <= Date.now()
                        }
                        title={
                            !is_authenticated
                                ? 'Log in to a Deriv account to trade'
                                : validation.ok === false
                                  ? validation.errors[0]
                                  : is_real && !real_confirmed
                                    ? 'Authorize REAL-money trading first'
                                    : 'Send the Deriv trade request'
                        }
                    >
                        {!is_authenticated
                            ? 'CONNECT ACCOUNT TO TRADE'
                            : is_running
                              ? 'TRADING…'
                              : `TRADE ON ${is_demo ? 'DEMO' : 'REAL'} ACCOUNT`}
                    </button>
                </footer>
            </section>
        </div>
    );
};

export default SignalTradeModal;
