import React from 'react';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import {
    defaultBarrierFor,
    formatDecimal,
    formatMoney,
    parsePositive,
    TContractOption,
    TDurationUnit,
} from '@/pages/auto-hedger/hedger-model';
import { notifyContractSettled, notifyTakeProfit } from '@/components/trade-celebration';
import { fetchContractCatalog, SpeedBotEngine, TSpeedCard, TSpeedSnapshot } from './speed-bot-engine';
import {
    assistantNotes,
    clearRecentTransactionsStore,
    fitSpeedDuration,
    groupSpeedContracts,
    loadSpeedSettings,
    MULTIPLIER_PRESETS,
    nextLegKeys,
    nextTradeStake,
    recoveryProgression,
    resolveOptionId,
    saveSpeedSettings,
    SPEED_DURATION_UNITS,
    SPEED_MODES,
    SPEED_STRATEGIES,
    speedDefaultsForOption,
    TBothRelation,
    TSpeedAccountMode,
    TSpeedExecutionMode,
    TSpeedSettings,
    TSpeedStrategy,
    unavailableSpeedContracts,
    usesRecoveryContract,
    usesSecondContract,
    validateSpeedSettings,
} from './speed-bot-model';
import './speed-bot.scss';

const OPPOSITE: Record<string, string[]> = {
    DIGITOVER: ['DIGITUNDER', 'DIGITODD', 'DIGITEVEN'],
    DIGITUNDER: ['DIGITOVER', 'DIGITODD', 'DIGITEVEN'],
    DIGITEVEN: ['DIGITODD', 'DIGITOVER', 'DIGITUNDER'],
    DIGITODD: ['DIGITEVEN', 'DIGITOVER', 'DIGITUNDER'],
    DIGITMATCH: ['DIGITDIFF', 'DIGITOVER', 'DIGITUNDER'],
    DIGITDIFF: ['DIGITMATCH', 'DIGITOVER', 'DIGITUNDER'],
    CALL: ['PUT', 'HIGHER', 'LOWER'],
    PUT: ['CALL', 'HIGHER', 'LOWER'],
    HIGHER: ['LOWER', 'CALL', 'PUT'],
    LOWER: ['HIGHER', 'CALL', 'PUT'],
    ONETOUCH: ['NOTOUCH'],
    NOTOUCH: ['ONETOUCH'],
    EXPIRYMISS: ['EXPIRYRANGE'],
    EXPIRYRANGE: ['EXPIRYMISS'],
    RANGE: ['UPORDOWN'],
    UPORDOWN: ['RANGE'],
    TICKHIGH: ['TICKLOW'],
    TICKLOW: ['TICKHIGH'],
};

const BACKDROP_PARTICLES = Array.from({ length: 26 }, (_, index) => ({
    left: `${(index * 37 + 11) % 100}%`,
    top: `${(index * 53 + 7) % 100}%`,
    size: 2 + (index % 5),
    delay: `${(index % 9) * 0.9}s`,
    duration: `${9 + (index % 7) * 2}s`,
    hue: index % 3,
}));

const formatTime = (value: number | null | undefined): string => {
    if (!value) return '—';
    try {
        return new Date(value).toLocaleTimeString();
    } catch {
        return '—';
    }
};

const numberOr = (value: string, fallback = 0): number => {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
};

const cardTone = (status: TSpeedCard['status']): string =>
    status === 'won' ? 'is-win' : status === 'lost' || status === 'sold' ? 'is-loss' : status === 'open' ? 'is-live' : 'is-error';

const CARD_LABEL: Record<TSpeedCard['status'], string> = {
    open: 'RUNNING',
    won: 'WIN',
    lost: 'LOSS',
    sold: 'SOLD',
    error: 'UNVERIFIED',
};

const TX_ICON: Record<TSpeedCard['status'], string> = {
    open: '•',
    won: '✓',
    lost: '✕',
    sold: '✕',
    error: '!',
};

/** Open contracts first, then the latest settled transactions first. */
const sortTransactions = (cards: TSpeedCard[]): TSpeedCard[] => {
    const time = (card: TSpeedCard) => card.settled_at ?? card.executed_at ?? 0;
    return [...cards].sort((a, b) => {
        const a_open = a.status === 'open' ? 1 : 0;
        const b_open = b.status === 'open' ? 1 : 0;
        if (a_open !== b_open) return b_open - a_open;
        return time(b) - time(a);
    });
};

const formatDateTime = (value: number | null | undefined): string => {
    if (!value) return '—';
    try {
        return new Date(value).toLocaleString();
    } catch {
        return '—';
    }
};

const TransactionRow = ({
    card,
    currency,
    detailed = false,
}: {
    card: TSpeedCard;
    currency: string;
    detailed?: boolean;
}) => {
    const tone = cardTone(card.status);
    const profit = card.profit;
    const pnl_class = profit === null ? '' : profit >= 0 ? 'is-up' : 'is-down';
    return (
        <article className={`sb-tx ${tone}${detailed ? ' sb-tx--detailed' : ''}`} role='listitem'>
            <span className={`sb-tx__status ${tone}`}>
                <i aria-hidden='true'>{TX_ICON[card.status]}</i>
                {CARD_LABEL[card.status]}
            </span>
            <div className='sb-tx__pair'>
                <strong className='sb-tx__market'>{card.symbol || '—'}</strong>
                <span className='sb-tx__type'>
                    {card.label}
                    {card.contract_type ? ` · ${card.contract_type}` : ''}
                </span>
                <span className='sb-tx__id'>#{card.contract_id ?? '—'}</span>
            </div>
            <div className='sb-tx__cell sb-tx__cell--stake'>
                <span className='sb-tx__k'>Stake</span>
                <strong>{formatMoney(card.stake, currency)}</strong>
            </div>
            <div className='sb-tx__cell sb-tx__cell--pnl'>
                <span className='sb-tx__k'>Profit / loss</span>
                <strong className={pnl_class}>{profit !== null ? formatMoney(profit, currency) : '—'}</strong>
            </div>
            <div className='sb-tx__cell sb-tx__cell--time'>
                <span className='sb-tx__k'>Time</span>
                <strong title={formatDateTime(card.executed_at ?? card.settled_at)}>{formatTime(card.executed_at ?? card.settled_at)}</strong>
            </div>
            {detailed && (
                <dl className='sb-tx__extra'>
                    <div><dt>Entry spot</dt><dd>{formatDecimal(card.entry_spot)}</dd></div>
                    <div><dt>Exit spot</dt><dd>{formatDecimal(card.exit_spot)}</dd></div>
                    <div><dt>Payout</dt><dd>{card.payout > 0 ? formatMoney(card.payout, currency) : '—'}</dd></div>
                    <div><dt>Settled</dt><dd>{formatDateTime(card.settled_at)}</dd></div>
                </dl>
            )}
            {card.error && <p className='sb-tx__error'>{card.error}</p>}
        </article>
    );
};

const TransactionHead = () => (
    <div className='sb-tx-head' aria-hidden='true'>
        <span>Status</span>
        <span>Market / Contract</span>
        <span>Stake</span>
        <span>Profit / loss</span>
        <span>Time</span>
    </div>
);

let shared_audio: AudioContext | null = null;

const playTone = (kind: 'start' | 'win' | 'loss' | 'purchase' | 'stop' | 'error' | 'take_profit', volume: number) => {
    if (volume <= 0 || typeof window === 'undefined') return;
    try {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        if (!shared_audio) shared_audio = new Ctor();
        const audio = shared_audio;
        const tones: Array<[number, number, number, OscillatorType]> =
            kind === 'take_profit'
                ? [[523, 0, 0.14, 'triangle'], [659, 0.11, 0.14, 'triangle'], [784, 0.22, 0.16, 'triangle'], [1047, 0.34, 0.22, 'sine'], [1319, 0.48, 0.28, 'sine'], [1568, 0.48, 0.42, 'sine']]
                : kind === 'win'
                ? [[660, 0, 0.12, 'sine'], [880, 0.11, 0.18, 'sine'], [1175, 0.24, 0.2, 'sine']]
                : kind === 'loss'
                  ? [[330, 0, 0.15, 'triangle'], [220, 0.13, 0.22, 'triangle']]
                  : kind === 'error'
                    ? [[190, 0, 0.2, 'sawtooth']]
                    : kind === 'purchase'
                      ? [[520, 0, 0.1, 'sine']]
                      : kind === 'start'
                        ? [[440, 0, 0.1, 'sine'], [550, 0.1, 0.14, 'sine']]
                        : [[420, 0, 0.13, 'sine'], [300, 0.11, 0.16, 'sine']];
        const run = () => {
            const now = audio.currentTime;
            tones.forEach(([frequency, start, duration, type]) => {
                const oscillator = audio.createOscillator();
                const gain = audio.createGain();
                oscillator.type = type;
                oscillator.frequency.value = frequency;
                gain.gain.setValueAtTime(0.0001, now + start);
                gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, 0.16 * volume), now + start + 0.01);
                gain.gain.exponentialRampToValueAtTime(0.0001, now + start + duration);
                oscillator.connect(gain);
                gain.connect(audio.destination);
                oscillator.start(now + start);
                oscillator.stop(now + start + duration + 0.03);
            });
        };
        if (audio.state === 'suspended') audio.resume().then(run).catch(() => undefined);
        else run();
    } catch {
        // The browser can block audio.
    }
};

