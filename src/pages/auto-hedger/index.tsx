import React from 'react';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { playUiSound } from '@/utils/trade-sounds';
import { localize } from '@deriv-com/translations';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import { fetchSymbolOffers, HedgerEngine, THedgerCard, THedgerSnapshot } from './hedger-engine';
import {
    availablePairs,
    currentPair,
    DURATION_UNITS,
    effectiveStakes,
    formatDecimal,
    formatMoney,
    loadSettings,
    PAIRS,
    parsePositive,
    RECOVERY_MODES,
    saveSettings,
    TDurationUnit,
    THedgerMode,
    TOffer,
    TPairId,
    TRecoveryMode,
    TSettings,
    TUnmatchedPolicy,
    validateSettings,
} from './hedger-model';
import './auto-hedger.scss';

const SESSIONS_KEY = 'davies-auto-hedger-sessions';

const readSessions = (): number => {
    try {
        return Math.max(0, Math.trunc(Number(window.localStorage.getItem(SESSIONS_KEY)) || 0));
    } catch {
        return 0;
    }
};

const writeSessions = (value: number): void => {
    try {
        window.localStorage.setItem(SESSIONS_KEY, String(value));
    } catch {
        // The count still lasts for this session.
    }
};

const statusClass = (status: THedgerCard['status']): string => {
    if (status === 'won') return 'is-win';
    if (status === 'lost') return 'is-loss';
    if (status === 'open' || status === 'buying' || status === 'preparing') return 'is-live';
    if (status === 'error' || status === 'unfilled') return 'is-error';
    return '';
};

const ContractCard = ({ card, currency }: { card: THedgerCard; currency: string }) => (
    <article className={`hedger-card ${statusClass(card.status)}`} aria-label={`Contract ${card.side}`}>
        <header className='hedger-card__head'>
            <div>
                <span className='hedger-card__tag'>CONTRACT {card.side}</span>
                <h3>
                    {card.label} <small>{card.contract_type}</small>
                </h3>
            </div>
            <span className={`hedger-pill hedger-pill--${card.status}`}>{card.status.toUpperCase()}</span>
        </header>
        <dl className='hedger-card__rows'>
            <div>
                <dt>Market</dt>
                <dd>{card.symbol || '—'}</dd>
            </div>
            <div>
                <dt>Stake</dt>
                <dd>{card.stake > 0 ? formatMoney(card.stake, currency) : '—'}</dd>
            </div>
            <div>
                <dt>Contract ID</dt>
                <dd>{card.contract_id ?? '—'}</dd>
            </div>
            <div>
                <dt>Entry spot</dt>
                <dd>{formatDecimal(card.entry_spot)}</dd>
            </div>
            <div>
                <dt>Current spot</dt>
                <dd>{formatDecimal(card.current_spot)}</dd>
            </div>
            <div>
                <dt>Exit spot</dt>
                <dd>{formatDecimal(card.exit_spot)}</dd>
            </div>
            <div>
                <dt>Potential payout</dt>
                <dd>{card.payout > 0 ? formatMoney(card.payout, currency) : '—'}</dd>
            </div>
            <div>
                <dt>Profit / loss</dt>
                <dd className={card.profit !== null ? (card.profit >= 0 ? 'is-positive' : 'is-negative') : ''}>
                    {card.profit !== null ? formatMoney(card.profit, currency) : '—'}
                </dd>
            </div>
        </dl>
        {card.error && <p className='hedger-card__error'>{card.error}</p>}
    </article>
);

