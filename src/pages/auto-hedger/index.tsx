import React from 'react';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { playUiSound } from '@/utils/trade-sounds';
import { localize } from '@deriv-com/translations';
import { notifyTakeProfit } from '@/components/trade-celebration';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import { fetchContractCatalog, HedgerEngine, THedgerCard, THedgerSnapshot } from './hedger-engine';
import {
    CYCLE_DELAYS,
    defaultBarrierFor,
    DURATION_UNITS,
    optionDurationFit,
    effectiveDurations,
    effectiveStakes,
    EXECUTION_MODES,
    formatDecimal,
    formatDuration,
    formatMoney,
    getPair,
    loadSettings,
    parsePositive,
    parseWhole,
    RECOVERY_MODES,
    resolveOptionId,
    saveSettings,
    TContractOption,
    TDurationUnit,
    TExecutionMode,
    THedgerMode,
    TOutcomeKey,
    TRecoveryMode,
    TSettings,
    TUnmatchedPolicy,
    unavailableReferenceContracts,
    validatePairCompatibility,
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

const CARD_STATUS_LABEL: Record<THedgerCard['status'], string> = {
    idle: 'PENDING',
    preparing: 'PENDING',
    buying: 'PURCHASING',
    open: 'RUNNING',
    won: 'WON',
    lost: 'LOST',
    sold: 'SOLD',
    error: 'ERROR',
    unfilled: 'NOT FILLED',
};

const cardTone = (status: THedgerCard['status']): string => {
    if (status === 'won') return 'is-win';
    if (status === 'lost') return 'is-loss';
    if (status === 'sold') return 'is-sold';
    if (status === 'open' || status === 'buying' || status === 'preparing') return 'is-live';
    if (status === 'error' || status === 'unfilled') return 'is-error';
    return 'is-idle';
};

const formatTime = (value: number | null | undefined): string => {
    if (!value) return '—';
    try {
        return new Date(value).toLocaleTimeString();
    } catch {
        return '—';
    }
};

const ContractCard = ({ card, currency }: { card: THedgerCard; currency: string }) => (
    <article className={`hx-contract ${cardTone(card.status)}`} aria-label={`Contract ${card.side}`}>
        <header className='hx-contract__head'>
            <div className='hx-contract__name'>
                <span className='hx-tag'>CONTRACT {card.side}</span>
                <h3>
                    {card.label} <small>{card.contract_type}</small>
                </h3>
            </div>
            <span className={`hx-pill ${cardTone(card.status)}`}>{CARD_STATUS_LABEL[card.status]}</span>
        </header>
        <dl className='hx-contract__rows'>
            <div>
                <dt>Contract ID</dt>
                <dd>{card.contract_id ?? '—'}</dd>
            </div>
            <div>
                <dt>Market</dt>
                <dd>{card.symbol || '—'}</dd>
            </div>
            <div>
                <dt>Stake</dt>
                <dd>{card.stake > 0 ? formatMoney(card.stake, currency) : '—'}</dd>
            </div>
            <div>
                <dt>Potential payout</dt>
                <dd>{card.payout > 0 ? formatMoney(card.payout, currency) : '—'}</dd>
            </div>
            <div>
                <dt>Entry spot</dt>
                <dd>{formatDecimal(card.entry_spot)}</dd>
            </div>
            <div>
                <dt>Live spot</dt>
                <dd>{formatDecimal(card.current_spot)}</dd>
            </div>
            <div>
                <dt>Exit spot</dt>
                <dd>{formatDecimal(card.exit_spot)}</dd>
            </div>
            <div>
                <dt>Profit / loss</dt>
                <dd className={card.profit !== null ? (card.profit >= 0 ? 'is-positive' : 'is-negative') : ''}>
                    {card.profit !== null ? formatMoney(card.profit, currency) : '—'}
                </dd>
            </div>
            <div>
                <dt>Executed</dt>
                <dd>{formatTime(card.executed_at)}</dd>
            </div>
            <div>
                <dt>Settled</dt>
                <dd>{formatTime(card.settled_at)}</dd>
            </div>
        </dl>
        {card.error && <p className='hx-contract__error'>{card.error}</p>}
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
    const [catalog, setCatalog] = React.useState<TContractOption[]>([]);
    const [catalog_loading, setCatalogLoading] = React.useState(false);
    const [snapshot, setSnapshot] = React.useState<THedgerSnapshot | null>(null);
    const [sessions_count, setSessionsCount] = React.useState(readSessions);
    const [notice, setNotice] = React.useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
    const [busy_action, setBusyAction] = React.useState<string | null>(null);
    const [loading_quote, setLoadingQuote] = React.useState(false);
    const [confirm_clear, setConfirmClear] = React.useState(false);
    const engine_ref = React.useRef<HedgerEngine | null>(null);
    const session_id_ref = React.useRef(`${loginid || 'hedger'}-${Date.now()}`);
    const lock_ref = React.useRef(false);

    const patch = React.useCallback((next: Partial<TSettings>) => {
        setSettings(previous => ({ ...previous, ...next }));
        setNotice(null);
    }, []);

    React.useEffect(() => {
        saveSettings(settings);
    }, [settings]);

    // Pick an open market on first load, or when the old symbol is gone.
    React.useEffect(() => {
        if (!markets?.length) return;
        if (settings.symbol && markets.some(item => item.symbol === settings.symbol)) return;
        const preferred = markets.find(item => item.is_open) ?? markets[0];
        if (preferred) setSettings(previous => ({ ...previous, symbol: preferred.symbol }));
    }, [markets, settings.symbol]);

    // Discover the contracts that Deriv really offers for this market.
    React.useEffect(() => {
        if (!settings.symbol || !is_connected) {
            setCatalog([]);
            setCatalogLoading(false);
            return;
        }
        let cancelled = false;
        setCatalogLoading(true);
        fetchContractCatalog(settings.symbol).then(list => {
            if (cancelled) return;
            setCatalog(list);
            setCatalogLoading(false);
        });
        return () => {
            cancelled = true;
        };
    }, [settings.symbol, is_connected]);

    // If a saved contract is not offered on this market, move to one that is.
    React.useEffect(() => {
        if (!catalog.length) return;
        setSettings(previous => {
            const resolved_a = resolveOptionId(previous.contract_a, catalog);
            const resolved_b = resolveOptionId(previous.contract_b, catalog);
            const has_a = catalog.some(option => option.id === resolved_a);
            const has_b = catalog.some(option => option.id === resolved_b);
            if (has_a && has_b) {
                if (resolved_a === previous.contract_a && resolved_b === previous.contract_b) return previous;
                return { ...previous, contract_a: resolved_a, contract_b: resolved_b };
            }
            const pick_a = !has_a ? catalog.find(option => option.id === 'CALL') ?? catalog[0] : null;
            const pick_b = !has_b
                ? catalog.find(option => option.id === 'PUT') ??
                  catalog.find(option => option.id !== (pick_a?.id ?? previous.contract_a)) ??
                  catalog[0]
                : null;
            const next: TSettings = {
                ...previous,
                contract_a: pick_a ? pick_a.id : resolved_a,
                contract_b: pick_b ? pick_b.id : resolved_b,
            };
            const option_a = catalog.find(option => option.id === next.contract_a);
            const option_b = catalog.find(option => option.id === next.contract_b);
            if (option_a?.param_kind === 'barrier' && !next.barrier_a.trim()) {
                next.barrier_a = defaultBarrierFor(option_a);
            }
            if (option_b?.param_kind === 'barrier' && !next.barrier_b.trim()) {
                next.barrier_b = defaultBarrierFor(option_b);
            }
            return { ...next, ...optionDurationFit(next, catalog) };
        });
    }, [catalog]);

    const pair = React.useMemo(() => getPair(settings, catalog), [settings, catalog]);
    const compatibility = React.useMemo(() => validatePairCompatibility(settings, catalog), [settings, catalog]);
    const side_a = pair.a;
    const side_b = pair.b;
    const unavailable = React.useMemo(() => unavailableReferenceContracts(catalog), [catalog]);
    const grouped_options = React.useMemo(() => {
        const groups = new Map<string, TContractOption[]>();
        for (const option of catalog) {
            const list = groups.get(option.category) ?? [];
            list.push(option);
            groups.set(option.category, list);
        }
        return Array.from(groups.entries()).map(([category, options]) => ({
            category,
            options: [...options].sort((x, y) => x.label.localeCompare(y.label)),
        }));
    }, [catalog]);

    const stakes = effectiveStakes(settings);
    const durations = effectiveDurations(settings);
    const ctx = { is_connected, is_logged_in, balance, is_virtual, catalog };
    const errors = validateSettings(settings, ctx);
    const is_running = snapshot?.phase === 'running' || snapshot?.phase === 'paused' || snapshot?.phase === 'stopping';
    const active_currency = snapshot?.account.currency || currency;
    const total_exposure =
        (Number.isFinite(stakes.stake_a) ? stakes.stake_a : 0) + (Number.isFinite(stakes.stake_b) ? stakes.stake_b : 0);
    const execution_mode = settings.execution_mode;
    const mode_info = EXECUTION_MODES.find(mode => mode.value === execution_mode) ?? EXECUTION_MODES[0];
    const max_cycles_value = execution_mode === 'once' ? 1 : execution_mode === 'continuous' ? 0 : maxCyclesSafe(settings);
    const stats = snapshot?.stats;
    const telemetry = snapshot?.telemetry;
    const pre_trade = snapshot?.pre_trade ?? null;
    const cycles_completed = stats?.cycles_completed ?? 0;
    const cycles_total = stats?.cycles_total ?? max_cycles_value;
    const cycles_remaining = stats ? stats.cycles_remaining : cycles_total > 0 ? cycles_total : null;
    const current_cycle = stats?.current_cycle ?? 0;

    function maxCyclesSafe(value: TSettings): number {
        const cycles = parseWhole(value.cycles);
        return Number.isFinite(cycles) ? cycles : 0;
    }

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
        if (
            kind === 'start' ||
            kind === 'win' ||
            kind === 'settle' ||
            kind === 'stop' ||
            kind === 'loss' ||
            kind === 'error' ||
            kind === 'take_profit'
        ) {
            playUiSound();
        }
    };

    const makeEngine = () =>
        new HedgerEngine(
            settings,
            makeAccount(),
            {
                onUpdate: next => setSnapshot(next),
                onSound: play,
                onTakeProfit: info => {
                    notifyTakeProfit({
                        profit: info.profit,
                        target: info.target,
                        currency: info.currency || session_ref.current?.currency || 'USD',
                        session_id: session_id_ref.current,
                        silent: true,
                    });
                },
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
            },
            catalog
        );

    const handlePreview = async () => {
        if (lock_ref.current) return;
        if (errors.length) {
            setNotice({ kind: 'error', text: errors[0] });
            return;
        }
        lock_ref.current = true;
        setLoadingQuote(true);
        setBusyAction('preview');
        setNotice(null);
        try {
            const engine = makeEngine();
            engine_ref.current?.dispose();
            engine_ref.current = engine;
            const math = await engine.previewPair();
            if (math) setNotice({ kind: 'ok', text: 'Live pair quote received from Deriv.' });
            else setNotice({ kind: 'error', text: 'Deriv did not return both quotes. Check the log.' });
        } catch (error) {
            setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Quote check failed.' });
        } finally {
            lock_ref.current = false;
            setLoadingQuote(false);
            setBusyAction(null);
        }
    };

    const handleStart = async () => {
        if (lock_ref.current) return;
        if (errors.length) {
            setNotice({ kind: 'error', text: errors[0] });
            return;
        }
        lock_ref.current = true;
        setBusyAction('start');
        setNotice(null);
        try {
            engine_ref.current?.dispose();
            session_id_ref.current = `${loginid || 'hedger'}-${Date.now()}`;
            const engine = makeEngine();
            engine_ref.current = engine;
            const next_count = sessions_count + 1;
            setSessionsCount(next_count);
            writeSessions(next_count);
            await engine.start();
            if (engine.isRunning()) {
                setNotice({
                    kind: 'ok',
                    text:
                        execution_mode === 'once'
                            ? 'Run once started. One paired cycle will run.'
                            : execution_mode === 'limited'
                              ? `Started. Maximum ${maxCyclesSafe(settings)} paired cycles.`
                              : 'Started. Continuous paired cycles are active until you stop.',
                });
            } else {
                setNotice({ kind: 'error', text: 'The bot did not start. Check the connection and the log.' });
            }
        } catch (error) {
            setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Start failed.' });
        } finally {
            lock_ref.current = false;
            setBusyAction(null);
        }
    };

    const handlePause = () => {
        engine_ref.current?.pause();
        setNotice({ kind: 'ok', text: 'Paused. Open contracts stay monitored.' });
    };

    const handleResume = () => {
        engine_ref.current?.resume();
        setNotice({ kind: 'ok', text: 'Resumed. The next tick will be evaluated.' });
    };

    const handleStop = () => {
        engine_ref.current?.stop();
        setNotice({ kind: 'ok', text: 'Stop requested. No new cycle will start.' });
    };

    const handleHalt = () => {
        engine_ref.current?.emergencyHalt();
        setNotice({ kind: 'error', text: 'Emergency halt active. No new purchase will be sent.' });
    };

    const handleClearHistory = (scope: 'session' | 'all') => {
        engine_ref.current?.clearHistory(scope);
        if (scope === 'all') {
            setSessionsCount(0);
            writeSessions(0);
            if (!engine_ref.current) {
                try {
                    window.localStorage.removeItem('davies-auto-hedger-daily-v1');
                } catch {
                    // Local storage can be blocked.
                }
            }
        }
        setConfirmClear(false);
        setNotice({
            kind: 'ok',
            text:
                scope === 'all'
                    ? 'All local page history cleared on this device. Active contracts stay monitored. Recovery steps are reset when no contract is open. Deriv account transactions were not deleted.'
                    : 'Session display cleared. Active contracts stay monitored. Recovery steps are reset when no contract is open. Deriv account transactions were not deleted.',
        });
    };

    const handleCloseActive = async () => {
        if (lock_ref.current) return;
        lock_ref.current = true;
        setBusyAction('close');
        try {
            await engine_ref.current?.closeActiveContracts();
            setNotice({ kind: 'ok', text: 'Close request sent for each open contract. Check the log for the result.' });
        } catch (error) {
            setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Close request failed.' });
        } finally {
            lock_ref.current = false;
            setBusyAction(null);
        }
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

    // Combined pair result from the two contract cards.
    const card_a = snapshot?.cards.a ?? null;
    const card_b = snapshot?.cards.b ?? null;
    const has_profit = card_a?.profit !== null && card_a?.profit !== undefined || card_b?.profit !== null && card_b?.profit !== undefined;
    const combined_live_pnl =
        has_profit ? (card_a?.profit ?? 0) + (card_b?.profit ?? 0) : null;
    const combined_stake =
        (card_a?.stake ?? 0) + (card_b?.stake ?? 0) > 0
            ? (card_a?.stake ?? 0) + (card_b?.stake ?? 0)
            : total_exposure;
    const combined_payout = (card_a?.payout ?? 0) + (card_b?.payout ?? 0);

    const pair_status_label = (() => {
        if (!snapshot) return 'Waiting to start';
        const sa = snapshot.cards.a.status;
        const sb = snapshot.cards.b.status;
        const settled = ['won', 'lost', 'sold'];
        if (settled.includes(sa) && settled.includes(sb)) {
            if (combined_live_pnl === null) return 'Settled';
            return combined_live_pnl > 0 ? 'Pair won' : combined_live_pnl < 0 ? 'Pair lost' : 'Break even';
        }
        if (sa === 'error' || sb === 'error') return 'Contract error';
        if (sa === 'open' || sb === 'open' || sa === 'buying' || sb === 'buying') return 'Contracts running';
        if (sa === 'preparing' || sb === 'preparing') return 'Preparing quotes';
        return 'Pending';
    })();

    const outcome_values: Record<TOutcomeKey, number> = pre_trade
        ? {
              a_wins: pre_trade.a_wins,
              b_wins: pre_trade.b_wins,
              both_win: pre_trade.both_win,
              both_lose: pre_trade.both_lose,
          }
        : { a_wins: 0, b_wins: 0, both_win: 0, both_lose: 0 };

    const actual_pair = snapshot?.pair ?? pair;

    const changeContract = (side: 'A' | 'B', option_id: string) => {
        const option = catalog.find(item => item.id === option_id);
        const next: Partial<TSettings> = side === 'A' ? { contract_a: option_id } : { contract_b: option_id };
        if (option?.param_kind === 'barrier') {
            const current = side === 'A' ? settings.barrier_a.trim() : settings.barrier_b.trim();
            if (!current) {
                if (side === 'A') next.barrier_a = defaultBarrierFor(option);
                else next.barrier_b = defaultBarrierFor(option);
            }
        }
        if (option?.param_kind === 'tick') {
            const valid = (value: string) => /^([1-9]|10)$/.test(value.trim());
            if (side === 'A' && !valid(settings.prediction_a)) next.prediction_a = '5';
            if (side === 'B' && !valid(settings.prediction_b)) next.prediction_b = '5';
        }
        if (option?.param_kind === 'digit') {
            const valid = (value: string) => /^[0-9]$/.test(value.trim());
            if (side === 'A' && !valid(settings.prediction_a)) next.prediction_a = '5';
            if (side === 'B' && !valid(settings.prediction_b)) next.prediction_b = '5';
        }
        const draft = { ...settings, ...next };
        patch({ ...next, ...optionDurationFit(draft, catalog) });
    };

    const patchWithDurationFit = (next: Partial<TSettings>) => {
        const draft = { ...settings, ...next };
        patch({ ...next, ...optionDurationFit(draft, catalog) });
    };

    const renderContractSelect = (side: 'A' | 'B') => {
        const value = side === 'A' ? settings.contract_a : settings.contract_b;
        return (
            <select
                value={value}
                disabled={is_running || catalog_loading}
                aria-label={`Contract ${side}`}
                onChange={event => changeContract(side, event.target.value)}
            >
                {!catalog.length && (
                    <option value={value}>{catalog_loading ? 'Loading…' : 'Sign in'}</option>
                )}
                {grouped_options.map(group => (
                    <optgroup key={group.category} label={group.category}>
                        {group.options.map(option => (
                            <option key={option.id} value={option.id}>
                                {option.label}
                            </option>
                        ))}
                    </optgroup>
                ))}
            </select>
        );
    };

    const side_params = (side: 'A' | 'B') => {
        const config = side === 'A' ? side_a : side_b;
        if (config.param_kind === 'tick') {
            return (
                <label className='hx-field'>
                    <span>Selected tick (1 to 10)</span>
                    <input
                        type='number'
                        min='1'
                        max='10'
                        step='1'
                        value={side === 'A' ? settings.prediction_a : settings.prediction_b}
                        disabled={is_running}
                        onChange={event =>
                            patch(side === 'A' ? { prediction_a: event.target.value } : { prediction_b: event.target.value })
                        }
                    />
                </label>
            );
        }
        if (config.param_kind === 'digit') {
            return (
                <label className='hx-field'>
                    <span>Prediction digit (0 to 9)</span>
                    <input
                        type='number'
                        min='0'
                        max='9'
                        step='1'
                        value={side === 'A' ? settings.prediction_a : settings.prediction_b}
                        disabled={is_running}
                        onChange={event =>
                            patch(side === 'A' ? { prediction_a: event.target.value } : { prediction_b: event.target.value })
                        }
                    />
                </label>
            );
        }
        if (config.param_kind === 'barrier') {
            return (
                <label className='hx-field'>
                    <span>{config.second_barrier ? 'Barriers (low, high)' : 'Barrier'}</span>
                    <input
                        placeholder={config.second_barrier ? 'e.g. 99.50, 100.50' : 'e.g. +0.10'}
                        value={side === 'A' ? settings.barrier_a : settings.barrier_b}
                        disabled={is_running}
                        onChange={event => patch(side === 'A' ? { barrier_a: event.target.value } : { barrier_b: event.target.value })}
                    />
                </label>
            );
        }
        return <p className='hx-side__info'>This contract needs no barrier or prediction digit.</p>;
    };

    return (
        <section className='auto-hedger' aria-label={localize('Auto Hedger')}>
            {/* 1. Header and connection status */}
            <header className='hx-hero'>
                <div className='hx-hero__main'>
                    <span className='hx-hero__eyebrow'>DERIV AUTOMATED HEDGING TERMINAL</span>
                    <h1 className='hx-hero__title'>
                        Auto <span>Hedger</span> <em>2.0</em>
                    </h1>
                    <p className='hx-hero__sub'>
                        Buy two independently chosen Deriv contracts on the same market, as close together as the API
                        allows. Each contract is tracked by its own contract ID. A hedge is not risk-free: both sides
                        can lose, and the entry spot or fill time can differ.
                    </p>
                </div>
                <div className='hx-hero__chips'>
                    <span className={`hx-chip ${is_connected ? 'is-live' : 'is-off'}`}>
                        <i className='hx-dot' />
                        {is_connected ? 'Connected' : 'Not connected'}
                    </span>
                    <span className='hx-chip'>
                        {is_logged_in ? loginid : 'Signed out'}
                        {is_logged_in && (
                            <b className={`hx-badge ${is_virtual ? 'is-demo' : 'is-real'}`}>{is_virtual ? 'DEMO' : 'REAL'}</b>
                        )}
                    </span>
                    <span className={`hx-chip is-mode is-${snapshot?.phase ?? 'idle'}`}>
                        {snapshot?.phase ? snapshot.phase.toUpperCase() : 'READY'}
                    </span>
                </div>
            </header>

            {/* 2. Account overview */}
            <section className='hx-overview' aria-label='Account overview'>
                <div className='hx-tile hx-tile--accent'>
                    <span>Deriv balance</span>
                    <strong>{formatMoney(balance, active_currency)}</strong>
                    <small>
                        {is_logged_in ? `${is_virtual ? 'Demo' : 'Real'} account · ${loginid}` : 'Not signed in'}
                    </small>
                </div>
                <div className='hx-tile'>
                    <span>Execution mode</span>
                    <strong>{mode_info.short}</strong>
                    <small>
                        {cycles_total > 0
                            ? `${cycles_completed} of ${cycles_total} cycles done`
                            : `${cycles_completed} cycles done · no fixed limit`}
                    </small>
                </div>
                <div className='hx-tile'>
                    <span>Current cycle</span>
                    <strong>{current_cycle > 0 ? current_cycle : '—'}</strong>
                    <small>
                        {cycles_total > 0
                            ? `${cycles_remaining ?? 0} remaining of ${cycles_total}`
                            : 'Remaining: until STOP'}
                    </small>
                </div>
                <div className={`hx-tile ${(stats?.session_pnl ?? 0) >= 0 ? 'is-up' : 'is-down'}`}>
                    <span>Session P/L</span>
                    <strong>{formatMoney(stats?.session_pnl ?? 0, active_currency)}</strong>
                    <small>Daily realised {formatMoney(stats?.daily_pnl ?? 0, active_currency)}</small>
                </div>
                <div className='hx-tile'>
                    <span>Active contracts</span>
                    <strong>{snapshot?.active_contracts ?? 0}</strong>
                    <small>
                        WebSocket {telemetry?.ws_status ?? 'idle'} · {is_logged_in ? 'session live' : 'signed out'}
                    </small>
                </div>
            </section>

            <div className='hx-grid'>
                <div className='hx-col hx-col--config'>
                    {/* 3. Trading configuration */}
                    <section className='hx-panel'>
                        <div className='hx-panel__head'>
                            <div>
                                <span className='hx-step'>01</span>
                                <h2>Trading configuration</h2>
                            </div>
                            <span className='hx-hint'>Values stay on this device</span>
                        </div>
                        <div className='hx-panel__body'>
                            <label className='hx-field'>
                                <span>Market</span>
                                <select
                                    value={settings.symbol}
                                    disabled={is_running}
                                    onChange={event => patch({ symbol: event.target.value })}
                                >
                                    {!markets?.length && (
                                        <option value=''>{is_logged_in ? 'Loading markets…' : 'Sign in to load markets'}</option>
                                    )}
                                    {(markets ?? []).map(market => (
                                        <option key={market.symbol} value={market.symbol}>
                                            {market.name} ({market.symbol})
                                        </option>
                                    ))}
                                </select>
                            </label>

                            <div className='hx-subhead'>Execution mode</div>
                            <div className='hx-mode-grid' role='radiogroup' aria-label='Execution mode'>
                                {EXECUTION_MODES.map(mode => (
                                    <button
                                        key={mode.value}
                                        type='button'
                                        role='radio'
                                        aria-checked={execution_mode === mode.value}
                                        className={`hx-mode ${execution_mode === mode.value ? 'is-active' : ''}`}
                                        disabled={is_running}
                                        onClick={() => patch({ execution_mode: mode.value as TExecutionMode })}
                                    >
                                        <span className='hx-mode__dot' />
                                        <strong>{mode.short}</strong>
                                        <small>{mode.value === 'once' ? '1 cycle' : mode.value === 'limited' ? 'Set cycles' : 'Until stop'}</small>
                                    </button>
                                ))}
                            </div>
                            <p className='hx-pair-note'>{mode_info.description}</p>

                            <div className='hx-row'>
                                {execution_mode === 'limited' && (
                                    <label className='hx-field'>
                                        <span>Maximum cycles</span>
                                        <input
                                            type='number'
                                            min='1'
                                            step='1'
                                            value={settings.cycles}
                                            disabled={is_running}
                                            onChange={event => patch({ cycles: event.target.value })}
                                        />
                                    </label>
                                )}
                                <label className='hx-field'>
                                    <span>Delay between cycles</span>
                                    <select
                                        value={settings.cycle_delay_ms}
                                        disabled={is_running}
                                        onChange={event => patch({ cycle_delay_ms: event.target.value })}
                                    >
                                        {CYCLE_DELAYS.map(delay => (
                                            <option key={delay.value} value={delay.value}>
                                                {delay.label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            </div>
                            <label className='hx-field'>
                                <span>Account mode</span>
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
                    </section>

                    {/* 4. Contract pair builder */}
                    <section className='hx-panel'>
                        <div className='hx-panel__head'>
                            <div>
                                <span className='hx-step'>02</span>
                                <h2>Contract pair builder</h2>
                            </div>
                            <span className='hx-hint'>Same market for both sides</span>
                        </div>
                        <div className='hx-panel__body'>
                            <p className='hx-pair-note'>
                                Choose Contract A and Contract B independently. The list comes from the live Deriv
                                contract list for {settings.symbol || 'the selected market'}.
                                {catalog_loading && ' Loading…'}
                                {!catalog_loading && is_connected && settings.symbol && catalog.length > 0 &&
                                    ` ${catalog.length} contract types offered.`}
                            </p>

                            <div className='hx-sides'>
                                <div className='hx-side is-a'>
                                    <span className='hx-tag'>CONTRACT A</span>
                                    {renderContractSelect('A')}
                                    {side_params('A')}
                                    <label className='hx-field'>
                                        <span>Stake A ({active_currency})</span>
                                        <input
                                            type='number'
                                            min='0'
                                            step='0.01'
                                            value={settings.stake_a}
                                            disabled={is_running}
                                            onChange={event => patch({ stake_a: event.target.value })}
                                        />
                                    </label>
                                </div>
                                <div className='hx-side is-b'>
                                    <span className='hx-tag'>CONTRACT B</span>
                                    {renderContractSelect('B')}
                                    {side_params('B')}
                                    <label className='hx-field'>
                                        <span>Stake B ({active_currency})</span>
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
                            </div>

                            <div className='hx-toggle-row'>
                                <label className='hx-check'>
                                    <input
                                        type='checkbox'
                                        checked={settings.equal_stake}
                                        disabled={is_running}
                                        onChange={event => patch({ equal_stake: event.target.checked })}
                                    />
                                    <span>Equal stake mode (both sides use stake A)</span>
                                </label>
                                <label className='hx-check'>
                                    <input
                                        type='checkbox'
                                        checked={settings.same_duration}
                                        disabled={is_running}
                                        onChange={event => patch({ same_duration: event.target.checked })}
                                    />
                                    <span>Same duration for both contracts</span>
                                </label>
                            </div>

                            <div className='hx-row'>
                                <label className='hx-field'>
                                    <span>Duration A</span>
                                    <input
                                        type='number'
                                        min='1'
                                        step='1'
                                        value={settings.duration}
                                        disabled={is_running}
                                        onChange={event => patch({ duration: event.target.value })}
                                    />
                                </label>
                                <label className='hx-field'>
                                    <span>Unit A</span>
                                    <select
                                        value={settings.duration_unit}
                                        disabled={is_running}
                                        onChange={event => patchWithDurationFit({ duration_unit: event.target.value as TDurationUnit })}
                                    >
                                        {DURATION_UNITS.map(unit => (
                                            <option key={unit.value} value={unit.value}>
                                                {unit.label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            </div>

                            {!settings.same_duration && (
                                <div className='hx-row'>
                                    <label className='hx-field'>
                                        <span>Duration B</span>
                                        <input
                                            type='number'
                                            min='1'
                                            step='1'
                                            value={settings.duration_b}
                                            disabled={is_running}
                                            onChange={event => patch({ duration_b: event.target.value })}
                                        />
                                    </label>
                                    <label className='hx-field'>
                                        <span>Unit B</span>
                                        <select
                                            value={settings.duration_unit_b}
                                            disabled={is_running}
                                            onChange={event =>
                                                patchWithDurationFit({ duration_unit_b: event.target.value as TDurationUnit })
                                            }
                                        >
                                            {DURATION_UNITS.map(unit => (
                                                <option key={unit.value} value={unit.value}>
                                                    {unit.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                </div>
                            )}

                            <div className='hx-pair-status'>
                                <div className='hx-pair-status__row'>
                                    <span>Pair</span>
                                    <strong>{pair.label}</strong>
                                </div>
                                <div className='hx-pair-status__row'>
                                    <span>Settlement timing</span>
                                    <strong className={compatibility.timing.compatible ? 'is-positive' : 'is-negative'}>
                                        {compatibility.timing.note}
                                    </strong>
                                </div>
                                <p className={`hx-pair-note is-${compatibility.relation}`}>{compatibility.note}</p>
                                {compatibility.errors.map(error => (
                                    <p key={error} className='hx-validate-error'>
                                        {error}
                                    </p>
                                ))}
                                {compatibility.warnings.map(warning => (
                                    <p key={warning} className='hx-validate-warn'>
                                        {warning}
                                    </p>
                                ))}
                            </div>

                            {unavailable.length > 0 && (
                                <div className='hx-unavailable'>
                                    <span>Not offered for this market:</span>
                                    <div>
                                        {unavailable.map(item => (
                                            <button key={item.contract_type} type='button' className='hx-unavailable__chip' disabled>
                                                {item.label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    </section>

                    {/* 5. Risk and recovery configuration */}
                    <section className='hx-panel'>
                        <div className='hx-panel__head'>
                            <div>
                                <span className='hx-step'>03</span>
                                <h2>Risk and recovery</h2>
                            </div>
                            <span className='hx-hint'>Checked before every order</span>
                        </div>
                        <div className='hx-panel__body'>
                            <div className='hx-subhead'>Risk management</div>
                            <div className='hx-row'>
                                <label className='hx-field'>
                                    <span>Take profit ({active_currency})</span>
                                    <input
                                        type='number'
                                        min='0'
                                        step='0.01'
                                        value={settings.take_profit}
                                        disabled={is_running}
                                        onChange={event => patch({ take_profit: event.target.value })}
                                    />
                                </label>
                                <label className='hx-field'>
                                    <span>Stop loss ({active_currency})</span>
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
                            <div className='hx-row'>
                                <label className='hx-field'>
                                    <span>Max total exposure ({active_currency})</span>
                                    <input
                                        type='number'
                                        min='0'
                                        step='0.01'
                                        value={settings.max_exposure}
                                        disabled={is_running}
                                        onChange={event => patch({ max_exposure: event.target.value })}
                                    />
                                </label>
                                <label className='hx-field'>
                                    <span>Max daily loss ({active_currency})</span>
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
                            <div className='hx-row'>
                                <label className='hx-field'>
                                    <span>Max consecutive losing cycles (0 = off)</span>
                                    <input
                                        type='number'
                                        min='0'
                                        step='1'
                                        value={settings.max_consecutive_losses}
                                        disabled={is_running}
                                        onChange={event => patch({ max_consecutive_losses: event.target.value })}
                                    />
                                </label>
                                <label className='hx-field'>
                                    <span>If one side is not filled</span>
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

                            <div className='hx-subhead'>Recovery</div>
                            <label className='hx-field'>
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
                            <p className='hx-pair-note'>
                                {RECOVERY_MODES.find(mode => mode.value === settings.recovery_mode)?.description}
                            </p>

                            {(settings.recovery_mode === 'martingale' || settings.recovery_mode === 'combined') && (
                                <div className='hx-row'>
                                    <label className='hx-field'>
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
                                    <label className='hx-field'>
                                        <span>Maximum recovery steps</span>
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

                            {settings.recovery_mode !== 'fixed' && (
                                <label className='hx-field'>
                                    <span>Maximum recovery stake ({active_currency})</span>
                                    <input
                                        type='number'
                                        min='0'
                                        step='0.01'
                                        value={settings.max_recovery_stake}
                                        disabled={is_running}
                                        onChange={event => patch({ max_recovery_stake: event.target.value })}
                                    />
                                </label>
                            )}

                            {settings.recovery_mode === 'independent' && (
                                <>
                                    <div className='hx-row'>
                                        <label className='hx-field'>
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
                                        <label className='hx-field'>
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
                                    <div className='hx-row'>
                                        <label className='hx-field'>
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
                                        <label className='hx-field'>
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

                            <label className='hx-check'>
                                <input
                                    type='checkbox'
                                    checked={settings.reset_after_win}
                                    disabled={is_running}
                                    onChange={event => patch({ reset_after_win: event.target.checked })}
                                />
                                <span>Reset recovery steps after a winning cycle</span>
                            </label>

                            <div className='hx-row'>
                                <label className='hx-field'>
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
                                <div className='hx-toggles'>
                                    <label className='hx-check'>
                                        <input
                                            type='checkbox'
                                            checked={settings.sound}
                                            onChange={event => patch({ sound: event.target.checked })}
                                        />
                                        <span>Sound alerts</span>
                                    </label>
                                    <label className='hx-check'>
                                        <input
                                            type='checkbox'
                                            checked={settings.notifications}
                                            onChange={requestNotifications}
                                        />
                                        <span>Desktop alerts</span>
                                    </label>
                                </div>
                            </div>
                        </div>
                    </section>
                </div>

                <main className='hx-col hx-col--main'>
                    {/* 6. Execution controls */}
                    <section className='hx-panel hx-panel--controls'>
                        <div className='hx-panel__head'>
                            <div>
                                <span className='hx-step'>04</span>
                                <h2>Execution controls</h2>
                            </div>
                            <span className='hx-hint'>Session {sessions_count}</span>
                        </div>
                        <div className='hx-panel__body'>
                            <div className={`hx-statusbar is-${snapshot?.phase ?? 'idle'}`} role='status'>
                                <i className='hx-statusbar__dot' />
                                <div>
                                    <strong>{snapshot?.status_text ?? 'Ready'}</strong>
                                    {snapshot?.reason && <span>{snapshot.reason}</span>}
                                </div>
                            </div>

                            <div className='hx-controls'>
                                <button
                                    type='button'
                                    className='hx-btn hx-btn--primary'
                                    disabled={is_running || errors.length > 0 || busy_action === 'start'}
                                    onClick={handleStart}
                                >
                                    {busy_action === 'start' ? 'STARTING…' : 'START HEDGING'}
                                </button>
                                <button
                                    type='button'
                                    className='hx-btn hx-btn--soft'
                                    disabled={is_running || errors.length > 0 || loading_quote}
                                    onClick={handlePreview}
                                >
                                    {loading_quote ? 'CHECKING…' : 'CHECK PAIR QUOTE'}
                                </button>
                                <button
                                    type='button'
                                    className='hx-btn hx-btn--soft'
                                    disabled={snapshot?.phase !== 'running' || Boolean(busy_action)}
                                    onClick={handlePause}
                                >
                                    PAUSE
                                </button>
                                <button
                                    type='button'
                                    className='hx-btn hx-btn--soft'
                                    disabled={snapshot?.phase !== 'paused' || Boolean(busy_action)}
                                    onClick={handleResume}
                                >
                                    RESUME
                                </button>
                                <button
                                    type='button'
                                    className='hx-btn hx-btn--warn'
                                    disabled={!is_running || Boolean(busy_action)}
                                    onClick={handleStop}
                                >
                                    STOP
                                </button>
                                <button
                                    type='button'
                                    className='hx-btn hx-btn--soft'
                                    disabled={!snapshot?.active_contracts || Boolean(busy_action)}
                                    onClick={handleCloseActive}
                                >
                                    {busy_action === 'close' ? 'CLOSING…' : 'CLOSE ACTIVE'}
                                </button>
                                <button
                                    type='button'
                                    className='hx-btn hx-btn--danger'
                                    disabled={!is_running || Boolean(busy_action)}
                                    onClick={handleHalt}
                                >
                                    EMERGENCY HALT
                                </button>
                            </div>

                            {notice && (
                                <div className={`hx-notice is-${notice.kind}`} role='alert'>
                                    {notice.text}
                                </div>
                            )}

                            <div className='hx-validation' role='status'>
                                {catalog_loading && <p>Discovering the contracts this market offers…</p>}
                                {!catalog_loading && errors.length > 0 ? (
                                    <ul>
                                        {errors.slice(0, 4).map(error => (
                                            <li key={error}>{error}</li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className='is-ok'>
                                        Configuration valid. Pair cost: {formatMoney(total_exposure, active_currency)} ·{' '}
                                        {formatDuration(durations.duration_a, durations.unit_a)}
                                        {settings.same_duration
                                            ? ' for both sides'
                                            : ` (A) and ${formatDuration(durations.duration_b, durations.unit_b)} (B)`}
                                        .
                                    </p>
                                )}
                            </div>
                        </div>
                    </section>

                    {/* 7. Live contract monitoring */}
                    <section className='hx-panel'>
                        <div className='hx-panel__head'>
                            <div>
                                <span className='hx-step'>05</span>
                                <h2>Live contract monitor</h2>
                            </div>
                            <span className='hx-hint'>
                                Live spot {formatDecimal(snapshot?.current_spot ?? null)}
                            </span>
                        </div>
                        <div className='hx-panel__body'>
                            <div className='hx-monitor'>
                                <ContractCard
                                    card={
                                        card_a ?? {
                                            side: 'A',
                                            label: actual_pair.a.label,
                                            contract_type: actual_pair.a.contract_type,
                                            symbol: settings.symbol,
                                            stake: 0,
                                            entry_spot: null,
                                            current_spot: snapshot?.current_spot ?? null,
                                            exit_spot: null,
                                            status: 'idle',
                                            payout: 0,
                                            profit: null,
                                            contract_id: null,
                                            error: null,
                                            executed_at: null,
                                            settled_at: null,
                                        }
                                    }
                                    currency={active_currency}
                                />
                                <ContractCard
                                    card={
                                        card_b ?? {
                                            side: 'B',
                                            label: actual_pair.b.label,
                                            contract_type: actual_pair.b.contract_type,
                                            symbol: settings.symbol,
                                            stake: 0,
                                            entry_spot: null,
                                            current_spot: snapshot?.current_spot ?? null,
                                            exit_spot: null,
                                            status: 'idle',
                                            payout: 0,
                                            profit: null,
                                            contract_id: null,
                                            error: null,
                                            executed_at: null,
                                            settled_at: null,
                                        }
                                    }
                                    currency={active_currency}
                                />
                            </div>
                            <div className='hx-combined'>
                                <div>
                                    <span>Combined stake</span>
                                    <strong>{formatMoney(combined_stake, active_currency)}</strong>
                                </div>
                                <div>
                                    <span>Combined payout</span>
                                    <strong>{combined_payout > 0 ? formatMoney(combined_payout, active_currency) : '—'}</strong>
                                </div>
                                <div>
                                    <span>Combined pair P/L</span>
                                    <strong
                                        className={
                                            combined_live_pnl === null
                                                ? ''
                                                : combined_live_pnl >= 0
                                                  ? 'is-positive'
                                                  : 'is-negative'
                                        }
                                    >
                                        {combined_live_pnl === null ? '—' : formatMoney(combined_live_pnl, active_currency)}
                                    </strong>
                                </div>
                                <div>
                                    <span>Pair status</span>
                                    <strong>{pair_status_label}</strong>
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* 8. Pre-trade profitability comparison */}
                    <section className='hx-panel'>
                        <div className='hx-panel__head'>
                            <div>
                                <span className='hx-step'>06</span>
                                <h2>Pre-trade analysis</h2>
                            </div>
                            <span className='hx-hint'>{pair.label}</span>
                        </div>
                        <div className='hx-panel__body'>
                            {pre_trade ? (
                                <>
                                    <div className='hx-pretrade-grid'>
                                        <div>
                                            <span>Stake A</span>
                                            <strong>{formatMoney(pre_trade.stake_a, active_currency)}</strong>
                                        </div>
                                        <div>
                                            <span>Stake B</span>
                                            <strong>{formatMoney(pre_trade.stake_b, active_currency)}</strong>
                                        </div>
                                        <div>
                                            <span>Combined cost</span>
                                            <strong>{formatMoney(pre_trade.total_cost, active_currency)}</strong>
                                        </div>
                                        <div>
                                            <span>Payout A</span>
                                            <strong>{formatMoney(pre_trade.payout_a, active_currency)}</strong>
                                        </div>
                                        <div>
                                            <span>Payout B</span>
                                            <strong>{formatMoney(pre_trade.payout_b, active_currency)}</strong>
                                        </div>
                                        <div>
                                            <span>Combined payout</span>
                                            <strong>{formatMoney(pre_trade.combined_payout, active_currency)}</strong>
                                        </div>
                                    </div>
                                    <ul className='hx-outcomes'>
                                        {compatibility.outcomes.map(outcome => {
                                            const value = outcome_values[outcome.key];
                                            const show = outcome.possible;
                                            return (
                                                <li key={outcome.key} className={show ? '' : 'is-off'}>
                                                    <span>{outcome.label}</span>
                                                    {show ? (
                                                        <strong className={value >= 0 ? 'is-positive' : 'is-negative'}>
                                                            {formatMoney(value, active_currency)}
                                                        </strong>
                                                    ) : (
                                                        <em>Not possible for this pairing</em>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                    <div className='hx-pretrade-meta'>
                                        <span>
                                            Timing: <b className={compatibility.timing.compatible ? 'is-positive' : 'is-negative'}>{compatibility.timing.note}</b>
                                        </span>
                                        <span>
                                            Availability:{' '}
                                            <b>{catalog.length ? `${catalog.length} contract types discovered` : 'waiting for contract list'}</b>
                                        </span>
                                        <span>
                                            Worst outcome: <b className='is-negative'>{formatMoney(pre_trade.worst_outcome, active_currency)}</b>
                                        </span>
                                    </div>
                                </>
                            ) : (
                                <p className='hx-muted'>
                                    Press “CHECK PAIR QUOTE” or START. The combined result comes from real Deriv quotes. Both
                                    sides can lose. If both contracts lose, the loss is the sum of both stakes.
                                </p>
                            )}
                            <p className='hx-warning'>
                                This is not guaranteed profit and not risk-free. A winning side may not cover the losing side.
                            </p>
                            {snapshot?.preview_error && <p className='hx-notice is-error'>{snapshot.preview_error}</p>}
                        </div>
                    </section>

                    {/* 9. Trading statistics */}
                    <section className='hx-panel'>
                        <div className='hx-panel__head'>
                            <div>
                                <span className='hx-step'>07</span>
                                <h2>Trading statistics</h2>
                            </div>
                            <span className='hx-hint'>Settled results only</span>
                        </div>
                        <div className='hx-panel__body'>
                            <div className='hx-stats'>
                                <div className='hx-stat'>
                                    <span>Paired trades</span>
                                    <strong>{stats?.paired_trades ?? 0}</strong>
                                </div>
                                <div className='hx-stat is-up'>
                                    <span>Winning pairs</span>
                                    <strong>{stats?.winning_pairs ?? 0}</strong>
                                </div>
                                <div className='hx-stat is-down'>
                                    <span>Losing pairs</span>
                                    <strong>{stats?.losing_pairs ?? 0}</strong>
                                </div>
                                <div className='hx-stat'>
                                    <span>Winning contracts</span>
                                    <strong>{stats?.winning_contracts ?? 0}</strong>
                                </div>
                                <div className='hx-stat'>
                                    <span>Losing contracts</span>
                                    <strong>{stats?.losing_contracts ?? 0}</strong>
                                </div>
                                <div className={`hx-stat ${(stats?.session_pnl ?? 0) >= 0 ? 'is-up' : 'is-down'}`}>
                                    <span>Session P/L</span>
                                    <strong>{formatMoney(stats?.session_pnl ?? 0, active_currency)}</strong>
                                </div>
                                <div className='hx-stat'>
                                    <span>Consecutive losses</span>
                                    <strong>{stats?.consecutive_losses ?? 0}</strong>
                                </div>
                                <div className='hx-stat'>
                                    <span>Cycles remaining</span>
                                    <strong>{cycles_remaining === null ? 'Unlimited' : cycles_remaining}</strong>
                                </div>
                            </div>

                            <div className='hx-runtime'>
                                <div>
                                    <span>Recovery status</span>
                                    <strong>{snapshot?.recovery_status ?? 'Fixed stake'}</strong>
                                </div>
                                <div>
                                    <span>Next stake A</span>
                                    <strong>{formatMoney(snapshot?.next_stakes.a ?? stakes.stake_a, active_currency)}</strong>
                                </div>
                                <div>
                                    <span>Next stake B</span>
                                    <strong>{formatMoney(snapshot?.next_stakes.b ?? stakes.stake_b, active_currency)}</strong>
                                </div>
                                <div>
                                    <span>Take profit</span>
                                    <strong>{formatMoney(parsePositive(settings.take_profit) || 0, active_currency)}</strong>
                                </div>
                                <div>
                                    <span>Stop loss</span>
                                    <strong>{formatMoney(parsePositive(settings.stop_loss) || 0, active_currency)}</strong>
                                </div>
                                <div>
                                    <span>Next cycle</span>
                                    <strong>
                                        {snapshot?.next_cycle_at ? new Date(snapshot.next_cycle_at).toLocaleTimeString() : '—'}
                                    </strong>
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* 10. Performance monitoring */}
                    <section className='hx-panel'>
                        <div className='hx-panel__head'>
                            <div>
                                <span className='hx-step'>08</span>
                                <h2>Performance monitor</h2>
                            </div>
                            <span className='hx-hint'>Local timings</span>
                        </div>
                        <div className='hx-panel__body'>
                            <div className='hx-telemetry'>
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
                                    <span>Start to live feed</span>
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
                                    <span>Subscriptions</span>
                                    <strong>{telemetry?.active_subscriptions ?? 0}</strong>
                                </div>
                                <div>
                                    <span>Last tick</span>
                                    <strong>{formatTime(telemetry?.last_tick_at ?? null)}</strong>
                                </div>
                                <div>
                                    <span>Reference tick epoch</span>
                                    <strong>{snapshot?.reference_tick_epoch ?? '—'}</strong>
                                </div>
                                <div>
                                    <span>Live spot</span>
                                    <strong>{formatDecimal(snapshot?.current_spot ?? null)}</strong>
                                </div>
                            </div>
                            <p className='hx-muted'>
                                Tick processing is the local time from tick receipt to evaluation start. Proposal and
                                purchase times are round trips to Deriv. They do not include network delay before the tick
                                reaches this browser.
                            </p>
                        </div>
                    </section>

                    {/* 11. Trading history and log */}
                    <section className='hx-panel'>
                        <div className='hx-panel__head'>
                            <div>
                                <span className='hx-step'>09</span>
                                <h2>Trading history</h2>
                            </div>
                            <div className='hx-panel__tools'>
                                <span className='hx-hint'>{snapshot?.history.length ?? 0} settled cycles</span>
                                <button
                                    type='button'
                                    className='hx-btn hx-btn--soft hx-btn--small'
                                    onClick={() => setConfirmClear(true)}
                                >
                                    CLEAR HISTORY
                                </button>
                            </div>
                        </div>
                        <div className='hx-panel__body'>
                            {snapshot?.history.length ? (
                                <div className='hx-table-wrap'>
                                    <table className='hx-table'>
                                        <thead>
                                            <tr>
                                                <th>#</th>
                                                <th>Time</th>
                                                <th>Pair</th>
                                                <th>Stakes</th>
                                                <th>Payouts</th>
                                                <th>P/L A</th>
                                                <th>P/L B</th>
                                                <th>Combined</th>
                                                <th>Outcome</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {snapshot.history.map(row => (
                                                <tr key={row.id}>
                                                    <td>{row.cycle}</td>
                                                    <td>{formatTime(row.at)}</td>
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
                                <p className='hx-muted'>No settled pairs yet. Results appear from real settlements only.</p>
                            )}

                            <div className='hx-subhead'>Transaction log</div>
                            {snapshot?.log.length ? (
                                <ul className='hx-log'>
                                    {snapshot.log.map(entry => (
                                        <li key={entry.id} className={`is-${entry.level}`}>
                                            <time>{formatTime(entry.at)}</time>
                                            <span>{entry.text}</span>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className='hx-muted'>The log is empty.</p>
                            )}
                        </div>
                    </section>
                </main>
            </div>

            {confirm_clear && (
                <div className='hx-modal' role='dialog' aria-modal='true' aria-label='Clear history'>
                    <div className='hx-modal__box'>
                        <h3>Clear local trading history?</h3>
                        <p>
                            Active contracts stay monitored. Your bot configuration is kept. When no contract is open,
                            recovery steps, cycle counters and the last contract cards are also reset. This clears the
                            Freebuff display and local page data only. Official Deriv account transactions and statements
                            are not deleted.
                        </p>
                        <div className='hx-modal__actions'>
                            <button
                                type='button'
                                className='hx-btn hx-btn--soft'
                                onClick={() => handleClearHistory('session')}
                            >
                                CLEAR CURRENT SESSION
                            </button>
                            <button
                                type='button'
                                className='hx-btn hx-btn--warn'
                                onClick={() => handleClearHistory('all')}
                            >
                                CLEAR ALL LOCAL HISTORY
                            </button>
                            <button type='button' className='hx-btn hx-btn--soft' onClick={() => setConfirmClear(false)}>
                                CANCEL
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
};

export default AutoHedger;