const SpeedBot = () => {
    const session = useTradingSession();
    const store = useStore();
    const is_virtual = Boolean(store?.client?.is_virtual);
    const { markets, is_connected, is_logged_in, balance, currency, loginid } = session;
    const session_ref = React.useRef(session);
    session_ref.current = session;

    const [settings, setSettings] = React.useState<TSpeedSettings>(loadSpeedSettings);
    const [catalog, setCatalog] = React.useState<TContractOption[]>([]);
    const [catalog_loading, setCatalogLoading] = React.useState(false);
    const [snapshot, setSnapshot] = React.useState<TSpeedSnapshot | null>(null);
    const [notice, setNotice] = React.useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);
    const [busy_action, setBusyAction] = React.useState<string | null>(null);
    const [confirm_real, setConfirmReal] = React.useState(false);
    const [confirm_clear, setConfirmClear] = React.useState(false);
    const [confirm_recent, setConfirmRecent] = React.useState(false);
    const [history_open, setHistoryOpen] = React.useState(false);
    const [now, setNow] = React.useState(() => Date.now());
    const engine_ref = React.useRef<SpeedBotEngine | null>(null);
    const lock_ref = React.useRef(false);
    const session_id_ref = React.useRef(`${loginid || 'speed'}-${Date.now()}`);
    const settings_ref = React.useRef(settings);
    settings_ref.current = settings;

    const patch = React.useCallback((next: Partial<TSpeedSettings>) => {
        setSettings(previous => ({ ...previous, ...next }));
        setNotice(null);
    }, []);

    React.useEffect(() => {
        saveSpeedSettings(settings);
    }, [settings]);

    React.useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, []);

    // Pick an open market on first load, or when the saved symbol is gone.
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

    // Resolve saved contracts against the live list and fill valid defaults.
    React.useEffect(() => {
        if (!catalog.length) return;
        setSettings(previous => {
            const resolved_a = resolveOptionId(previous.contract_a, catalog);
            const has_a = catalog.some(option => option.id === resolved_a);
            const resolved_b = resolveOptionId(previous.contract_b, catalog);
            const has_b = catalog.some(option => option.id === resolved_b);
            let next: TSpeedSettings = { ...previous };

            if (!has_a) {
                const pick = catalog.find(option => option.contract_type === 'DIGITOVER') ?? catalog[0];
                const defaults = speedDefaultsForOption(pick);
                next = {
                    ...next,
                    contract_a: pick.id,
                    prediction_a: pick.param_kind === 'digit' ? previous.prediction_a || defaults.prediction : defaults.prediction,
                    barrier_a: pick.param_kind === 'barrier' ? previous.barrier_a || defaults.barrier : '',
                };
            } else {
                next.contract_a = resolved_a;
            }

            const option_a = catalog.find(option => option.id === next.contract_a) ?? catalog[0];
            if (!has_b) {
                const relatives = OPPOSITE[option_a.contract_type] ?? [];
                const pick =
                    relatives.map(type => catalog.find(option => option.contract_type === type)).find(Boolean) ??
                    catalog.find(option => option.id !== option_a.id) ??
                    catalog[0];
                const defaults = speedDefaultsForOption(pick);
                next = {
                    ...next,
                    contract_b: pick.id,
                    prediction_b: pick.param_kind === 'digit' ? previous.prediction_b || defaults.prediction : defaults.prediction,
                    barrier_b: pick.param_kind === 'barrier' ? previous.barrier_b || defaults.barrier : '',
                };
            } else {
                next.contract_b = resolved_b;
            }

            const option_b = catalog.find(option => option.id === next.contract_b);
            if (option_a.param_kind === 'barrier' && !next.barrier_a.trim()) next.barrier_a = defaultBarrierFor(option_a);
            if (option_b?.param_kind === 'barrier' && !next.barrier_b.trim()) next.barrier_b = defaultBarrierFor(option_b);
            return { ...next, ...fitSpeedDuration(next, catalog) };
        });
    }, [catalog]);

    const grouped_options = React.useMemo(() => groupSpeedContracts(catalog), [catalog]);
    const unavailable = React.useMemo(() => unavailableSpeedContracts(catalog), [catalog]);
    const options_by_id = React.useMemo(() => new Map(catalog.map(option => [option.id, option])), [catalog]);

    const ctx = { is_connected, is_logged_in, balance, is_virtual, catalog };
    const errors = React.useMemo(() => validateSpeedSettings(settings, ctx), [settings, catalog, is_connected, is_logged_in, balance, is_virtual]); // eslint-disable-line react-hooks/exhaustive-deps
    const is_running = snapshot?.phase === 'running' || snapshot?.phase === 'stopping';
    const active_currency = snapshot?.account.currency || currency;
    const stats = snapshot?.stats;
    const ticks = snapshot?.ticks;
    const telemetry = snapshot?.telemetry;
    const market = snapshot?.market;
    const cards = snapshot?.cards ?? [];
    const transactions = sortTransactions(cards);
    const open_cards = cards.filter(card => card.status === 'open');
    const active_contracts = snapshot?.active_contracts ?? 0;
    const open_exposure = open_cards.reduce((sum, card) => sum + card.stake, 0);
    const available_balance = Math.max(0, balance - open_exposure);

    const progression = React.useMemo(() => recoveryProgression(settings, catalog), [settings, catalog]);
    const projected_exposure = progression.length ? progression[progression.length - 1].cumulative_exposure : 0;
    const next_legs = React.useMemo(() => nextLegKeys(settings, stats?.recovery_step ?? 0), [settings, stats?.recovery_step]);
    const next_labels = React.useMemo(
        () =>
            next_legs.map(key => {
                const option = options_by_id.get(key === 'initial' ? settings.contract_a : settings.contract_b);
                const label = option?.label ?? key;
                if (option?.param_kind === 'digit') return `${label} ${key === 'initial' ? settings.prediction_a : settings.prediction_b}`;
                return label;
            }),
        [next_legs, options_by_id, settings.contract_a, settings.contract_b, settings.prediction_a, settings.prediction_b]
    );

    const assistant_input = {
        is_running: snapshot?.phase === 'running',
        ws_status: telemetry?.ws_status ?? 'idle',
        last_tick_at: telemetry?.last_tick_at ?? null,
        now,
        consecutive_losses: stats?.consecutive_losses ?? 0,
        max_consecutive_losses: numberOr(settings.max_consecutive_losses),
        recovery_step: stats?.recovery_step ?? 0,
        max_recovery_steps: numberOr(settings.max_recovery_steps),
        session_pnl: stats?.session_pnl ?? 0,
        take_profit: numberOr(settings.take_profit),
        stop_loss: numberOr(settings.stop_loss),
        daily_pnl: stats?.daily_pnl ?? 0,
        daily_take_profit: numberOr(settings.daily_take_profit),
        daily_stop_loss: numberOr(settings.daily_stop_loss),
        active_contracts,
        max_concurrent: numberOr(settings.max_concurrent, 1),
        total_trades: stats?.total_trades ?? 0,
        winning_trades: stats?.winning_trades ?? 0,
        losing_trades: stats?.losing_trades ?? 0,
        last_execution_ms: telemetry?.last_execution_ms ?? null,
        recovery_active:
            (usesRecoveryContract(settings) || (settings.martingale_enabled && settings.strategy === 'independent')) &&
            (stats?.recovery_step ?? 0) > 0,
    };
    const notes = assistantNotes(assistant_input);

    const makeAccount = () => ({
        loginid,
        currency,
        is_virtual,
        getBalance: () => {
            const live = Number((api_base.account_info as { balance?: number } | undefined)?.balance);
            return Number.isFinite(live) ? live : Number(session_ref.current?.balance) || 0;
        },
    });

    const handleSound = (kind: 'start' | 'win' | 'loss' | 'purchase' | 'stop' | 'error' | 'take_profit') => {
        const current = settings_ref.current;
        if (kind === 'take_profit' && !current.take_profit_sound) return;
        if (kind === 'win' && !current.win_sound) return;
        if (kind === 'loss' && !current.loss_sound) return;
        playTone(kind, Math.max(0, Math.min(1, numberOr(current.volume, 0.5))));
    };

    const notificationDurationMs = (current: TSpeedSettings): number =>
        Math.max(2, Math.min(20, numberOr(current.notification_duration, 5))) * 1000;

    const makeEngine = () =>
        new SpeedBotEngine(
            settings,
            makeAccount(),
            {
                onUpdate: next => setSnapshot(next),
                onSound: handleSound,
                onResult: notice => {
                    if (!notice.contract_id) return;
                    const current = settings_ref.current;
                    // Confirmed settlement only. The amount is the real settled profit.
                    notifyContractSettled({
                        contract_id: notice.contract_id,
                        outcome: notice.won ? 'won' : 'lost',
                        profit: notice.profit,
                        currency: session_ref.current?.currency || 'USD',
                        market_name: notice.label,
                        source: 'speed-bot',
                        duration_ms: notificationDurationMs(current),
                        animations: current.animations_enabled,
                        silent: true,
                    });
                },
                onTakeProfit: info => {
                    const current = settings_ref.current;
                    notifyTakeProfit({
                        profit: info.profit,
                        target: info.target,
                        currency: info.currency || session_ref.current?.currency || 'USD',
                        session_id: session_id_ref.current,
                        duration_ms: Math.round(notificationDurationMs(current) * 1.8),
                        animations: current.animations_enabled,
                        silent: true,
                    });
                },
                onNotification: (title, body) => {
                    const current = settings_ref.current;
                    if (!current.desktop_notifications) return;
                    try {
                        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                            new Notification(title, { body });
                        }
                    } catch {
                        // The in-page result card and transaction list still show the result.
                    }
                },
            },
            catalog
        );

    const doStart = async () => {
        if (lock_ref.current) return;
        lock_ref.current = true;
        setBusyAction('start');
        setNotice(null);
        try {
            engine_ref.current?.dispose();
            session_id_ref.current = `${loginid || 'speed'}-${Date.now()}`;
            const engine = makeEngine();
            engine_ref.current = engine;
            await engine.start();
            if (engine.isRunning()) {
                const live_mode = SPEED_MODES.find(item => item.value === settings.speed_mode) ?? SPEED_MODES[0];
                setNotice({
                    kind: 'ok',
                    text: `Speed Bot is live. Execution speed: ${live_mode.label} (${live_mode.short.toLowerCase()} before each evaluation).`,
                });
            } else {
                setNotice({ kind: 'error', text: 'The bot did not start. Check the connection and try again.' });
            }
        } catch (error) {
            setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Start failed.' });
        } finally {
            lock_ref.current = false;
            setBusyAction(null);
            setConfirmReal(false);
        }
    };

    const handleStartClick = () => {
        if (lock_ref.current) return;
        if (errors.length) {
            setNotice({ kind: 'error', text: errors[0] });
            return;
        }
        if (is_logged_in && !is_virtual && settings.account_mode !== 'demo') setConfirmReal(true);
        else void doStart();
    };

    const handleTestQuote = async () => {
        if (lock_ref.current) return;
        if (errors.length) {
            setNotice({ kind: 'error', text: errors[0] });
            return;
        }
        lock_ref.current = true;
        setBusyAction('quote');
        setNotice(null);
        try {
            engine_ref.current?.dispose();
            const engine = makeEngine();
            engine_ref.current = engine;
            const result = await engine.previewQuote();
            if (result.ok) {
                setNotice({
                    kind: 'ok',
                    text: `Live quote received: ${result.label}. Stake ${formatMoney(result.stake, active_currency)}, cost ${formatMoney(result.ask_price, active_currency)}, payout ${formatMoney(result.payout, active_currency)}. No purchase was sent.`,
                });
            } else {
                setNotice({ kind: 'error', text: result.error });
            }
        } catch (error) {
            setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Quote check failed.' });
        } finally {
            lock_ref.current = false;
            setBusyAction(null);
        }
    };

    const handleStop = () => {
        engine_ref.current?.stop();
        setNotice({ kind: 'info', text: 'Stop requested. No new trade will open. Open contracts stay monitored.' });
    };

    const handleHalt = () => {
        engine_ref.current?.emergencyHalt();
        setNotice({ kind: 'error', text: 'Emergency halt active. No new purchase will be sent.' });
    };

    const handleClearHistory = (scope: 'session' | 'all') => {
        engine_ref.current?.clearHistory(scope);
        if (scope === 'all' && !engine_ref.current) {
            try {
                window.localStorage.removeItem('davies-speed-bot-daily-v1');
            } catch {
                // Local storage can be blocked.
            }
        }
        setConfirmClear(false);
        setNotice({
            kind: 'info',
            text:
                scope === 'all'
                    ? 'All local page history cleared on this device. Open contracts stay monitored. Recovery steps are reset when no contract is open. Deriv account transactions were not deleted.'
                    : 'Session display cleared. Open contracts stay monitored. Recovery steps are reset when no contract is open. Deriv account transactions were not deleted.',
        });
    };

    const handleClearRecent = () => {
        clearRecentTransactionsStore();
        if (engine_ref.current) {
            engine_ref.current.clearRecentTransactions();
        } else {
            setSnapshot(previous =>
                previous ? { ...previous, cards: previous.cards.filter(card => card.status === 'open') } : previous
            );
        }
        setConfirmRecent(false);
        setNotice({
            kind: 'info',
            text: 'Recent transactions cleared from this page. Open contracts stay monitored. Bot configuration and any active Martingale recovery step were kept. Deriv account transactions were not deleted.',
        });
    };

    const handleCloseActive = async () => {
        if (lock_ref.current) return;
        lock_ref.current = true;
        setBusyAction('close');
        try {
            await engine_ref.current?.closeActiveContracts();
            setNotice({ kind: 'info', text: 'Close request sent for each open contract. The result shows in Recent transactions.' });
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

    const changeContract = (slot: 'a' | 'b', option_id: string) => {
        const option = options_by_id.get(option_id);
        if (!option) return;
        const defaults = speedDefaultsForOption(option);
        const next: Partial<TSpeedSettings> =
            slot === 'a'
                ? {
                      contract_a: option_id,
                      barrier_a: option.param_kind === 'barrier' ? defaults.barrier : '',
                      prediction_a: option.param_kind === 'barrier' || option.param_kind === 'none' ? settings.prediction_a : defaults.prediction,
                  }
                : {
                      contract_b: option_id,
                      barrier_b: option.param_kind === 'barrier' ? defaults.barrier : '',
                      prediction_b: option.param_kind === 'barrier' || option.param_kind === 'none' ? settings.prediction_b : defaults.prediction,
                  };
        const draft = { ...settings, ...next };
        patch({ ...next, ...fitSpeedDuration(draft, catalog) });
    };

    const patchWithFit = (next: Partial<TSpeedSettings>) => {
        const draft = { ...settings, ...next };
        patch({ ...next, ...fitSpeedDuration(draft, catalog) });
    };

    const renderContractSelect = (slot: 'a' | 'b', label: string) => (
        <label className='sb-field sb-field--wide'>
            <span>{label}</span>
            <select
                value={slot === 'a' ? settings.contract_a : settings.contract_b}
                disabled={is_running || catalog_loading}
                aria-label={label}
                onChange={event => changeContract(slot, event.target.value)}
            >
                {!catalog.length && <option value=''>{catalog_loading ? 'Loading…' : 'Sign in to load contracts'}</option>}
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
        </label>
    );

    const renderContractParams = (slot: 'a' | 'b') => {
        const option = options_by_id.get(slot === 'a' ? settings.contract_a : settings.contract_b);
        if (!option) return null;
        const prediction = slot === 'a' ? settings.prediction_a : settings.prediction_b;
        const barrier = slot === 'a' ? settings.barrier_a : settings.barrier_b;
        const setPrediction = (value: string) =>
            patch(slot === 'a' ? { prediction_a: value } : { prediction_b: value });
        const setBarrier = (value: string) => patch(slot === 'a' ? { barrier_a: value } : { barrier_b: value });
        if (option.param_kind === 'digit') {
            return (
                <label className='sb-field'>
                    <span>Prediction digit (0 to 9)</span>
                    <select value={prediction} disabled={is_running} onChange={event => setPrediction(event.target.value)}>
                        {Array.from({ length: 10 }, (_, digit) => (
                            <option key={digit} value={String(digit)}>
                                {digit}
                            </option>
                        ))}
                    </select>
                </label>
            );
        }
        if (option.param_kind === 'tick') {
            return (
                <label className='sb-field'>
                    <span>Selected tick (1 to 10)</span>
                    <select value={prediction} disabled={is_running} onChange={event => setPrediction(event.target.value)}>
                        {Array.from({ length: 10 }, (_, index) => (
                            <option key={index + 1} value={String(index + 1)}>
                                {index + 1}
                            </option>
                        ))}
                    </select>
                </label>
            );
        }
        if (option.param_kind === 'barrier') {
            return (
                <label className='sb-field'>
                    <span>{option.second_barrier ? 'Barriers (low, high)' : 'Barrier'}</span>
                    <input
                        value={barrier}
                        placeholder={option.second_barrier ? 'e.g. -0.10, +0.10' : 'e.g. +0.10'}
                        disabled={is_running}
                        onChange={event => setBarrier(event.target.value)}
                    />
                </label>
            );
        }
        return <p className='sb-muted sb-small'>This contract needs no barrier or prediction digit.</p>;
    };

    const requestDesktopNotifications = async () => {
        const next = !settings.desktop_notifications;
        if (next) {
            try {
                if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
                    await Notification.requestPermission();
                }
            } catch {
                // Permission can be blocked by the browser.
            }
        }
        patch({ desktop_notifications: next });
    };

    const strategy_info = SPEED_STRATEGIES.find(item => item.value === settings.strategy) ?? SPEED_STRATEGIES[0];
    const speed_info = SPEED_MODES.find(item => item.value === settings.speed_mode) ?? SPEED_MODES[0];
    const phase = snapshot?.phase ?? 'idle';
    const status_text = snapshot?.status_text ?? 'Ready to start';
    const reason = snapshot?.reason;
    const session_pnl = stats?.session_pnl ?? 0;
    const take_profit_reached = phase === 'stopped' && /take profit reached/i.test(reason ?? '');
    const daily_pnl = stats?.daily_pnl ?? 0;
    const tp_num = numberOr(settings.take_profit);
    const sl_num = numberOr(settings.stop_loss);
    const daily_tp_num = numberOr(settings.daily_take_profit);
    const daily_sl_num = numberOr(settings.daily_stop_loss);
    const session_loss_use = sl_num > 0 ? Math.min(100, Math.max(0, (-session_pnl / sl_num) * 100)) : 0;
    const session_profit_use = tp_num > 0 ? Math.min(100, Math.max(0, (session_pnl / tp_num) * 100)) : 0;
    const daily_loss_use = daily_sl_num > 0 ? Math.min(100, Math.max(0, (-daily_pnl / daily_sl_num) * 100)) : 0;
    const daily_profit_use = daily_tp_num > 0 ? Math.min(100, Math.max(0, (daily_pnl / daily_tp_num) * 100)) : 0;
    const martingale = snapshot?.martingale;
    const martingale_on = martingale?.enabled ?? settings.martingale_enabled;
    const martingale_active_now = martingale?.active ?? (settings.martingale_enabled && !settings.fixed_recovery);
    const martingale_initial = martingale?.initial_stake ?? (parsePositive(settings.initial_stake) || 0);
    const martingale_step = martingale?.step ?? (stats?.recovery_step ?? 0);
    const martingale_multiplier = martingale?.multiplier ?? (martingale_active_now ? numberOr(settings.recovery_multiplier, 1) : 1);
    const martingale_current_stake = martingale?.current_stake ?? nextTradeStake(settings, martingale_step, catalog);
    const martingale_next_stake = martingale?.next_recovery_stake ?? nextTradeStake(settings, martingale_step + 1, catalog);
    const martingale_losses = martingale?.consecutive_losses ?? (stats?.consecutive_losses ?? 0);
    const martingale_last_result = martingale?.last_result ?? 'none';
    const martingale_last_profit = martingale?.last_profit ?? null;
    const martingale_max_steps = martingale?.max_steps ?? numberOr(settings.max_recovery_steps);
    const martingale_max_stake = martingale?.max_recovery_stake ?? (parsePositive(settings.max_recovery_stake) || 0);
    const tick_age = market?.tick_time ? Math.max(0, now - market.tick_time) : null;
    const current_market = (markets ?? []).find(item => item.symbol === settings.symbol);
    const market_name = current_market?.name || settings.symbol || 'No market';
    const streak = stats?.current_streak ?? 0;
    const streak_text =
        streak > 0 ? `${streak} win${streak === 1 ? '' : 's'} in a row` : streak < 0 ? `${Math.abs(streak)} loss${Math.abs(streak) === 1 ? '' : 'es'} in a row` : 'No active streak';

    return (
        <section className='speed-bot' aria-label={localize('Speed Bot')}>
            <div className='sb-bg' aria-hidden='true'>
                <div className='sb-bg__grid' />
                <div className='sb-bg__wave sb-bg__wave--one' />
                <div className='sb-bg__wave sb-bg__wave--two' />
                <div className='sb-bg__beam sb-bg__beam--one' />
                <div className='sb-bg__beam sb-bg__beam--two' />
                {BACKDROP_PARTICLES.map((particle, index) => (
                    <span
                        key={index}
                        className={`sb-bg__particle sb-bg__particle--${particle.hue}`}
                        style={
                            {
                                left: particle.left,
                                top: particle.top,
                                width: `${particle.size}px`,
                                height: `${particle.size}px`,
                                animationDelay: particle.delay,
                                animationDuration: particle.duration,
                            } as React.CSSProperties
                        }
                    />
                ))}
                {[0, 1, 2, 3, 4].map(index => (
                    <span key={index} className={`sb-bg__shape sb-bg__shape--${index}`} />
                ))}
            </div>

            <div className='sb-content'>
                <header className='sb-hero'>
                    <div className='sb-hero__main'>
                        <span className='sb-eyebrow'>NEXT-GENERATION AUTONOMOUS DERIV ENGINE</span>
                        <h1 className='sb-hero__title'>
                            SPEED <span>BOT</span>
                        </h1>
                        <p className='sb-hero__sub'>
                            Tick-driven trading with live Deriv contracts, independent recovery rules and real risk limits.
                            It can win or lose. No profit is guaranteed.
                        </p>
                    </div>
                    <div className='sb-hero__chips'>
                        <span className={`sb-chip ${is_connected ? 'is-live' : 'is-off'}`}>
                            <i className='sb-dot' /> {is_connected ? 'Deriv connected' : 'Not connected'}
                        </span>
                        <span className='sb-chip'>
                            {is_logged_in ? loginid : 'Signed out'}
                            {is_logged_in && <b className={`sb-badge ${is_virtual ? 'is-demo' : 'is-real'}`}>{is_virtual ? 'DEMO' : 'REAL'}</b>}
                        </span>
                        <span className={`sb-chip is-phase is-${phase}${take_profit_reached ? ' is-take-profit' : ''}`}>
                            <i className='sb-dot' /> {take_profit_reached ? 'TAKE PROFIT' : phase.toUpperCase()}
                        </span>
                    </div>
                </header>

                {/* Command deck */}
                <section className={`sb-panel sb-command ${is_running ? 'is-running' : ''}`} aria-label='Bot control'>
                    <div className='sb-command__status'>
                        <span className={`sb-orb is-${phase}`} aria-hidden='true' />
                        <div>
                            <span className='sb-label'>ENGINE STATUS</span>
                            <strong className='sb-command__phase'>{take_profit_reached ? 'STOPPED – TAKE PROFIT REACHED' : phase === 'running' ? 'LIVE' : phase === 'stopping' ? 'STOPPING' : phase.toUpperCase()}</strong>
                            <p className='sb-command__text'>{status_text}</p>
                            {reason && <p className='sb-command__reason'>{reason}</p>}
                        </div>
                    </div>
                    <div className='sb-command__actions'>
                        <button
                            type='button'
                            className='sb-btn sb-btn--start'
                            disabled={is_running || busy_action !== null}
                            onClick={handleStartClick}
                        >
                            <span className='sb-btn__icon'>▶</span> START BOT
                        </button>
                        <button type='button' className='sb-btn sb-btn--stop' disabled={!is_running} onClick={handleStop}>
                            ■ STOP
                        </button>
                        <button
                            type='button'
                            className='sb-btn sb-btn--halt'
                            disabled={!is_running}
                            onClick={handleHalt}
                        >
                            ⚠ EMERGENCY HALT
                        </button>
                        <button
                            type='button'
                            className='sb-btn sb-btn--ghost'
                            disabled={is_running || busy_action !== null}
                            onClick={handleTestQuote}
                        >
                            {busy_action === 'quote' ? 'Checking quote…' : 'TEST LIVE QUOTE'}
                        </button>
                        <button
                            type='button'
                            className='sb-btn sb-btn--ghost'
                            disabled={active_contracts === 0 || busy_action !== null}
                            onClick={handleCloseActive}
                        >
                            {busy_action === 'close' ? 'Sending…' : 'CLOSE OPEN CONTRACTS'}
                        </button>
                    </div>
                    <div className='sb-command__speed'>
                        <span className='sb-label'>EXECUTION SPEED</span>
                        <div className='sb-speed-toggle' role='radiogroup' aria-label='Execution speed mode'>
                            {SPEED_MODES.map(mode => (
                                <button
                                    key={mode.value}
                                    type='button'
                                    role='radio'
                                    aria-checked={settings.speed_mode === mode.value}
                                    className={`sb-speed ${settings.speed_mode === mode.value ? 'is-active' : ''}`}
                                    onClick={() => {
                                        patch({ speed_mode: mode.value as TSpeedExecutionMode });
                                        if (is_running) engine_ref.current?.setExecutionSpeed(mode.value as TSpeedExecutionMode);
                                    }}
                                >
                                    <strong>{mode.label}</strong>
                                    <small>{mode.short}</small>
                                </button>
                            ))}
                        </div>
                        <p className='sb-muted sb-small'>{speed_info.description}</p>
                        <p className='sb-muted sb-small'>
                            Engine speed: <strong>{speed_info.label}</strong>. Ticks skipped by speed:{' '}
                            <strong>{ticks?.skipped_speed ?? 0}</strong>. Last evaluated tick:{' '}
                            <strong>{ticks?.last_evaluated_tick ? `#${ticks.last_evaluated_tick}` : '—'}</strong>. You can change the
                            speed while the bot runs. The new mode starts on the next tick.
                        </p>
                    </div>
                </section>

                {notice && (
                    <div className={`sb-notice is-${notice.kind}`} role='status'>
                        <span>{notice.text}</span>
                        <button type='button' aria-label='Dismiss message' onClick={() => setNotice(null)}>
                            ×
                        </button>
                    </div>
                )}
                {errors.length > 0 && !is_running && (
                    <div className='sb-errors' role='alert'>
                        <strong>Configuration needs attention</strong>
                        <ul>
                            {errors.slice(0, 5).map(error => (
                                <li key={error}>{error}</li>
                            ))}
                        </ul>
                    </div>
                )}

                {/* Account overview */}
                <section className='sb-account' aria-label='Account overview'>
                    <div className='sb-tile sb-tile--accent'>
                        <span>Connected account</span>
                        <strong>{is_logged_in ? loginid : 'Not signed in'}</strong>
                        <small>{is_logged_in ? `${is_virtual ? 'Demo' : 'Real'} account · ${active_currency}` : 'Sign in to Deriv to trade'}</small>
                    </div>
                    <div className='sb-tile'>
                        <span>Account balance</span>
                        <strong>{formatMoney(balance, active_currency)}</strong>
                        <small>{is_logged_in ? 'Live balance from Deriv' : 'No account connected'}</small>
                    </div>
                    <div className='sb-tile'>
                        <span>Available balance</span>
                        <strong>{formatMoney(available_balance, active_currency)}</strong>
                        <small>Balance minus open stake ({formatMoney(open_exposure, active_currency)})</small>
                    </div>
                    <div className='sb-tile'>
                        <span>Account type</span>
                        <strong className={is_virtual ? 'is-demo-text' : 'is-real-text'}>{is_logged_in ? (is_virtual ? 'DEMO' : 'REAL') : '—'}</strong>
                        <small>{settings.account_mode === 'auto' ? 'Uses the active account' : settings.account_mode === 'demo' ? 'Demo account only' : 'Real account only'}</small>
                    </div>
                    <div className='sb-tile'>
                        <span>Connection</span>
                        <strong className={telemetry?.ws_status === 'live' ? 'is-up' : ''}>
                            {is_connected ? (telemetry?.ws_status === 'live' ? 'LIVE' : 'CONNECTED') : 'OFFLINE'}
                        </strong>
                        <small>Currency {active_currency} · {market_name}</small>
                    </div>
                </section>

                <div className='sb-layout'>
                    <div className='sb-col sb-col--config'>
                        {/* Strategy and contracts */}
                        <section className='sb-panel'>
                            <div className='sb-panel__head'>
                                <div>
                                    <span className='sb-step'>01</span>
                                    <h2>Trading strategy and contracts</h2>
                                </div>
                                <span className='sb-hint'>Contracts come from the live Deriv list</span>
                            </div>
                            <div className='sb-panel__body'>
                                <div className='sb-strategy-grid' role='radiogroup' aria-label='Strategy mode'>
                                    {SPEED_STRATEGIES.map(strategy => (
                                        <button
                                            key={strategy.value}
                                            type='button'
                                            role='radio'
                                            aria-checked={settings.strategy === strategy.value}
                                            className={`sb-strategy ${settings.strategy === strategy.value ? 'is-active' : ''}`}
                                            disabled={is_running}
                                            onClick={() => patch({ strategy: strategy.value as TSpeedStrategy })}
                                        >
                                            <span className='sb-strategy__dot' />
                                            <strong>{strategy.short}</strong>
                                            <small>{strategy.label.replace(/^Mode [ABC] - /, '')}</small>
                                        </button>
                                    ))}
                                </div>
                                <p className='sb-panel__note'>{strategy_info.description}</p>

                                <div className='sb-row'>
                                    <label className='sb-field sb-field--wide'>
                                        <span>Market</span>
                                        <select
                                            value={settings.symbol}
                                            disabled={is_running}
                                            onChange={event => patch({ symbol: event.target.value })}
                                        >
                                            {!markets?.length && (
                                                <option value=''>{is_logged_in ? 'Loading markets…' : 'Sign in to load markets'}</option>
                                            )}
                                            {(markets ?? []).map(item => (
                                                <option key={item.symbol} value={item.symbol}>
                                                    {item.name} ({item.symbol})
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    <label className='sb-field'>
                                        <span>Account mode</span>
                                        <select
                                            value={settings.account_mode}
                                            disabled={is_running}
                                            onChange={event => patch({ account_mode: event.target.value as TSpeedAccountMode })}
                                        >
                                            <option value='auto'>Active account</option>
                                            <option value='demo'>Demo account only</option>
                                            <option value='real'>Real account only</option>
                                        </select>
                                    </label>
                                </div>

                                <div className='sb-legs'>
                                    <div className='sb-leg is-a'>
                                        <span className='sb-tag'>
                                            {settings.strategy === 'independent' ? 'TRADED CONTRACT' : settings.strategy === 'both' && settings.both_relation === 'together' ? 'DIRECTION A' : 'INITIAL CONTRACT'}
                                        </span>
                                        {renderContractSelect('a', settings.strategy === 'both' && settings.both_relation === 'together' ? 'Direction A' : 'Initial contract')}
                                        {renderContractParams('a')}
                                    </div>
                                    {usesSecondContract(settings) && (
                                        <div className='sb-leg is-b'>
                                            <span className='sb-tag'>
                                                {settings.strategy === 'both' && settings.both_relation === 'together' ? 'DIRECTION B' : 'RECOVERY CONTRACT'}
                                            </span>
                                            {renderContractSelect(
                                                'b',
                                                settings.strategy === 'both' && settings.both_relation === 'together' ? 'Direction B' : 'Recovery contract'
                                            )}
                                            {renderContractParams('b')}
                                        </div>
                                    )}
                                </div>

                                {settings.strategy === 'both' && (
                                    <div className='sb-relation'>
                                        <span className='sb-label'>BOTH-DIRECTION RELATIONSHIP</span>
                                        <div className='sb-relation__options' role='radiogroup' aria-label='Both-direction relationship'>
                                            <button
                                                type='button'
                                                role='radio'
                                                aria-checked={settings.both_relation === 'together'}
                                                className={`sb-choice ${settings.both_relation === 'together' ? 'is-active' : ''}`}
                                                disabled={is_running}
                                                onClick={() => patch({ both_relation: 'together' as TBothRelation })}
                                            >
                                                Buy both together
                                                <small>Direction A and B are bought on the same eligible tick.</small>
                                            </button>
                                            <button
                                                type='button'
                                                role='radio'
                                                aria-checked={settings.both_relation === 'recovery'}
                                                className={`sb-choice ${settings.both_relation === 'recovery' ? 'is-active' : ''}`}
                                                disabled={is_running}
                                                onClick={() => patch({ both_relation: 'recovery' as TBothRelation })}
                                            >
                                                Recovery relationship
                                                <small>Direction A first. Direction B after a loss, until a win resets the cycle.</small>
                                            </button>
                                        </div>
                                        <p className='sb-muted sb-small'>
                                            Speed Bot executes only the relation you select. It never assumes that two contracts are a hedge.
                                        </p>
                                    </div>
                                )}

                                <div className='sb-row'>
                                    <label className='sb-field'>
                                        <span>Duration</span>
                                        <input
                                            type='number'
                                            min='1'
                                            step='1'
                                            value={settings.duration}
                                            disabled={is_running}
                                            onChange={event => patch({ duration: event.target.value })}
                                        />
                                    </label>
                                    <label className='sb-field'>
                                        <span>Duration unit</span>
                                        <select
                                            value={settings.duration_unit}
                                            disabled={is_running}
                                            onChange={event => patchWithFit({ duration_unit: event.target.value as TDurationUnit })}
                                        >
                                            {SPEED_DURATION_UNITS.map(unit => (
                                                <option key={unit.value} value={unit.value}>
                                                    {unit.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    <label className='sb-field'>
                                        <span>Maximum concurrent contracts</span>
                                        <input
                                            type='number'
                                            min='1'
                                            max='50'
                                            step='1'
                                            value={settings.max_concurrent}
                                            disabled={is_running}
                                            onChange={event => patch({ max_concurrent: event.target.value })}
                                        />
                                    </label>
                                </div>

                                <p className='sb-panel__note'>
                                    Live contract list for {settings.symbol || 'the selected market'}:
                                    {catalog_loading
                                        ? ' loading…'
                                        : catalog.length
                                          ? ` ${catalog.length} contract type${catalog.length === 1 ? '' : 's'} offered.`
                                          : ' not loaded. Sign in and select a market.'}
                                </p>
                                {unavailable.length > 0 && (
                                    <div className='sb-unavailable'>
                                        <span>Not offered for this market:</span>
                                        <div>
                                            {unavailable.map(item => (
                                                <button key={item.contract_type} type='button' disabled title={`${item.category} is not offered for ${settings.symbol}`}>
                                                    {item.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </section>

                        {/* Martingale and recovery */}
                        <section className='sb-panel'>
                            <div className='sb-panel__head'>
                                <div>
                                    <span className='sb-step'>02</span>
                                    <h2>Martingale and recovery engine</h2>
                                </div>
                                <span className='sb-hint'>Checked before every purchase</span>
                            </div>
                            <div className='sb-panel__body'>
                                <div className='sb-row'>
                                    <label className='sb-field'>
                                        <span>Initial stake ({active_currency})</span>
                                        <input
                                            type='number'
                                            min='0.01'
                                            step='0.01'
                                            value={settings.initial_stake}
                                            disabled={is_running}
                                            onChange={event => patch({ initial_stake: event.target.value })}
                                        />
                                    </label>
                                    {usesSecondContract(settings) && (
                                        <label className='sb-field'>
                                            <span>Recovery stake, Martingale off ({active_currency})</span>
                                            <input
                                                type='number'
                                                min='0.01'
                                                step='0.01'
                                                value={settings.recovery_stake}
                                                disabled={is_running}
                                                onChange={event => patch({ recovery_stake: event.target.value })}
                                            />
                                        </label>
                                    )}
                                    <label className='sb-field'>
                                        <span>Maximum total exposure ({active_currency})</span>
                                        <input
                                            type='number'
                                            min='0.01'
                                            step='0.01'
                                            value={settings.max_total_exposure}
                                            disabled={is_running}
                                            onChange={event => patch({ max_total_exposure: event.target.value })}
                                        />
                                    </label>
                                </div>

                                <label className='sb-switch'>
                                    <input
                                        type='checkbox'
                                        checked={settings.martingale_enabled}
                                        disabled={is_running}
                                        onChange={event => patch({ martingale_enabled: event.target.checked })}
                                    />
                                    <span className='sb-switch__track' aria-hidden='true' />
                                    <span>
                                        <strong>Enable Martingale recovery</strong>
                                        <small>
                                            {settings.martingale_enabled
                                                ? 'After a settled loss, the next trade uses the initial stake times the multiplier.'
                                                : 'Off. Every trade uses the initial stake or the fixed recovery stake.'}
                                        </small>
                                    </span>
                                </label>

                                <div className='sb-multiplier'>
                                    <span className='sb-label'>RECOVERY MULTIPLIER</span>
                                    <div className='sb-multiplier__row'>
                                        {MULTIPLIER_PRESETS.map(preset => (
                                            <button
                                                key={preset}
                                                type='button'
                                                className={`sb-preset ${settings.recovery_multiplier === preset ? 'is-active' : ''}`}
                                                disabled={is_running || !settings.martingale_enabled}
                                                onClick={() => patch({ recovery_multiplier: preset })}
                                            >
                                                {preset}x
                                            </button>
                                        ))}
                                        <label className='sb-field sb-field--custom'>
                                            <span>Custom</span>
                                            <input
                                                type='number'
                                                min='1'
                                                max='20'
                                                step='0.1'
                                                value={settings.recovery_multiplier}
                                                disabled={is_running || !settings.martingale_enabled}
                                                onChange={event => patch({ recovery_multiplier: event.target.value })}
                                            />
                                        </label>
                                    </div>
                                </div>

                                <div className='sb-row'>
                                    <label className='sb-field'>
                                        <span>Maximum recovery steps</span>
                                        <input
                                            type='number'
                                            min='0'
                                            step='1'
                                            value={settings.max_recovery_steps}
                                            disabled={is_running}
                                            onChange={event => patch({ max_recovery_steps: event.target.value })}
                                        />
                                    </label>
                                    <label className='sb-field'>
                                        <span>Maximum recovery stake ({active_currency}, 0 = no cap)</span>
                                        <input
                                            type='number'
                                            min='0'
                                            step='0.01'
                                            value={settings.max_recovery_stake}
                                            disabled={is_running}
                                            onChange={event => patch({ max_recovery_stake: event.target.value })}
                                        />
                                    </label>
                                </div>

                                <div className='sb-checks'>
                                    <label className='sb-check'>
                                        <input
                                            type='checkbox'
                                            checked={settings.reset_after_win}
                                            disabled={is_running}
                                            onChange={event => patch({ reset_after_win: event.target.checked })}
                                        />
                                        <span>Reset after a winning recovery trade</span>
                                    </label>
                                    <label className='sb-check'>
                                        <input
                                            type='checkbox'
                                            checked={settings.fixed_recovery}
                                            disabled={is_running || !settings.martingale_enabled}
                                            onChange={event => patch({ fixed_recovery: event.target.checked })}
                                        />
                                        <span>Fixed recovery stake (no multiplier)</span>
                                    </label>
                                    <label className='sb-check'>
                                        <input
                                            type='checkbox'
                                            checked={settings.continue_after_consecutive_losses}
                                            disabled={is_running}
                                            onChange={event => patch({ continue_after_consecutive_losses: event.target.checked })}
                                        />
                                        <span>Continue recovery after consecutive losses</span>
                                    </label>
                                    <label className='sb-check'>
                                        <input
                                            type='checkbox'
                                            checked={settings.stop_after_max_steps}
                                            disabled={is_running}
                                            onChange={event => patch({ stop_after_max_steps: event.target.checked })}
                                        />
                                        <span>Stop the bot after the maximum recovery steps</span>
                                    </label>
                                </div>

                                <div className='sb-progression'>
                                    <div className='sb-progression__head'>
                                        <div>
                                            <span className='sb-label'>LIVE STAKE PROGRESSION</span>
                                            <strong>Projected exposure {formatMoney(projected_exposure, active_currency)}</strong>
                                        </div>
                                        <small>Starting stake {formatMoney(parsePositive(settings.initial_stake) || 0, active_currency)} · Multiplier {settings.martingale_enabled && !settings.fixed_recovery ? `${numberOr(settings.recovery_multiplier, 1)}x` : 'off'}</small>
                                    </div>
                                    {settings.strategy === 'independent' && !martingale_active_now ? (
                                        <p className='sb-muted sb-small'>Independent trading with Martingale off uses the initial stake only. Turn on Martingale to grow the stake after settled losses.</p>
                                    ) : (
                                        <div className='sb-progression__list'>
                                            {progression.map(row => (
                                                <div key={row.step} className={`sb-progression__row ${(stats?.recovery_step ?? 0) === row.step ? 'is-current' : ''}`}>
                                                    <span className='sb-progression__step'>{row.step === 0 ? 'START' : `STEP ${row.step}`}</span>
                                                    <span className='sb-progression__contract'>
                                                        {row.contract_a}
                                                        {row.contract_b ? ` + ${row.contract_b}` : ''}
                                                    </span>
                                                    <strong>
                                                        {formatMoney(row.stake_a, active_currency)}
                                                        {row.contract_b ? ` + ${formatMoney(row.stake_b, active_currency)}` : ''}
                                                    </strong>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    <p className='sb-muted sb-small'>
                                        Projected total exposure across all steps: {formatMoney(projected_exposure, active_currency)}. Each order is checked against your maximum total exposure, account balance and Deriv limits.
                                    </p>
                                </div>
                            </div>
                        </section>

                        {/* Limits and notifications */}
                        <section className='sb-panel'>
                            <div className='sb-panel__head'>
                                <div>
                                    <span className='sb-step'>03</span>
                                    <h2>Take profit, stop loss and notifications</h2>
                                </div>
                                <span className='sb-hint'>Based on real settled results</span>
                            </div>
                            <div className='sb-panel__body'>
                                <div className='sb-row'>
                                    <label className='sb-field'>
                                        <span>Session take profit ({active_currency})</span>
                                        <input type='number' min='0' step='0.01' value={settings.take_profit} disabled={is_running} onChange={event => patch({ take_profit: event.target.value })} />
                                    </label>
                                    <label className='sb-field'>
                                        <span>Session stop loss ({active_currency})</span>
                                        <input type='number' min='0' step='0.01' value={settings.stop_loss} disabled={is_running} onChange={event => patch({ stop_loss: event.target.value })} />
                                    </label>
                                </div>
                                <div className='sb-row'>
                                    <label className='sb-field'>
                                        <span>Daily take profit ({active_currency})</span>
                                        <input type='number' min='0' step='0.01' value={settings.daily_take_profit} disabled={is_running} onChange={event => patch({ daily_take_profit: event.target.value })} />
                                    </label>
                                    <label className='sb-field'>
                                        <span>Daily stop loss ({active_currency})</span>
                                        <input type='number' min='0' step='0.01' value={settings.daily_stop_loss} disabled={is_running} onChange={event => patch({ daily_stop_loss: event.target.value })} />
                                    </label>
                                </div>
                                <div className='sb-row'>
                                    <label className='sb-field'>
                                        <span>Maximum consecutive losses</span>
                                        <input type='number' min='0' step='1' value={settings.max_consecutive_losses} disabled={is_running} onChange={event => patch({ max_consecutive_losses: event.target.value })} />
                                    </label>
                                    <label className='sb-field'>
                                        <span>Maximum trades</span>
                                        <input type='number' min='0' step='1' value={settings.max_trades} disabled={is_running} onChange={event => patch({ max_trades: event.target.value })} />
                                    </label>
                                </div>
                                <p className='sb-muted sb-small'>Set a limit to 0 to turn it off. Maximum total exposure is set in the recovery panel.</p>

                                <div className='sb-meters'>
                                    <div className='sb-meter'>
                                        <div>
                                            <span>Session P/L</span>
                                            <strong className={session_pnl > 0 ? 'is-up' : session_pnl < 0 ? 'is-down' : ''}>
                                                {formatMoney(session_pnl, active_currency)}
                                            </strong>
                                        </div>
                                        <div className='sb-meter__tracks'>
                                            <div className='sb-meter__track is-loss'>
                                                <i style={{ width: `${session_loss_use}%` }} />
                                            </div>
                                            <div className='sb-meter__track is-profit'>
                                                <i style={{ width: `${session_profit_use}%` }} />
                                            </div>
                                        </div>
                                        <small>
                                            Stop loss {formatMoney(sl_num, active_currency)} · Take profit {formatMoney(tp_num, active_currency)}
                                        </small>
                                    </div>
                                    <div className='sb-meter'>
                                        <div>
                                            <span>Daily P/L</span>
                                            <strong className={daily_pnl > 0 ? 'is-up' : daily_pnl < 0 ? 'is-down' : ''}>
                                                {formatMoney(daily_pnl, active_currency)}
                                            </strong>
                                        </div>
                                        <div className='sb-meter__tracks'>
                                            <div className='sb-meter__track is-loss'>
                                                <i style={{ width: `${daily_loss_use}%` }} />
                                            </div>
                                            <div className='sb-meter__track is-profit'>
                                                <i style={{ width: `${daily_profit_use}%` }} />
                                            </div>
                                        </div>
                                        <small>
                                            Daily stop loss {formatMoney(daily_sl_num, active_currency)} · Daily take profit {formatMoney(daily_tp_num, active_currency)}
                                        </small>
                                    </div>
                                </div>

                                <div className='sb-notify-settings'>
                                    <label className='sb-check'>
                                        <input type='checkbox' checked={settings.win_sound} onChange={event => patch({ win_sound: event.target.checked })} />
                                        <span>Win sounds</span>
                                    </label>
                                    <label className='sb-check'>
                                        <input type='checkbox' checked={settings.take_profit_sound} onChange={event => patch({ take_profit_sound: event.target.checked })} />
                                        <span>Take Profit sounds</span>
                                    </label>
                                    <label className='sb-check'>
                                        <input type='checkbox' checked={settings.loss_sound} onChange={event => patch({ loss_sound: event.target.checked })} />
                                        <span>Loss sounds</span>
                                    </label>
                                    <label className='sb-check'>
                                        <input type='checkbox' checked={settings.animations_enabled} onChange={event => patch({ animations_enabled: event.target.checked })} />
                                        <span>Win, loss and Take Profit animations</span>
                                    </label>
                                    <label className='sb-check'>
                                        <input type='checkbox' checked={settings.desktop_notifications} onChange={requestDesktopNotifications} />
                                        <span>Desktop notifications</span>
                                    </label>
                                    <label className='sb-volume'>
                                        <span>Notification volume</span>
                                        <input
                                            type='range'
                                            min='0'
                                            max='100'
                                            step='5'
                                            value={Math.round(numberOr(settings.volume, 0.5) * 100)}
                                            style={{ '--sb-fill': `${Math.round(numberOr(settings.volume, 0.5) * 100)}%` } as React.CSSProperties}
                                            onChange={event => patch({ volume: String(Number(event.target.value) / 100) })}
                                        />
                                        <b>{Math.round(numberOr(settings.volume, 0.5) * 100)}%</b>
                                    </label>
                                    <label className='sb-volume sb-volume--select'>
                                        <span>Notification duration</span>
                                        <select
                                            value={settings.notification_duration}
                                            aria-label='Notification duration'
                                            onChange={event => patch({ notification_duration: event.target.value })}
                                        >
                                            <option value='2'>2 seconds</option>
                                            <option value='3'>3 seconds</option>
                                            <option value='5'>5 seconds</option>
                                            <option value='8'>8 seconds</option>
                                            <option value='10'>10 seconds</option>
                                            <option value='15'>15 seconds</option>
                                        </select>
                                    </label>
                                </div>
                            </div>
                        </section>
                    </div>

                    <div className='sb-col sb-col--monitor'>
                        {/* Live market monitor */}
                        <section className='sb-panel sb-market'>
                            <div className='sb-panel__head'>
                                <div>
                                    <span className='sb-step'>04</span>
                                    <h2>Live market monitor</h2>
                                </div>
                                <span className={`sb-chip is-mini ${telemetry?.ws_status === 'live' ? 'is-live' : 'is-off'}`}>
                                    <i className='sb-dot' /> {telemetry?.ws_status === 'live' ? 'LIVE FEED' : (telemetry?.ws_status ?? 'IDLE').toUpperCase()}
                                </span>
                            </div>
                            <div className='sb-panel__body'>
                                <div className='sb-market__top'>
                                    <div>
                                        <span className='sb-label'>SELECTED MARKET</span>
                                        <strong>{market_name}</strong>
                                        <small>{settings.symbol} · {current_market?.market_label ?? 'Deriv market'}</small>
                                    </div>
                                    <div className='sb-digit' aria-label='Last digit'>
                                        <span>LAST DIGIT</span>
                                        <strong>{market?.last_digit ?? '—'}</strong>
                                    </div>
                                </div>
                                <div className='sb-price'>
                                    <span>{formatDecimal(market?.price, 4)}</span>
                                    <b className={`is-${market?.direction ?? 'none'}`}>
                                        {market?.direction === 'up' ? '▲ UP' : market?.direction === 'down' ? '▼ DOWN' : market?.direction === 'flat' ? '◆ FLAT' : '— WAITING'}
                                    </b>
                                </div>
                                <dl className='sb-market__rows'>
                                    <div>
                                        <dt>Tick received</dt>
                                        <dd>{formatTime(market?.tick_time)}</dd>
                                    </div>
                                    <div>
                                        <dt>Feed age</dt>
                                        <dd>{tick_age === null ? '—' : `${(tick_age / 1000).toFixed(0)} s ago`}</dd>
                                    </div>
                                    <div>
                                        <dt>Tick latency</dt>
                                        <dd>{telemetry?.tick_latency_ms === null || telemetry?.tick_latency_ms === undefined ? '—' : `${telemetry.tick_latency_ms} ms`}</dd>
                                    </div>
                                    <div>
                                        <dt>Bot processing time</dt>
                                        <dd>{telemetry?.internal_ms === null || telemetry?.internal_ms === undefined ? '—' : `${telemetry.internal_ms} ms`}</dd>
                                    </div>
                                    <div>
                                        <dt>Deriv quote time</dt>
                                        <dd>{telemetry?.proposal_ms === null || telemetry?.proposal_ms === undefined ? '—' : `${telemetry.proposal_ms} ms`}</dd>
                                    </div>
                                    <div>
                                        <dt>Deriv purchase time</dt>
                                        <dd>{telemetry?.buy_ack_ms === null || telemetry?.buy_ack_ms === undefined ? '—' : `${telemetry.buy_ack_ms} ms`}</dd>
                                    </div>
                                    <div>
                                        <dt>Tick to confirmation</dt>
                                        <dd>{telemetry?.total_ms === null || telemetry?.total_ms === undefined ? '—' : `${telemetry.total_ms} ms`}</dd>
                                    </div>
                                    <div>
                                        <dt>Current strategy</dt>
                                        <dd>{strategy_info.short}</dd>
                                    </div>
                                    <div>
                                        <dt>Next trade direction</dt>
                                        <dd className='is-accent'>{next_labels.join(' + ') || '—'}</dd>
                                    </div>
                                    <div>
                                        <dt>Execution status</dt>
                                        <dd>{phase === 'running' ? 'Running' : phase === 'stopping' ? 'Stopping' : phase === 'stopped' ? 'Stopped' : phase === 'error' ? 'Error' : 'Ready'}</dd>
                                    </div>
                                </dl>
                            </div>
                        </section>

                        {/* Tick counters */}
                        <section className='sb-panel sb-ticks'>
                            <div className='sb-panel__head'>
                                <div>
                                    <span className='sb-step'>05</span>
                                    <h2>Tick execution counters</h2>
                                </div>
                                <span className='sb-hint'>Unique ticks only</span>
                            </div>
                            <div className='sb-panel__body'>
                                <div className='sb-tick-grid'>
                                    <div><span>Execution speed</span><strong>{speed_info.label}</strong></div>
                                    <div><span>Ticks received</span><strong>{ticks?.received ?? 0}</strong></div>
                                    <div><span>Ticks skipped (speed mode)</span><strong>{ticks?.skipped_speed ?? 0}</strong></div>
                                    <div><span>Last evaluated tick</span><strong>{ticks?.last_evaluated_tick ? `#${ticks.last_evaluated_tick}` : '—'}</strong></div>
                                    <div><span>Ticks skipped (limit full)</span><strong>{ticks?.skipped_overload ?? 0}</strong></div>
                                    <div><span>Ticks skipped (recovery wait)</span><strong>{ticks?.skipped_recovery ?? 0}</strong></div>
                                    <div><span>Ticks evaluated</span><strong>{ticks?.evaluated ?? 0}</strong></div>
                                    <div><span>Purchase attempts</span><strong>{ticks?.attempts ?? 0}</strong></div>
                                    <div><span>Successful purchases</span><strong>{ticks?.bought ?? 0}</strong></div>
                                    <div><span>Failed quotes or buys</span><strong>{ticks?.failed ?? 0}</strong></div>
                                    <div><span>Duplicate ticks ignored</span><strong>{ticks?.duplicates_ignored ?? 0}</strong></div>
                                </div>
                                <p className='sb-muted sb-small'>
                                    The engine skips the number of ticks in the selected speed mode, then evaluates the next tick at once. A purchase starts only when the contract limit, balance, exposure and recovery limits allow it. Delayed or skipped opportunities are counted above and shown in the feed. Bot processing time and Deriv network time are measured separately.
                                </p>
                            </div>
                        </section>

                        {/* Live Martingale monitor */}
                        <section className='sb-panel sb-martingale' aria-label='Live Martingale monitor'>
                            <div className='sb-panel__head'>
                                <div>
                                    <span className='sb-step'>MG</span>
                                    <h2>Live Martingale monitor</h2>
                                </div>
                                <span className={`sb-chip is-mini ${martingale_active_now ? 'is-live' : 'is-off'}`}>
                                    <i className='sb-dot' />{' '}
                                    {martingale_on ? (martingale_active_now ? 'MARTINGALE ACTIVE' : 'ENABLED FIXED') : 'MARTINGALE DISABLED'}
                                </span>
                            </div>
                            <div className='sb-panel__body'>
                                <div className='sb-stats-grid'>
                                    <div><span>Martingale status</span><strong className={martingale_on ? 'is-accent' : ''}>{martingale_on ? 'ENABLED' : 'DISABLED'}</strong><small>From the trading engine</small></div>
                                    <div><span>Initial stake</span><strong>{formatMoney(martingale_initial, active_currency)}</strong><small>Step 0 stake</small></div>
                                    <div><span>Current stake</span><strong>{formatMoney(martingale_current_stake, active_currency)}</strong><small>Stake for the next trade</small></div>
                                    <div><span>Next recovery stake</span><strong>{formatMoney(martingale_next_stake, active_currency)}</strong><small>If the next trade settles as a loss</small></div>
                                    <div><span>Current recovery step</span><strong>{martingale_step} / {martingale_max_steps}</strong><small>Settled losses drive the step</small></div>
                                    <div><span>Configured multiplier</span><strong>{martingale_multiplier}x</strong><small>{martingale_active_now ? 'Applied at each step' : 'Multiplier not active'}</small></div>
                                    <div><span>Consecutive losses</span><strong className={martingale_losses > 0 ? 'is-down' : ''}>{martingale_losses}</strong><small>Settled losing cycles</small></div>
                                    <div><span>Last settled result</span><strong className={martingale_last_result === 'win' ? 'is-up' : martingale_last_result === 'loss' ? 'is-down' : ''}>{martingale_last_result === 'win' ? 'WIN' : martingale_last_result === 'loss' ? 'LOSS' : '—'}</strong><small>{martingale_last_profit !== null ? formatMoney(martingale_last_profit, active_currency) : 'No settled contract yet'}</small></div>
                                    <div><span>Maximum recovery steps</span><strong>{martingale_max_steps}</strong><small>Bot stops at the limit</small></div>
                                    <div><span>Maximum recovery stake</span><strong>{martingale_max_stake > 0 ? formatMoney(martingale_max_stake, active_currency) : 'No cap'}</strong><small>{martingale_max_stake > 0 ? 'Recovery stops above this stake' : 'Recovery follows your stake and multiplier'}</small></div>
                                </div>
                            </div>
                        </section>

                        {/* Live trading statistics */}
                        <section className='sb-panel'>
                            <div className='sb-panel__head'>
                                <div>
                                    <span className='sb-step'>06</span>
                                    <h2>Live trading statistics</h2>
                                </div>
                                <span className='sb-hint'>{snapshot?.phase === 'running' ? 'Session live' : 'Session ready'}</span>
                            </div>
                            <div className='sb-panel__body'>
                                <div className='sb-stats-grid'>
                                    <div><span>Total trades</span><strong>{stats?.total_trades ?? 0}</strong><small>{stats?.settled_trades ?? 0} settled</small></div>
                                    <div><span>Winning trades</span><strong className='is-up'>{stats?.winning_trades ?? 0}</strong><small>Real settled wins</small></div>
                                    <div><span>Losing trades</span><strong className='is-down'>{stats?.losing_trades ?? 0}</strong><small>Real settled losses</small></div>
                                    <div><span>Win rate</span><strong>{stats?.win_rate ?? 0}%</strong><small>Wins / settled trades</small></div>
                                    <div><span>Current stake</span><strong>{formatMoney(stats?.current_stake ?? 0, active_currency)}</strong><small>Next trade stake</small></div>
                                    <div><span>Recovery step</span><strong>{stats?.recovery_step ?? 0}{settings.strategy !== 'independent' || martingale_active_now ? ` / ${settings.max_recovery_steps}` : ''}</strong><small>{snapshot?.recovery_status ?? 'Initial trade'}</small></div>
                                    <div><span>Realized P/L</span><strong className={(stats?.realized_pnl ?? 0) >= 0 ? 'is-up' : 'is-down'}>{formatMoney(stats?.realized_pnl ?? 0, active_currency)}</strong><small>This session</small></div>
                                    <div><span>Session P/L</span><strong className={session_pnl >= 0 ? 'is-up' : 'is-down'}>{formatMoney(session_pnl, active_currency)}</strong><small>Daily {formatMoney(daily_pnl, active_currency)}</small></div>
                                    <div><span>Current streak</span><strong className={streak > 0 ? 'is-up' : streak < 0 ? 'is-down' : ''}>{streak > 0 ? `W${streak}` : streak < 0 ? `L${Math.abs(streak)}` : '—'}</strong><small>{streak_text}</small></div>
                                    <div><span>Active contracts</span><strong className={active_contracts > 0 ? 'is-accent' : ''}>{active_contracts}</strong><small>Limit {settings.max_concurrent}</small></div>
                                </div>
                            </div>
                        </section>

                        {/* Assistant */}
                        <section className='sb-panel sb-assistant'>
                            <div className='sb-panel__head'>
                                <div>
                                    <span className='sb-step'>07</span>
                                    <h2>Intelligent assistant</h2>
                                </div>
                                <span className='sb-hint'>Status only. No predictions.</span>
                            </div>
                            <div className='sb-panel__body'>
                                <ul className='sb-assistant__list'>
                                    {notes.map((note, index) => (
                                        <li key={`${note.tone}-${index}`} className={`is-${note.tone}`}>
                                            <i aria-hidden='true' />
                                            <span>{note.text}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        </section>
                    </div>
                </div>

                {/* Recent transactions */}
                <div className='sb-bottom-grid'>
                    <section className='sb-panel sb-recent' aria-label='Recent transactions'>
                        <div className='sb-panel__head'>
                            <div>
                                <span className='sb-step'>08</span>
                                <h2>Recent transactions</h2>
                            </div>
                            <div className='sb-panel__tools sb-recent__tools'>
                                <span className='sb-hint'>{active_contracts} active · {cards.length} total</span>
                                <button
                                    type='button'
                                    className='sb-btn sb-btn--ghost sb-btn--small'
                                    onClick={() => setHistoryOpen(true)}
                                >
                                    SEE ALL <span aria-hidden='true'>→</span>
                                </button>
                                <button
                                    type='button'
                                    className='sb-btn sb-btn--ghost sb-btn--small'
                                    onClick={() => setConfirmRecent(true)}
                                >
                                    CLEAR RECENT
                                </button>
                            </div>
                        </div>
                        <div className='sb-panel__body'>
                            {transactions.length === 0 ? (
                                <div className='sb-empty'>
                                    <span className='sb-empty__icon'>◎</span>
                                    <strong>No transactions yet</strong>
                                    <p>Start the bot. Each confirmed Deriv contract appears here as a compact row with its real stake, profit or loss and execution time.</p>
                                </div>
                            ) : (
                                <>
                                    <TransactionHead />
                                    <div className='sb-tx-list' role='list'>
                                        {transactions.map(card => (
                                            <TransactionRow key={card.id} card={card} currency={active_currency} />
                                        ))}
                                    </div>
                                </>
                            )}
                        </div>
                    </section>
                </div>

                <footer className='sb-foot'>
                    <span>Speed Bot uses the shared Deriv WebSocket, live ticks and real contract settlements. It never shows fake trades or fake balances.</span>
                    <span>Automated trading carries risk. You can lose your stake. Check your limits before you start.</span>
                </footer>
            </div>

            {history_open && (
                <div className='sb-modal' role='dialog' aria-modal='true' aria-label='Complete transaction history'>
                    <div className='sb-modal__box sb-history'>
                        <header className='sb-history__head'>
                            <div>
                                <h3>Transaction history</h3>
                                <p>All confirmed transactions on this device for this account. Latest first.</p>
                            </div>
                            <button
                                type='button'
                                className='sb-history__close'
                                aria-label='Close transaction history'
                                onClick={() => setHistoryOpen(false)}
                            >
                                ×
                            </button>
                        </header>
                        <div className='sb-history__body'>
                            {transactions.length === 0 ? (
                                <p className='sb-history__empty'>No transactions yet.</p>
                            ) : (
                                <div role='list'>
                                    <TransactionHead />
                                    <div className='sb-tx-list sb-tx-list--history'>
                                        {transactions.map(card => (
                                            <TransactionRow key={`h-${card.id}`} card={card} currency={active_currency} detailed />
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                        <footer className='sb-history__foot'>
                            <button
                                type='button'
                                className='sb-btn sb-btn--ghost sb-btn--small'
                                onClick={() => {
                                    setHistoryOpen(false);
                                    setConfirmClear(true);
                                }}
                            >
                                CLEAR HISTORY
                            </button>
                            <button
                                type='button'
                                className='sb-btn sb-btn--ghost sb-btn--small'
                                onClick={() => setHistoryOpen(false)}
                            >
                                CLOSE
                            </button>
                        </footer>
                    </div>
                </div>
            )}

            {confirm_recent && (
                <div className='sb-modal' role='dialog' aria-modal='true' aria-label='Clear recent transactions'>
                    <div className='sb-modal__box sb-modal__box--neutral'>
                        <h3>Clear recent transactions?</h3>
                        <p>
                            Completed trade cards and the displayed session statistics are removed. The local Speed Bot
                            transaction history on this device is cleared too. Open contracts stay monitored. The bot
                            keeps running. Your configuration and any active Martingale recovery step are kept. Official
                            Deriv account transactions and statements are not deleted.
                        </p>
                        <div className='sb-modal__actions'>
                            <button type='button' className='sb-btn sb-btn--stop' onClick={handleClearRecent}>
                                CLEAR RECENT TRANSACTIONS
                            </button>
                            <button type='button' className='sb-btn sb-btn--ghost' onClick={() => setConfirmRecent(false)}>
                                CANCEL
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {confirm_clear && (
                <div className='sb-modal' role='dialog' aria-modal='true' aria-label='Clear history'>
                    <div className='sb-modal__box sb-modal__box--neutral'>
                        <h3>Clear local trading history?</h3>
                        <p>
                            Open contracts stay monitored. Your bot configuration is kept. When no contract is open,
                            recovery steps and the last trades are also reset. This clears the Freebuff display and local
                            page data only. Official Deriv account transactions and statements are not deleted.
                        </p>
                        <div className='sb-modal__actions'>
                            <button
                                type='button'
                                className='sb-btn sb-btn--ghost'
                                onClick={() => handleClearHistory('session')}
                            >
                                CLEAR CURRENT SESSION
                            </button>
                            <button
                                type='button'
                                className='sb-btn sb-btn--stop'
                                onClick={() => handleClearHistory('all')}
                            >
                                CLEAR ALL LOCAL HISTORY
                            </button>
                            <button type='button' className='sb-btn sb-btn--ghost' onClick={() => setConfirmClear(false)}>
                                CANCEL
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {confirm_real && (
                <div className='sb-modal' role='dialog' aria-modal='true' aria-label='Confirm real-money trading'>
                    <div className='sb-modal__box'>
                        <span className='sb-modal__badge'>REAL ACCOUNT</span>
                        <h3>Start Speed Bot with real money?</h3>
                        <p>
                            Account {loginid} is a real account. The bot can buy real Deriv contracts automatically and can lose real money.
                            Your configured stake, exposure and loss limits will be checked before each order.
                        </p>
                        <dl>
                            <div><dt>Market</dt><dd>{settings.symbol}</dd></div>
                            <div><dt>Strategy</dt><dd>{strategy_info.short}</dd></div>
                            <div><dt>Next stake</dt><dd>{formatMoney(stats?.current_stake ?? (parsePositive(settings.initial_stake) || 0), active_currency)}</dd></div>
                            <div><dt>Maximum total exposure</dt><dd>{formatMoney(numberOr(settings.max_total_exposure), active_currency)}</dd></div>
                        </dl>
                        <div className='sb-modal__actions'>
                            <button type='button' className='sb-btn sb-btn--ghost' onClick={() => setConfirmReal(false)}>
                                Cancel
                            </button>
                            <button type='button' className='sb-btn sb-btn--halt' onClick={() => void doStart()} disabled={busy_action !== null}>
                                I understand, start real trading
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
};

export default SpeedBot;