const AutoHedger = () => {
    const session = useTradingSession();
    const store = useStore();
    const is_virtual = Boolean(store?.client?.is_virtual);
    const { markets, is_connected, is_logged_in, balance, currency, loginid } = session;
    const session_ref = React.useRef<ReturnType<typeof useTradingSession> | null>(null);
    session_ref.current = session;

    const [settings, setSettings] = React.useState<TSettings>(loadSettings);
    const [offers, setOffers] = React.useState<TOffer[]>([]);
    const [offers_loading, setOffersLoading] = React.useState(false);
    const [snapshot, setSnapshot] = React.useState<THedgerSnapshot | null>(null);
    const [sessions_count, setSessionsCount] = React.useState(readSessions);
    const [action_error, setActionError] = React.useState<string | null>(null);
    const engine_ref = React.useRef<HedgerEngine | null>(null);

    const patch = React.useCallback((next: Partial<TSettings>) => {
        setSettings(previous => ({ ...previous, ...next }));
        setActionError(null);
    }, []);

    React.useEffect(() => {
        saveSettings(settings);
    }, [settings]);

    // Pick an open market on first load, or when the old symbol is gone.
    React.useEffect(() => {
        if (!markets.length) return;
        if (settings.symbol && markets.some(item => item.symbol === settings.symbol)) return;
        const preferred = markets.find(item => item.is_open) ?? markets[0];
        if (preferred) setSettings(previous => ({ ...previous, symbol: preferred.symbol }));
    }, [markets, settings.symbol]);

    // Ask Deriv which contracts this market really offers for the pair.
    React.useEffect(() => {
        if (!settings.symbol || !is_connected) {
            setOffers([]);
            return;
        }
        let cancelled = false;
        setOffersLoading(true);
        fetchSymbolOffers(settings.symbol).then(list => {
            if (cancelled) return;
            setOffers(list);
            setOffersLoading(false);
        });
        return () => {
            cancelled = true;
        };
    }, [settings.symbol, is_connected]);

    const pairs = React.useMemo(() => {
        const available = availablePairs(offers);
        return available.length ? available : PAIRS;
    }, [offers]);

    // If the chosen pair is not offered here, move to one that is.
    React.useEffect(() => {
        if (!offers.length) return;
        const available = availablePairs(offers);
        if (available.length && !available.some(pair => pair.id === settings.pair_id)) {
            setSettings(previous => ({ ...previous, pair_id: available[0].id }));
        }
    }, [offers, settings.pair_id]);

    const pair = currentPair(settings);
    const stakes = effectiveStakes(settings);
    const ctx = { is_connected, is_logged_in, balance, is_virtual, offers };
    const errors = validateSettings(settings, ctx);
    const is_running = snapshot?.phase === 'running' || snapshot?.phase === 'paused' || snapshot?.phase === 'stopping';
    const active_currency = snapshot?.account.currency || currency;
    const total_exposure = (Number.isFinite(stakes.stake_a) ? stakes.stake_a : 0) + (Number.isFinite(stakes.stake_b) ? stakes.stake_b : 0);

    const makeAccount = () => ({
        loginid,
        currency,
        is_virtual,
        getBalance: () => {
            const live = Number((api_base.account_info as { balance?: number } | undefined)?.balance);
            return Number.isFinite(live) ? live : Number(session_ref.current?.balance) || 0;
        },
    });

    const play = (kind: string) => {
        if (!settings.sound) return;
        if (kind === 'start' || kind === 'win' || kind === 'settle' || kind === 'stop' || kind === 'loss' || kind === 'error') {
            playUiSound();
        }
    };

    const makeEngine = () =>
        new HedgerEngine(settings, makeAccount(), {
            onUpdate: next => setSnapshot(next),
            onSound: play,
            onNotification: (title, body) => {
                if (!settings.notifications) return;
                try {
                    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                        new Notification(title, { body });
                    }
                } catch {
                    // The in-page log still shows the message.
                }
            },
        });

    const handlePreview = async () => {
        if (errors.length) {
            setActionError(errors[0]);
            return;
        }
        setActionError(null);
        const engine = makeEngine();
        engine_ref.current?.dispose();
        engine_ref.current = engine;
        await engine.previewPair();
    };

    const handleStart = async () => {
        if (errors.length) {
            setActionError(errors[0]);
            return;
        }
        setActionError(null);
        engine_ref.current?.dispose();
        const engine = makeEngine();
        engine_ref.current = engine;
        const next_count = sessions_count + 1;
        setSessionsCount(next_count);
        writeSessions(next_count);
        await engine.start();
    };

    React.useEffect(
        () => () => {
            engine_ref.current?.dispose();
            engine_ref.current = null;
        },
        []
    );

    const requestNotifications = async () => {
        const next = !settings.notifications;
        if (next) {
            try {
                if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
                    await Notification.requestPermission();
                }
            } catch {
                // Permission can be blocked by the browser.
            }
        }
        patch({ notifications: next });
    };

    const pre_trade = snapshot?.pre_trade ?? null;
    const stats = snapshot?.stats;
    const telemetry = snapshot?.telemetry;

    return (
        <section className='auto-hedger' aria-label={localize('Auto Hedger')}>
            <header className='auto-hedger__hero'>
                <div>
                    <span className='auto-hedger__eyebrow'>DERIV AUTOMATED HEDGING SYSTEM</span>
                    <h1>
                        AUTO <span>HEDGER</span>
                    </h1>
                    <p>
                        Buys two opposing contracts on the same market, as close together as the Deriv API allows. Both
                        contracts use the same symbol, stake basis and duration. Each contract is tracked by its own
                        contract ID. A hedge is not risk-free: both sides can lose, and the entry spot or fill time can
                        differ.
                    </p>
                </div>
                <div className='auto-hedger__account'>
                    <div className='auto-hedger__account-row'>
                        <span className={`auto-hedger__dot ${is_connected ? 'is-live' : ''}`} />
                        <span>{is_connected ? 'Connected' : 'Not connected'}</span>
                        <span className='auto-hedger__sep'>·</span>
                        <span>{is_logged_in ? loginid : 'Signed out'}</span>
                        <span className={`auto-hedger__badge ${is_virtual ? 'is-demo' : 'is-real'}`}>
                            {is_virtual ? 'DEMO' : 'REAL'}
                        </span>
                    </div>
                    <div className='auto-hedger__balance'>
                        <span>Deriv balance</span>
                        <strong>{formatMoney(balance, currency)}</strong>
                    </div>
                    <div className='auto-hedger__account-meta'>
                        <span>Currency: {currency}</span>
                        <span>Hedging sessions: {sessions_count}</span>
                        <span>Socket: {telemetry?.ws_status ?? 'idle'}</span>
                    </div>
                </div>
            </header>

            <div className='auto-hedger__layout'>
                <aside className='auto-hedger__config'>
                    <div className='auto-hedger__panel-head'>
                        <h2>Trading configuration</h2>
                        <span className='auto-hedger__hint'>All values stay on this device.</span>
                    </div>

                    <div className='auto-hedger__fields'>
                        <label className='auto-hedger__field'>
                            <span>Market</span>
                            <select
                                value={settings.symbol}
                                disabled={is_running}
                                onChange={event => patch({ symbol: event.target.value })}
                            >
                                {!markets.length && <option value=''>Loading markets…</option>}
                                {markets.map(market => (
                                    <option key={market.symbol} value={market.symbol}>
                                        {market.name} ({market.symbol})
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className='auto-hedger__field'>
                            <span>Contract pair</span>
                            <select
                                value={settings.pair_id}
                                disabled={is_running}
                                onChange={event => patch({ pair_id: event.target.value as TPairId })}
                            >
                                {pairs.map(item => (
                                    <option key={item.id} value={item.id}>
                                        {item.label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <p className='auto-hedger__pair-note'>{pair.note}</p>

                        <div className='auto-hedger__row'>
                            <label className='auto-hedger__field'>
                                <span>Contract A</span>
                                <input value={`${pair.a.label} (${pair.a.contract_type})`} readOnly />
                            </label>
                            <label className='auto-hedger__field'>
                                <span>Contract B</span>
                                <input value={`${pair.b.label} (${pair.b.contract_type})`} readOnly />
                            </label>
                        </div>

                        <div className='auto-hedger__row'>
                            <label className='auto-hedger__field'>
                                <span>Stake A ({currency})</span>
                                <input
                                    type='number'
                                    min='0'
                                    step='0.01'
                                    value={settings.stake_a}
                                    disabled={is_running}
                                    onChange={event => patch({ stake_a: event.target.value })}
                                />
                            </label>
                            <label className='auto-hedger__field'>
                                <span>Stake B ({currency})</span>
                                <input
                                    type='number'
                                    min='0'
                                    step='0.01'
                                    value={settings.equal_stake ? settings.stake_a : settings.stake_b}
                                    disabled={is_running || settings.equal_stake}
                                    onChange={event => patch({ stake_b: event.target.value })}
                                />
                            </label>
                        </div>

                        <label className='auto-hedger__check'>
                            <input
                                type='checkbox'
                                checked={settings.equal_stake}
                                disabled={is_running}
                                onChange={event => patch({ equal_stake: event.target.checked })}
                            />
                            <span>Equal stake mode (both sides use stake A)</span>
                        </label>

                        <div className='auto-hedger__row'>
                            <label className='auto-hedger__field'>
                                <span>Contract duration</span>
                                <input
                                    type='number'
                                    min='1'
                                    step='1'
                                    value={settings.duration}
                                    disabled={is_running}
                                    onChange={event => patch({ duration: event.target.value })}
                                />
                            </label>
                            <label className='auto-hedger__field'>
                                <span>Duration unit</span>
                                <select
                                    value={settings.duration_unit}
                                    disabled={is_running}
                                    onChange={event => patch({ duration_unit: event.target.value as TDurationUnit })}
                                >
                                    {DURATION_UNITS.map(unit => (
                                        <option key={unit.value} value={unit.value}>
                                            {unit.label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </div>

                        {(pair.a.needs_barrier || pair.b.needs_barrier) && (
                            <div className='auto-hedger__row'>
                                <label className='auto-hedger__field'>
                                    <span>Barrier A</span>
                                    <input
                                        placeholder='e.g. +0.10'
                                        value={settings.barrier_a}
                                        disabled={is_running}
                                        onChange={event => patch({ barrier_a: event.target.value })}
                                    />
                                </label>
                                <label className='auto-hedger__field'>
                                    <span>Barrier B</span>
                                    <input
                                        placeholder='e.g. -0.10'
                                        value={settings.barrier_b}
                                        disabled={is_running}
                                        onChange={event => patch({ barrier_b: event.target.value })}
                                    />
                                </label>
                            </div>
                        )}

                        {(pair.a.needs_prediction || pair.b.needs_prediction) && (
                            <label className='auto-hedger__field'>
                                <span>Prediction digit (0 to 9)</span>
                                <input
                                    type='number'
                                    min='0'
                                    max='9'
                                    step='1'
                                    value={settings.prediction}
                                    disabled={is_running}
                                    onChange={event => patch({ prediction: event.target.value })}
                                />
                            </label>
                        )}

                        <div className='auto-hedger__row'>
                            <label className='auto-hedger__field'>
                                <span>Number of cycles</span>
                                <input
                                    type='number'
                                    min='1'
                                    step='1'
                                    value={settings.cycles}
                                    disabled={is_running}
                                    onChange={event => patch({ cycles: event.target.value })}
                                />
                            </label>
                            <label className='auto-hedger__field'>
                                <span>Trading mode</span>
                                <select
                                    value={settings.trading_mode}
                                    disabled={is_running}
                                    onChange={event => patch({ trading_mode: event.target.value as THedgerMode })}
                                >
                                    <option value='auto'>Active account</option>
                                    <option value='demo'>Demo account only</option>
                                    <option value='real'>Real account only</option>
                                </select>
                            </label>
                        </div>

                        <details className='auto-hedger__advanced' open>
                            <summary>Risk controls and recovery</summary>
                            <div className='auto-hedger__row'>
                                <label className='auto-hedger__field'>
                                    <span>Take profit ({currency})</span>
                                    <input
                                        type='number'
                                        min='0'
                                        step='0.01'
                                        value={settings.take_profit}
                                        disabled={is_running}
                                        onChange={event => patch({ take_profit: event.target.value })}
                                    />
                                </label>
                                <label className='auto-hedger__field'>
                                    <span>Stop loss ({currency})</span>
                                    <input
                                        type='number'
                                        min='0'
                                        step='0.01'
                                        value={settings.stop_loss}
                                        disabled={is_running}
                                        onChange={event => patch({ stop_loss: event.target.value })}
                                    />
                                </label>
                            </div>
                            <div className='auto-hedger__row'>
                                <label className='auto-hedger__field'>
                                    <span>Max total exposure ({currency})</span>
                                    <input
                                        type='number'
                                        min='0'
                                        step='0.01'
                                        value={settings.max_exposure}
                                        disabled={is_running}
                                        onChange={event => patch({ max_exposure: event.target.value })}
                                    />
                                </label>
                                <label className='auto-hedger__field'>
                                    <span>Max daily loss ({currency})</span>
                                    <input
                                        type='number'
                                        min='0'
                                        step='0.01'
                                        value={settings.max_daily_loss}
                                        disabled={is_running}
                                        onChange={event => patch({ max_daily_loss: event.target.value })}
                                    />
                                </label>
                            </div>
                            <label className='auto-hedger__field'>
                                <span>Recovery strategy</span>
                                <select
                                    value={settings.recovery_mode}
                                    disabled={is_running}
                                    onChange={event => patch({ recovery_mode: event.target.value as TRecoveryMode })}
                                >
                                    {RECOVERY_MODES.map(mode => (
                                        <option key={mode.value} value={mode.value}>
                                            {mode.label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <p className='auto-hedger__pair-note'>
                                {RECOVERY_MODES.find(mode => mode.value === settings.recovery_mode)?.description}
                            </p>

                            {(settings.recovery_mode === 'martingale' || settings.recovery_mode === 'combined') && (
                                <div className='auto-hedger__row'>
                                    <label className='auto-hedger__field'>
                                        <span>Multiplier</span>
                                        <input
                                            type='number'
                                            min='1'
                                            step='0.1'
                                            value={settings.martingale_multiplier}
                                            disabled={is_running}
                                            onChange={event => patch({ martingale_multiplier: event.target.value })}
                                        />
                                    </label>
                                    <label className='auto-hedger__field'>
                                        <span>Maximum steps</span>
                                        <input
                                            type='number'
                                            min='0'
                                            step='1'
                                            value={settings.max_martingale_steps}
                                            disabled={is_running}
                                            onChange={event => patch({ max_martingale_steps: event.target.value })}
                                        />
                                    </label>
                                </div>
                            )}

                            {settings.recovery_mode === 'independent' && (
                                <>
                                    <div className='auto-hedger__row'>
                                        <label className='auto-hedger__field'>
                                            <span>Contract A multiplier</span>
                                            <input
                                                type='number'
                                                min='1'
                                                step='0.1'
                                                value={settings.martingale_multiplier_a}
                                                disabled={is_running}
                                                onChange={event => patch({ martingale_multiplier_a: event.target.value })}
                                            />
                                        </label>
                                        <label className='auto-hedger__field'>
                                            <span>Contract A max steps</span>
                                            <input
                                                type='number'
                                                min='0'
                                                step='1'
                                                value={settings.max_steps_a}
                                                disabled={is_running}
                                                onChange={event => patch({ max_steps_a: event.target.value })}
                                            />
                                        </label>
                                    </div>
                                    <div className='auto-hedger__row'>
                                        <label className='auto-hedger__field'>
                                            <span>Contract B multiplier</span>
                                            <input
                                                type='number'
                                                min='1'
                                                step='0.1'
                                                value={settings.martingale_multiplier_b}
                                                disabled={is_running}
                                                onChange={event => patch({ martingale_multiplier_b: event.target.value })}
                                            />
                                        </label>
                                        <label className='auto-hedger__field'>
                                            <span>Contract B max steps</span>
                                            <input
                                                type='number'
                                                min='0'
                                                step='1'
                                                value={settings.max_steps_b}
                                                disabled={is_running}
                                                onChange={event => patch({ max_steps_b: event.target.value })}
                                            />
                                        </label>
                                    </div>
                                </>
                            )}

                            <div className='auto-hedger__row'>
                                <label className='auto-hedger__field'>
                                    <span>Execution timeout (ms)</span>
                                    <input
                                        type='number'
                                        min='2000'
                                        max='60000'
                                        step='500'
                                        value={settings.execution_timeout_ms}
                                        disabled={is_running}
                                        onChange={event => patch({ execution_timeout_ms: event.target.value })}
                                    />
                                </label>
                                <label className='auto-hedger__field'>
                                    <span>If one side fails</span>
                                    <select
                                        value={settings.unmatched_policy}
                                        disabled={is_running}
                                        onChange={event => patch({ unmatched_policy: event.target.value as TUnmatchedPolicy })}
                                    >
                                        <option value='stop'>Stop and monitor the open side</option>
                                        <option value='retry'>Retry the missing side once</option>
                                    </select>
                                </label>
                            </div>

                            <div className='auto-hedger__checks'>
                                <label className='auto-hedger__check'>
                                    <input
                                        type='checkbox'
                                        checked={settings.sound}
                                        onChange={event => patch({ sound: event.target.checked })}
                                    />
                                    <span>Sound notifications</span>
                                </label>
                                <label className='auto-hedger__check'>
                                    <input
                                        type='checkbox'
                                        checked={settings.notifications}
                                        onChange={requestNotifications}
                                    />
                                    <span>Desktop notifications</span>
                                </label>
                            </div>
                        </details>
                    </div>

                    <div className='auto-hedger__validation' role='status'>
                        {offers_loading && <p>Checking the contracts this market offers…</p>}
                        {!offers_loading && errors.length > 0 ? (
                            <ul>
                                {errors.map(error => (
                                    <li key={error}>{error}</li>
                                ))}
                            </ul>
                        ) : (
                            <p className='is-ok'>Settings are valid. Pair cost: {formatMoney(total_exposure, currency)}.</p>
                        )}
                    </div>
                </aside>

                <main className='auto-hedger__main'>
                    <div className='auto-hedger__controls'>
                        <button
                            type='button'
                            className='hedger-btn hedger-btn--start'
                            disabled={is_running || errors.length > 0}
                            onClick={handleStart}
                        >
                            START HEDGING BOT
                        </button>
                        <button
                            type='button'
                            className='hedger-btn'
                            disabled={is_running || errors.length > 0}
                            onClick={handlePreview}
                        >
                            Check pair quote
                        </button>
                        <button
                            type='button'
                            className='hedger-btn'
                            disabled={snapshot?.phase !== 'running'}
                            onClick={() => engine_ref.current?.pause()}
                        >
                            PAUSE BOT
                        </button>
                        <button
                            type='button'
                            className='hedger-btn'
                            disabled={snapshot?.phase !== 'paused'}
                            onClick={() => engine_ref.current?.resume()}
                        >
                            RESUME BOT
                        </button>
                        <button
                            type='button'
                            className='hedger-btn hedger-btn--stop'
                            disabled={!is_running}
                            onClick={() => engine_ref.current?.stop()}
                        >
                            STOP BOT
                        </button>
                        <button
                            type='button'
                            className='hedger-btn'
                            disabled={!snapshot?.active_contracts}
                            onClick={() => engine_ref.current?.closeActiveContracts()}
                        >
                            CLOSE ACTIVE CONTRACTS
                        </button>
                        <button
                            type='button'
                            className='hedger-btn hedger-btn--danger'
                            disabled={!is_running}
                            onClick={() => engine_ref.current?.emergencyHalt()}
                        >
                            EMERGENCY HALT
                        </button>
                    </div>

                    {action_error && <div className='auto-hedger__alert is-error'>{action_error}</div>}

                    <div className={`auto-hedger__status ${snapshot?.phase ? `is-${snapshot.phase}` : ''}`}>
                        <span className='auto-hedger__status-dot' />
                        <strong>{snapshot?.status_text ?? 'Ready'}</strong>
                        {snapshot?.reason && <span>{snapshot.reason}</span>}
                    </div>

                    <div className='auto-hedger__stats'>
                        <div className='hedger-stat'>
                            <span>Total paired trades</span>
                            <strong>{stats?.paired_trades ?? 0}</strong>
                        </div>
                        <div className='hedger-stat is-win'>
                            <span>Winning pairs</span>
                            <strong>{stats?.winning_pairs ?? 0}</strong>
                        </div>
                        <div className='hedger-stat is-loss'>
                            <span>Losing pairs</span>
                            <strong>{stats?.losing_pairs ?? 0}</strong>
                        </div>
                        <div className='hedger-stat'>
                            <span>Winning contracts</span>
                            <strong>{stats?.winning_contracts ?? 0}</strong>
                        </div>
                        <div className='hedger-stat'>
                            <span>Losing contracts</span>
                            <strong>{stats?.losing_contracts ?? 0}</strong>
                        </div>
                        <div className={`hedger-stat ${(stats?.session_pnl ?? 0) >= 0 ? 'is-win' : 'is-loss'}`}>
                            <span>Session P/L</span>
                            <strong>{formatMoney(stats?.session_pnl ?? 0, active_currency)}</strong>
                        </div>
                        <div className={`hedger-stat ${(snapshot?.account.balance ?? balance) >= 0 ? '' : 'is-loss'}`}>
                            <span>Active contracts</span>
                            <strong>{snapshot?.active_contracts ?? 0}</strong>
                        </div>
                        <div className='hedger-stat'>
                            <span>Daily realised P/L</span>
                            <strong>{formatMoney(stats?.daily_pnl ?? 0, active_currency)}</strong>
                        </div>
                    </div>

                    <div className='auto-hedger__monitor'>
                        <ContractCard
                            card={
                                snapshot?.cards.a ?? {
                                    side: 'A',
                                    label: pair.a.label,
                                    contract_type: pair.a.contract_type,
                                    symbol: settings.symbol,
                                    stake: 0,
                                    entry_spot: null,
                                    current_spot: null,
                                    exit_spot: null,
                                    status: 'idle',
                                    payout: 0,
                                    profit: null,
                                    contract_id: null,
                                    error: null,
                                }
                            }
                            currency={active_currency}
                        />
                        <ContractCard
                            card={
                                snapshot?.cards.b ?? {
                                    side: 'B',
                                    label: pair.b.label,
                                    contract_type: pair.b.contract_type,
                                    symbol: settings.symbol,
                                    stake: 0,
                                    entry_spot: null,
                                    current_spot: null,
                                    exit_spot: null,
                                    status: 'idle',
                                    payout: 0,
                                    profit: null,
                                    contract_id: null,
                                    error: null,
                                }
                            }
                            currency={active_currency}
                        />
                    </div>

                    <div className='auto-hedger__split'>
                        <section className='auto-hedger__panel'>
                            <h2>Pre-trade comparison</h2>
                            {pre_trade ? (
                                <>
                                    <dl className='hedger-kv'>
                                        <div>
                                            <dt>Combined cost</dt>
                                            <dd>{formatMoney(pre_trade.total_cost, active_currency)}</dd>
                                        </div>
                                        <div>
                                            <dt>Contract A payout</dt>
                                            <dd>{formatMoney(pre_trade.payout_a, active_currency)}</dd>
                                        </div>
                                        <div>
                                            <dt>Contract B payout</dt>
                                            <dd>{formatMoney(pre_trade.payout_b, active_currency)}</dd>
                                        </div>
                                        <div>
                                            <dt>Combined payout</dt>
                                            <dd>{formatMoney(pre_trade.combined_payout, active_currency)}</dd>
                                        </div>
                                    </dl>
                                    <ul className='hedger-outcomes'>
                                        <li>
                                            <span>{pair.a.label} wins, {pair.b.label} loses</span>
                                            <strong className={pre_trade.a_wins >= 0 ? 'is-positive' : 'is-negative'}>
                                                {formatMoney(pre_trade.a_wins, active_currency)}
                                            </strong>
                                        </li>
                                        <li>
                                            <span>{pair.b.label} wins, {pair.a.label} loses</span>
                                            <strong className={pre_trade.b_wins >= 0 ? 'is-positive' : 'is-negative'}>
                                                {formatMoney(pre_trade.b_wins, active_currency)}
                                            </strong>
                                        </li>
                                        <li>
                                            <span>Both contracts win</span>
                                            <strong className={pre_trade.both_win >= 0 ? 'is-positive' : 'is-negative'}>
                                                {formatMoney(pre_trade.both_win, active_currency)}
                                            </strong>
                                        </li>
                                        <li>
                                            <span>Both contracts lose</span>
                                            <strong className='is-negative'>
                                                {formatMoney(pre_trade.both_lose, active_currency)}
                                            </strong>
                                        </li>
                                    </ul>
                                </>
                            ) : (
                                <p className='auto-hedger__muted'>
                                    Press “Check pair quote” or START. The combined result comes from real Deriv quotes.
                                </p>
                            )}
                            <p className='auto-hedger__warning'>
                                This is not guaranteed profit and not risk-free. If both contracts lose, the loss is the
                                sum of both stakes. A winning side may not cover the losing side.
                            </p>
                            {snapshot?.preview_error && <p className='auto-hedger__alert is-error'>{snapshot.preview_error}</p>}
                        </section>

                        <section className='auto-hedger__panel'>
                            <h2>Recovery and limits</h2>
                            <dl className='hedger-kv'>
                                <div>
                                    <dt>Recovery status</dt>
                                    <dd>{snapshot?.recovery_status ?? 'Fixed stake'}</dd>
                                </div>
                                <div>
                                    <dt>Next stake A</dt>
                                    <dd>{formatMoney(snapshot?.next_stakes.a ?? stakes.stake_a, active_currency)}</dd>
                                </div>
                                <div>
                                    <dt>Next stake B</dt>
                                    <dd>{formatMoney(snapshot?.next_stakes.b ?? stakes.stake_b, active_currency)}</dd>
                                </div>
                                <div>
                                    <dt>Cycles</dt>
                                    <dd>
                                        {stats?.cycles_completed ?? 0} / {stats?.cycles_total ?? settings.cycles}
                                    </dd>
                                </div>
                                <div>
                                    <dt>Take profit</dt>
                                    <dd>{formatMoney(parsePositive(settings.take_profit) || 0, active_currency)}</dd>
                                </div>
                                <div>
                                    <dt>Stop loss</dt>
                                    <dd>{formatMoney(parsePositive(settings.stop_loss) || 0, active_currency)}</dd>
                                </div>
                            </dl>
                        </section>
                    </div>

                    <section className='auto-hedger__panel'>
                        <h2>Performance monitor</h2>
                        <div className='hedger-telemetry'>
                            <div>
                                <span>WebSocket</span>
                                <strong>{telemetry?.ws_status ?? 'idle'}</strong>
                            </div>
                            <div>
                                <span>Tick processing</span>
                                <strong>{telemetry?.tick_latency_ms ?? '—'} ms</strong>
                            </div>
                            <div>
                                <span>Proposal response</span>
                                <strong>{telemetry?.proposal_ms ?? '—'} ms</strong>
                            </div>
                            <div>
                                <span>Purchase confirmation</span>
                                <strong>{telemetry?.buy_ack_ms ?? '—'} ms</strong>
                            </div>
                            <div>
                                <span>Tick to purchase</span>
                                <strong>{telemetry?.total_ms ?? '—'} ms</strong>
                            </div>
                            <div>
                                <span>Bot start to live feed</span>
                                <strong>{telemetry?.init_ms ?? '—'} ms</strong>
                            </div>
                            <div>
                                <span>API errors</span>
                                <strong>{telemetry?.api_errors ?? 0}</strong>
                            </div>
                            <div>
                                <span>Reconnects</span>
                                <strong>{telemetry?.reconnects ?? 0}</strong>
                            </div>
                            <div>
                                <span>Active subscriptions</span>
                                <strong>{telemetry?.active_subscriptions ?? 0}</strong>
                            </div>
                            <div>
                                <span>Last tick</span>
                                <strong>
                                    {telemetry?.last_tick_at
                                        ? new Date(telemetry.last_tick_at).toLocaleTimeString()
                                        : '—'}
                                </strong>
                            </div>
                            <div>
                                <span>Reference tick epoch</span>
                                <strong>{snapshot?.reference_tick_epoch ?? '—'}</strong>
                            </div>
                            <div>
                                <span>Live spot</span>
                                <strong>{formatDecimal(snapshot?.current_spot)}</strong>
                            </div>
                        </div>
                        <p className='auto-hedger__muted'>
                            Tick processing is the local time from tick receipt to the evaluation start. Proposal and
                            purchase times are round trips to Deriv. They do not include network delay before the tick
                            reaches this browser.
                        </p>
                    </section>

                    <section className='auto-hedger__panel'>
                        <h2>Pair trade history</h2>
                        {snapshot?.history.length ? (
                            <div className='hedger-table-wrap'>
                                <table className='hedger-table'>
                                    <thead>
                                        <tr>
                                            <th>#</th>
                                            <th>Time</th>
                                            <th>Pair</th>
                                            <th>Stakes</th>
                                            <th>Payouts</th>
                                            <th>P/L A</th>
                                            <th>P/L B</th>
                                            <th>Combined P/L</th>
                                            <th>Outcome</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {snapshot.history.map(row => (
                                            <tr key={row.id}>
                                                <td>{row.cycle}</td>
                                                <td>{new Date(row.at).toLocaleTimeString()}</td>
                                                <td>{row.pair_label}</td>
                                                <td>
                                                    {row.stake_a} / {row.stake_b}
                                                </td>
                                                <td>
                                                    {row.payout_a} / {row.payout_b}
                                                </td>
                                                <td className={row.pnl_a >= 0 ? 'is-positive' : 'is-negative'}>{row.pnl_a}</td>
                                                <td className={row.pnl_b >= 0 ? 'is-positive' : 'is-negative'}>{row.pnl_b}</td>
                                                <td className={row.pnl >= 0 ? 'is-positive' : 'is-negative'}>{row.pnl}</td>
                                                <td>{row.outcome}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        ) : (
                            <p className='auto-hedger__muted'>No settled pairs yet. Results appear from real settlements only.</p>
                        )}
                    </section>

                    <section className='auto-hedger__panel'>
                        <h2>Transaction log</h2>
                        {snapshot?.log.length ? (
                            <ul className='hedger-log'>
                                {snapshot.log.map(entry => (
                                    <li key={entry.id} className={`is-${entry.level}`}>
                                        <time>{new Date(entry.at).toLocaleTimeString()}</time>
                                        <span>{entry.text}</span>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className='auto-hedger__muted'>The log is empty.</p>
                        )}
                    </section>
                </main>
            </div>
        </section>
    );
};

export default AutoHedger;
