import React from 'react';
import { api_base } from '@/external/bot-skeleton';
import { useStore } from '@/hooks/useStore';
import { localize } from '@deriv-com/translations';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import {
    defaultBarrierFor,
    formatDecimal,
    formatMoney,
    getPair,
    resolveOptionId,
    TContractOption,
    TDurationUnit,
    validatePairCompatibility,
} from '@/pages/auto-hedger/hedger-model';
import { groupSpeedContracts } from '@/pages/speed-bot/speed-bot-model';
import {
    fetchContractCatalog,
    AdaptiveHedgeEngine,
    TAdaptiveAccount,
    TAdaptiveCard,
    TAdaptiveNotice,
    TAdaptiveSnapshot,
} from './adaptive-hedge-engine';
import {
    adaptiveDefaultsForOption,
    adaptiveSide,
    ADAPTIVE_MODES,
    AMBIGUITY_RULES,
    fitAdaptiveDuration,
    loadAdaptiveSettings,
    progressiveRecoveryRows,
    saveAdaptiveSettings,
    stakeForSide,
    TAdaptiveAccountMode,
    TAdaptiveMode,
    TAdaptiveSettings,
    TAmbiguityRule,
    TDirection,
    toHedgerSettings,
    validateAdaptiveSettings,
} from './adaptive-hedge-model';
import './adaptive-hedge.scss';

const DURATION_UNITS: Array<{ value: TDurationUnit; label: string }> = [
    { value: 't', label: 'Ticks' },
    { value: 's', label: 'Seconds' },
    { value: 'm', label: 'Minutes' },
    { value: 'h', label: 'Hours' },
    { value: 'd', label: 'Days' },
];

const MULTIPLIER_PRESETS = ['1.5', '2', '2.5', '3'];

const PARTICLES = Array.from({ length: 24 }, (_, index) => ({
    left: `${(index * 41 + 9) % 100}%`,
    top: `${(index * 57 + 5) % 100}%`,
    size: 2 + (index % 5),
    delay: `${(index % 9) * 0.8}s`,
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

let shared_audio: AudioContext | null = null;

const playTone = (kind: 'start' | 'win' | 'loss' | 'purchase' | 'stop' | 'error') => {
    if (typeof window === 'undefined') return;
    try {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        if (!shared_audio) shared_audio = new Ctor();
        const audio = shared_audio;
        const tones: Array<[number, number, number, OscillatorType]> =
            kind === 'win'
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
                gain.gain.exponentialRampToValueAtTime(0.14, now + start + 0.012);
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

const CARD_LABEL: Record<TAdaptiveCard['status'], string> = {
    open: 'OPEN',
    won: 'WON',
    lost: 'LOST',
    sold: 'SOLD',
    error: 'UNVERIFIED',
};

const cardTone = (status: TAdaptiveCard['status']): string =>
    status === 'won' ? 'is-win' : status === 'lost' || status === 'sold' ? 'is-loss' : status === 'open' ? 'is-live' : 'is-error';

const ContractPick = ({
    title,
    value,
    groups,
    disabled,
    onChange,
}: {
    title: string;
    value: string;
    groups: Array<{ category: string; options: TContractOption[] }>;
    disabled: boolean;
    onChange: (value: string) => void;
}) => (
    <label className='ah-field'>
        <span>{title}</span>
        <select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
            {groups.length === 0 && <option value={value}>{value}</option>}
            {groups.map(group => (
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

const SideParams = ({
    side,
    title,
    settings,
    catalog,
    disabled,
    patch,
}: {
    side: TDirection;
    title: string;
    settings: TAdaptiveSettings;
    catalog: TContractOption[];
    disabled: boolean;
    patch: (next: Partial<TAdaptiveSettings>) => void;
}) => {
    const option = adaptiveSide(settings, side, catalog);
    const barrier_key = side === 'A' ? 'barrier_a' : 'barrier_b';
    const prediction_key = side === 'A' ? 'prediction_a' : 'prediction_b';
    if (option.param_kind === 'barrier') {
        return (
            <label className='ah-field'>
                <span>
                    {title} barrier {option.second_barrier ? '(low, high)' : ''}
                </span>
                <input
                    type='text'
                    value={settings[barrier_key]}
                    disabled={disabled}
                    placeholder={option.second_barrier ? '-0.10, +0.10' : option.contract_type === 'LOWER' ? '-0.10' : '+0.10'}
                    onChange={event => patch({ [barrier_key]: event.target.value } as Partial<TAdaptiveSettings>)}
                />
            </label>
        );
    }
    if (option.param_kind === 'digit') {
        return (
            <label className='ah-field'>
                <span>{title} prediction digit</span>
                <input
                    type='number'
                    min='0'
                    max='9'
                    step='1'
                    value={settings[prediction_key]}
                    disabled={disabled}
                    onChange={event => patch({ [prediction_key]: event.target.value } as Partial<TAdaptiveSettings>)}
                />
            </label>
        );
    }
    if (option.param_kind === 'tick') {
        return (
            <label className='ah-field'>
                <span>{title} selected tick (1-10)</span>
                <input
                    type='number'
                    min='1'
                    max='10'
                    step='1'
                    value={settings[prediction_key]}
                    disabled={disabled}
                    onChange={event => patch({ [prediction_key]: event.target.value } as Partial<TAdaptiveSettings>)}
                />
            </label>
        );
    }
    return null;
};

const AdaptiveHedgeAI = () => {
    const session = useTradingSession();
    const store = useStore();
    const is_virtual = Boolean(store?.client?.is_virtual);
    const { markets, is_connected, is_logged_in, balance, currency, loginid } = session;
    const session_ref = React.useRef(session);
    session_ref.current = session;

    const [settings, setSettings] = React.useState<TAdaptiveSettings>(loadAdaptiveSettings);
    const [catalog, setCatalog] = React.useState<TContractOption[]>([]);
    const [catalog_loading, setCatalogLoading] = React.useState(false);
    const [snapshot, setSnapshot] = React.useState<TAdaptiveSnapshot | null>(null);
    const [notice, setNotice] = React.useState<{ kind: 'ok' | 'error' | 'info'; text: string } | null>(null);
    const [busy_action, setBusyAction] = React.useState<string | null>(null);
    const [popup, setPopup] = React.useState<TAdaptiveNotice | null>(null);
    const [confirm_real, setConfirmReal] = React.useState(false);
    const [confirm_clear, setConfirmClear] = React.useState(false);
    const engine_ref = React.useRef<AdaptiveHedgeEngine | null>(null);
    const lock_ref = React.useRef(false);
    const popup_timer = React.useRef<number | null>(null);
    const settings_ref = React.useRef(settings);
    settings_ref.current = settings;

    const patch = React.useCallback((next: Partial<TAdaptiveSettings>) => {
        setSettings(previous => ({ ...previous, ...next }));
        setNotice(null);
    }, []);

    React.useEffect(() => {
        saveAdaptiveSettings(settings);
    }, [settings]);

    React.useEffect(() => {
        if (!markets?.length) return;
        if (settings.symbol && markets.some(item => item.symbol === settings.symbol)) return;
        const preferred = markets.find(item => item.is_open) ?? markets[0];
        if (preferred) setSettings(previous => ({ ...previous, symbol: preferred.symbol }));
    }, [markets, settings.symbol]);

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

    // Keep selected contracts valid for the market and fit the duration.
    React.useEffect(() => {
        if (!catalog.length) return;
        setSettings(previous => {
            const resolved_a = resolveOptionId(previous.contract_a, catalog);
            const resolved_b = resolveOptionId(previous.contract_b, catalog);
            const has_a = catalog.some(option => option.id === resolved_a);
            const has_b = catalog.some(option => option.id === resolved_b);
            if (has_a && has_b) {
                const duration_patch = fitAdaptiveDuration(previous, catalog);
                if (resolved_a === previous.contract_a && resolved_b === previous.contract_b && !Object.keys(duration_patch).length) {
                    return previous;
                }
                return { ...previous, contract_a: resolved_a, contract_b: resolved_b, ...duration_patch };
            }
            const pick_a = !has_a ? catalog.find(option => option.id === 'CALL') ?? catalog[0] : null;
            const pick_b = !has_b
                ? catalog.find(option => option.id === 'PUT') ??
                  catalog.find(option => option.id !== (pick_a?.id ?? previous.contract_a)) ??
                  catalog[0]
                : null;
            const next: TAdaptiveSettings = {
                ...previous,
                contract_a: pick_a ? pick_a.id : resolved_a,
                contract_b: pick_b ? pick_b.id : resolved_b,
            };
            if (pick_a?.param_kind === 'barrier') next.barrier_a = defaultBarrierFor(pick_a);
            if (pick_b?.param_kind === 'barrier') next.barrier_b = defaultBarrierFor(pick_b);
            return { ...next, ...fitAdaptiveDuration(next, catalog) };
        });
    }, [catalog]);

    const groups = React.useMemo(() => groupSpeedContracts(catalog), [catalog]);
    const hedger_settings = React.useMemo(() => toHedgerSettings(settings), [settings]);
    const pair = React.useMemo(() => getPair(hedger_settings, catalog), [hedger_settings, catalog]);
    const compatibility = React.useMemo(() => validatePairCompatibility(hedger_settings, catalog), [hedger_settings, catalog]);
    const errors = validateAdaptiveSettings(settings, { is_connected, is_logged_in, balance, is_virtual, catalog });
    const mode_info = ADAPTIVE_MODES.find(mode => mode.value === settings.mode) ?? ADAPTIVE_MODES[0];
    const active_currency = snapshot?.account.currency || currency;
    const phase = snapshot?.phase ?? 'idle';
    const is_running = phase === 'discovering' || phase === 'following' || phase === 'reassessing' || phase === 'stopping';
    const stats = snapshot?.stats;
    const cards = snapshot?.cards ?? [];
    const log = snapshot?.log ?? [];
    const current_market = (markets ?? []).find(item => item.symbol === settings.symbol);
    const market_name = current_market?.name || settings.symbol || 'No market';
    const active_direction = stats?.active_direction ?? null;
    const winner = stats?.winner ?? null;
    const next_side = active_direction ?? 'A';
    const next_stake = stakeForSide(settings, next_side, stats?.recovery_step ?? 0);
    const progression = progressiveRecoveryRows(settings, next_side);

    // Which process step is active in the visual pipeline.
    const active_step = (() => {
        if (!snapshot || phase === 'idle') return -1;
        if (phase === 'reassessing' || stats?.reassessment_pending) return 3;
        if (phase === 'discovering') return 0;
        if (winner && (stats?.follow_trades ?? 0) === 0) return 1;
        if (phase === 'following' || phase === 'stopping') return 2;
        return 0;
    })();

    const makeAccount = (): TAdaptiveAccount => ({
        loginid,
        currency,
        is_virtual,
        getBalance: () => {
            const live = Number((api_base.account_info as { balance?: number } | undefined)?.balance);
            return Number.isFinite(live) ? live : Number(session_ref.current?.balance) || 0;
        },
    });

    const handleNotice = (next: TAdaptiveNotice) => {
        setPopup(next);
        if (popup_timer.current !== null) window.clearTimeout(popup_timer.current);
        popup_timer.current = window.setTimeout(() => setPopup(null), 4200);
    };

    const makeEngine = () =>
        new AdaptiveHedgeEngine(
            settings_ref.current,
            makeAccount(),
            {
                onUpdate: next => setSnapshot(next),
                onNotice: handleNotice,
                onSound: kind => {
                    if (settings_ref.current.sound) playTone(kind);
                },
                onNotification: (title, body) => {
                    if (!settings_ref.current.notifications) return;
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
        setBusyAction('preview');
        setNotice(null);
        try {
            let engine = engine_ref.current;
            if (!engine || engine.isRunning()) {
                engine = makeEngine();
            }
            const math = await engine.previewPair();
            if (!engine_ref.current) engine_ref.current = engine;
            if (math) setNotice({ kind: 'ok', text: 'Live paired quote received from Deriv. No purchase was sent.' });
            else setNotice({ kind: 'error', text: 'Deriv did not return both quotes. Check the settings and connection.' });
        } catch (error) {
            setNotice({ kind: 'error', text: error instanceof Error ? error.message : 'Quote check failed.' });
        } finally {
            lock_ref.current = false;
            setBusyAction(null);
        }
    };

    const doStart = async () => {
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
            const engine = makeEngine();
            engine_ref.current = engine;
            await engine.start();
            if (engine.isRunning()) {
                setNotice({ kind: 'ok', text: 'Adaptive Hedge AI started. The dual probe will run on the next eligible tick.' });
            } else {
                setNotice({ kind: 'error', text: 'The bot did not start. Check the connection and the log.' });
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

    const handleStop = () => {
        engine_ref.current?.stop();
        setNotice({ kind: 'info', text: 'Stop requested. No new trade will open. Open contracts stay monitored.' });
    };

    const handleHalt = () => {
        engine_ref.current?.emergencyHalt();
        setNotice({ kind: 'error', text: 'Emergency stop active. No new purchase will be sent.' });
    };

    const handleClearHistory = (scope: 'session' | 'all') => {
        engine_ref.current?.clearHistory(scope);
        setConfirmClear(false);
        setPopup(null);
        if (popup_timer.current !== null) {
            window.clearTimeout(popup_timer.current);
            popup_timer.current = null;
        }
        setNotice({
            kind: 'ok',
            text:
                scope === 'all'
                    ? 'All local page history cleared on this device. Open contracts stay monitored. Your configuration is kept. Deriv account transactions were not deleted.'
                    : 'Session display cleared. Open contracts stay monitored. Your configuration is kept. Deriv account transactions were not deleted.',
        });
    };

    React.useEffect(
        () => () => {
            engine_ref.current?.dispose();
            engine_ref.current = null;
            if (popup_timer.current !== null) window.clearTimeout(popup_timer.current);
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

    const status_items = [
        { label: 'Dual probe phase', on: phase === 'discovering' || Boolean(stats?.reassessment_pending), value: stats?.discovery_cycles ? `${stats.discovery_cycles} dual probe(s)` : 'Waiting' },
        { label: 'Winner selected', on: Boolean(winner), value: winner ? `Contract ${winner}` : '—' },
        { label: 'Win-only side', on: Boolean(active_direction), value: active_direction ? `Contract ${active_direction}` : '—' },
        { label: 'Left side (not traded)', on: Boolean(stats?.paused_direction), value: stats?.paused_direction ? `Contract ${stats.paused_direction}` : '—' },
        { label: 'Win filter', on: settings.win_filter, value: settings.win_filter ? 'On · last two ticks must favour the winner' : 'Off' },
        { label: 'Recovery active', on: Boolean(stats?.recovery_active), value: stats?.recovery_active ? `Step ${stats.recovery_step}` : 'Base stake' },
        { label: 'Re-probe pending', on: Boolean(stats?.reassessment_pending), value: stats?.reassessment_pending ? 'New paired probe next' : 'No' },
        { label: 'Emergency stopped', on: phase === 'error', value: phase === 'error' ? 'Stopped safely' : 'No' },
    ];

    return (
        <section className='adaptive-hedge' aria-label={localize('Adaptive Hedge AI')}>
            <div className='ah-bg' aria-hidden='true'>
                <div className='ah-bg__grid' />
                <div className='ah-bg__wave ah-bg__wave--one' />
                <div className='ah-bg__wave ah-bg__wave--two' />
                <div className='ah-bg__beam ah-bg__beam--one' />
                <div className='ah-bg__beam ah-bg__beam--two' />
                {PARTICLES.map((particle, index) => (
                    <span
                        key={index}
                        className={`ah-bg__particle ah-bg__particle--${particle.hue}`}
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
            </div>

            <div className='ah-content'>
                <header className='ah-hero'>
                    <div className='ah-hero__main'>
                        <span className='ah-eyebrow'>ADAPTIVE WIN-ONLY INTELLIGENCE TERMINAL</span>
                        <h1 className='ah-hero__title'>
                            ADAPTIVE <span>HEDGE</span> <em>AI</em>
                        </h1>
                        <p className='ah-hero__sub'>
                            Dual probe first. Both sides trade once. Then the bot leaves the losing side and buys only the winning
                            side. With the win filter on, it buys only when live ticks support the winning side, and it waits
                            after a loss instead of buying straight into another loss.
                        </p>
                    </div>
                    <div className='ah-hero__chips'>
                        <span className={`ah-chip ${is_connected ? 'is-live' : 'is-off'}`}>
                            <i className='ah-dot' /> {is_connected ? 'Deriv connected' : 'Not connected'}
                        </span>
                        <span className='ah-chip'>
                            {is_logged_in ? loginid : 'Signed out'}
                            {is_logged_in && <b className={`ah-badge ${is_virtual ? 'is-demo' : 'is-real'}`}>{is_virtual ? 'DEMO' : 'REAL'}</b>}
                        </span>
                        <span className={`ah-chip is-phase is-${phase}`}>
                            <i className='ah-dot' /> {phase.toUpperCase()}
                        </span>
                    </div>
                </header>

                {/* Process pipeline */}
                <section className='ah-pipeline' aria-label='Trading process'>
                    {[
                        { title: 'DUAL PROBE', sub: 'Buy Contract A and Contract B together, once' },
                        { title: 'WINNER DETECTION', sub: 'Read both settled results' },
                        { title: 'WIN-ONLY BUYING', sub: 'Buy the winning side only, when the win filter passes' },
                        { title: 'RE-PROBE', sub: 'Only when your selected mode asks for it' },
                    ].map((step, index) => (
                        <React.Fragment key={step.title}>
                            <div className={`ah-step ${active_step === index ? 'is-active' : ''} ${active_step > index ? 'is-done' : ''}`}>
                                <span className='ah-step__num'>{index + 1}</span>
                                <div>
                                    <strong>{step.title}</strong>
                                    <small>{step.sub}</small>
                                </div>
                            </div>
                            {index < 3 && <span className={`ah-arrow ${active_step > index ? 'is-done' : ''}`} aria-hidden='true'>→</span>}
                        </React.Fragment>
                    ))}
                </section>

                {/* Live status indicator */}
                <section className='ah-status-strip' aria-label='Live status indicators'>
                    {status_items.map(item => (
                        <div key={item.label} className={`ah-indicator ${item.on ? 'is-on' : ''}`}>
                            <span className='ah-indicator__label'>{item.label}</span>
                            <strong>{item.value}</strong>
                        </div>
                    ))}
                </section>

                {/* Command deck */}
                <section className={`ah-panel ah-command ${is_running ? 'is-running' : ''}`} aria-label='Bot control'>
                    <div className='ah-command__status'>
                        <span className={`ah-orb is-${phase}`} aria-hidden='true' />
                        <div>
                            <span className='ah-label'>ENGINE STATUS</span>
                            <strong className='ah-command__phase'>
                                {phase === 'idle'
                                    ? 'READY'
                                    : phase === 'discovering'
                                      ? 'DUAL PROBE'
                                      : phase === 'following'
                                        ? 'WIN-ONLY BUYING'
                                        : phase === 'reassessing'
                                          ? 'RE-PROBE'
                                          : phase === 'stopping'
                                            ? 'STOPPING'
                                            : phase === 'error'
                                              ? 'ERROR'
                                              : phase.toUpperCase()}
                            </strong>
                            <p className='ah-command__text'>{snapshot?.status_text ?? 'Ready. Select two contracts and start.'}</p>
                            {snapshot?.reason && <p className='ah-command__reason'>{snapshot.reason}</p>}
                        </div>
                    </div>
                    <div className='ah-command__actions'>
                        <button type='button' className='ah-btn ah-btn--start' disabled={is_running || busy_action !== null} onClick={handleStartClick}>
                            <span className='ah-btn__icon'>▶</span> {busy_action === 'start' ? 'STARTING…' : 'START ADAPTIVE AI'}
                        </button>
                        <button type='button' className='ah-btn ah-btn--stop' disabled={!is_running} onClick={handleStop}>
                            ■ STOP
                        </button>
                        <button type='button' className='ah-btn ah-btn--halt' disabled={!is_running} onClick={handleHalt}>
                            ⚠ EMERGENCY STOP
                        </button>
                        <button type='button' className='ah-btn ah-btn--ghost' disabled={is_running || busy_action !== null} onClick={handlePreview}>
                            {busy_action === 'preview' ? 'Checking…' : 'TEST PAIR QUOTE'}
                        </button>
                        <button type='button' className='ah-btn ah-btn--ghost' disabled={busy_action !== null} onClick={() => setConfirmClear(true)}>
                            ⨯ CLEAR
                        </button>
                    </div>
                </section>

                {notice && (
                    <div className={`ah-notice is-${notice.kind}`} role='status'>
                        <span>{notice.text}</span>
                        <button type='button' aria-label='Dismiss message' onClick={() => setNotice(null)}>
                            ×
                        </button>
                    </div>
                )}
                {errors.length > 0 && !is_running && (
                    <div className='ah-errors' role='alert'>
                        <strong>Configuration needs attention</strong>
                        <ul>
                            {errors.slice(0, 5).map(error => (
                                <li key={error}>{error}</li>
                            ))}
                        </ul>
                    </div>
                )}

                {/* Account and key stats */}
                <section className='ah-account' aria-label='Account overview'>
                    <div className='ah-tile ah-tile--accent'>
                        <span>Deriv balance</span>
                        <strong>{formatMoney(balance, active_currency)}</strong>
                        <small>{is_logged_in ? `${is_virtual ? 'Demo' : 'Real'} account · ${loginid}` : 'Not signed in'}</small>
                    </div>
                    <div className={`ah-tile ${(stats?.total_pnl ?? 0) >= 0 ? 'is-up' : 'is-down'}`}>
                        <span>Total realized P/L</span>
                        <strong>{formatMoney(stats?.total_pnl ?? 0, active_currency)}</strong>
                        <small>From real settled contracts only</small>
                    </div>
                    <div className='ah-tile'>
                        <span>Win-only side</span>
                        <strong>{active_direction ? `Contract ${active_direction}` : '—'}</strong>
                        <small>{stats?.paused_direction ? `Contract ${stats.paused_direction} left alone` : 'No winner selected yet'}</small>
                    </div>
                    <div className='ah-tile'>
                        <span>Next win-only stake</span>
                        <strong>{formatMoney(next_stake, active_currency)}</strong>
                        <small>
                            {stats?.recovery_active ? `Recovery step ${stats?.recovery_step}` : 'Base stake'} · {stats?.follow_since_discovery ?? 0} win-only buy(s) since probe
                        </small>
                    </div>
                </section>

                <div className='ah-grid'>
                    <div className='ah-col ah-col--config'>
                        {/* Configuration */}
                        <section className='ah-panel'>
                            <div className='ah-panel__head'>
                                <div>
                                    <span className='ah-step-tag'>01</span>
                                    <h2>Dual probe contracts</h2>
                                </div>
                                <span className='ah-hint'>{market_name}</span>
                            </div>
                            <div className='ah-panel__body'>
                                <label className='ah-field'>
                                    <span>Market</span>
                                    <select value={settings.symbol} disabled={is_running} onChange={event => patch({ symbol: event.target.value })}>
                                        {(markets ?? []).map(market => (
                                            <option key={market.symbol} value={market.symbol}>
                                                {market.name || market.symbol} {market.is_open ? '' : '(closed)'}
                                            </option>
                                        ))}
                                        {!settings.symbol && <option value=''>Select a market</option>}
                                    </select>
                                </label>

                                <div className='ah-pair-grid'>
                                    <div className='ah-side-card'>
                                        <h3>Contract A</h3>
                                        <ContractPick
                                            title='Contract A type'
                                            value={resolveOptionId(settings.contract_a, catalog)}
                                            groups={groups}
                                            disabled={is_running}
                                            onChange={value => {
                                                const option = catalog.find(item => item.id === value);
                                                const defaults = option ? adaptiveDefaultsForOption(option) : null;
                                                patch({
                                                    contract_a: value,
                                                    ...(defaults && option?.param_kind === 'barrier' ? { barrier_a: defaults.barrier } : {}),
                                                    ...(option?.param_kind === 'digit' || option?.param_kind === 'tick' ? { prediction_a: defaults?.prediction ?? '5' } : {}),
                                                });
                                            }}
                                        />
                                        <label className='ah-field'>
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
                                        <SideParams side='A' title='Contract A' settings={settings} catalog={catalog} disabled={is_running} patch={patch} />
                                    </div>
                                    <div className='ah-side-card'>
                                        <h3>Contract B</h3>
                                        <ContractPick
                                            title='Contract B type'
                                            value={resolveOptionId(settings.contract_b, catalog)}
                                            groups={groups}
                                            disabled={is_running}
                                            onChange={value => {
                                                const option = catalog.find(item => item.id === value);
                                                const defaults = option ? adaptiveDefaultsForOption(option) : null;
                                                patch({
                                                    contract_b: value,
                                                    ...(defaults && option?.param_kind === 'barrier' ? { barrier_b: defaults.barrier } : {}),
                                                    ...(option?.param_kind === 'digit' || option?.param_kind === 'tick' ? { prediction_b: defaults?.prediction ?? '5' } : {}),
                                                });
                                            }}
                                        />
                                        <label className='ah-field'>
                                            <span>Stake B ({active_currency})</span>
                                            <input
                                                type='number'
                                                min='0'
                                                step='0.01'
                                                value={settings.stake_b}
                                                disabled={is_running}
                                                onChange={event => patch({ stake_b: event.target.value })}
                                            />
                                        </label>
                                        <SideParams side='B' title='Contract B' settings={settings} catalog={catalog} disabled={is_running} patch={patch} />
                                    </div>
                                </div>

                                <div className='ah-row'>
                                    <label className='ah-field'>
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
                                    <label className='ah-field'>
                                        <span>Duration unit</span>
                                        <select
                                            value={settings.duration_unit}
                                            disabled={is_running}
                                            onChange={event => {
                                                const unit = event.target.value as TDurationUnit;
                                                const next = { ...settings, duration_unit: unit };
                                                patch({ duration_unit: unit, ...fitAdaptiveDuration(next, catalog) });
                                            }}
                                        >
                                            {DURATION_UNITS.map(unit => (
                                                <option key={unit.value} value={unit.value}>
                                                    {unit.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                </div>

                                <div className='ah-pair-note'>
                                    <strong>{pair.label}</strong>
                                    <p>{compatibility.note}</p>
                                    {catalog_loading && <p>Discovering the contracts this market offers…</p>}
                                    {compatibility.errors.map(error => (
                                        <p key={error} className='is-error'>
                                            {error}
                                        </p>
                                    ))}
                                </div>
                            </div>
                        </section>

                        {/* Martingale */}
                        <section className='ah-panel'>
                            <div className='ah-panel__head'>
                                <div>
                                    <span className='ah-step-tag'>02</span>
                                    <h2>Win-only recovery</h2>
                                </div>
                                <span className='ah-hint'>Settled results only</span>
                            </div>
                            <div className='ah-panel__body'>
                                <label className='ah-check'>
                                    <input
                                        type='checkbox'
                                        checked={settings.martingale_enabled}
                                        disabled={is_running}
                                        onChange={event => patch({ martingale_enabled: event.target.checked })}
                                    />
                                    <span>Enable martingale on win-only buys</span>
                                </label>
                                <p className='ah-muted ah-small'>
                                    Dual probes always use the base stakes for both contracts. The multiplier is applied only to the
                                    active winning side after a real settled loss. The left side is never increased or bought again.
                                </p>
                                {settings.martingale_enabled && (
                                    <>
                                        <div className='ah-row'>
                                            <label className='ah-field'>
                                                <span>Recovery multiplier</span>
                                                <input
                                                    type='number'
                                                    min='1'
                                                    step='0.1'
                                                    value={settings.multiplier}
                                                    disabled={is_running}
                                                    onChange={event => patch({ multiplier: event.target.value })}
                                                />
                                            </label>
                                            <label className='ah-field'>
                                                <span>Maximum recovery steps</span>
                                                <input
                                                    type='number'
                                                    min='0'
                                                    step='1'
                                                    value={settings.max_steps}
                                                    disabled={is_running}
                                                    onChange={event => patch({ max_steps: event.target.value })}
                                                />
                                            </label>
                                            <label className='ah-field'>
                                                <span>Maximum stake ({active_currency})</span>
                                                <input
                                                    type='number'
                                                    min='0'
                                                    step='0.01'
                                                    value={settings.max_stake}
                                                    disabled={is_running}
                                                    onChange={event => patch({ max_stake: event.target.value })}
                                                />
                                            </label>
                                        </div>
                                        <div className='ah-presets'>
                                            {MULTIPLIER_PRESETS.map(preset => (
                                                <button
                                                    key={preset}
                                                    type='button'
                                                    className={settings.multiplier === preset ? 'is-active' : ''}
                                                    disabled={is_running}
                                                    onClick={() => patch({ multiplier: preset })}
                                                >
                                                    {preset}x
                                                </button>
                                            ))}
                                        </div>
                                        <div className='ah-check-list'>
                                            <label className='ah-check'>
                                                <input
                                                    type='checkbox'
                                                    checked={settings.reset_after_win}
                                                    disabled={is_running}
                                                    onChange={event => patch({ reset_after_win: event.target.checked })}
                                                />
                                                <span>Reset to the base stake after a winning win-only buy</span>
                                            </label>
                                            <label className='ah-check'>
                                                <input
                                                    type='checkbox'
                                                    checked={settings.recovery_after_loss}
                                                    disabled={is_running}
                                                    onChange={event => patch({ recovery_after_loss: event.target.checked })}
                                                />
                                                <span>Increase the winning-side stake after a losing win-only buy</span>
                                            </label>
                                            <label className='ah-check'>
                                                <input
                                                    type='checkbox'
                                                    checked={settings.reassess_after_consecutive_losses}
                                                    disabled={is_running}
                                                    onChange={event => patch({ reassess_after_consecutive_losses: event.target.checked })}
                                                />
                                                <span>Include consecutive-loss reassessment in autonomous mode</span>
                                            </label>
                                        </div>
                                        <div className='ah-progression'>
                                            <span className='ah-label'>Progression on Contract {next_side}</span>
                                            <div className='ah-progression__row'>
                                                {progression.map(row => (
                                                    <div key={row.step}>
                                                        <small>{row.label}</small>
                                                        <strong>{formatMoney(row.stake, active_currency)}</strong>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>
                        </section>

                        {/* Risk and account */}
                        <section className='ah-panel'>
                            <div className='ah-panel__head'>
                                <div>
                                    <span className='ah-step-tag'>03</span>
                                    <h2>Risk and account controls</h2>
                                </div>
                                <span className='ah-hint'>Checked before every order</span>
                            </div>
                            <div className='ah-panel__body'>
                                <div className='ah-row'>
                                    <label className='ah-field'>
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
                                    <label className='ah-field'>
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
                                <div className='ah-row'>
                                    <label className='ah-field'>
                                        <span>Maximum total exposure ({active_currency})</span>
                                        <input
                                            type='number'
                                            min='0'
                                            step='0.01'
                                            value={settings.max_exposure}
                                            disabled={is_running}
                                            onChange={event => patch({ max_exposure: event.target.value })}
                                        />
                                    </label>
                                    <label className='ah-field'>
                                        <span>Maximum contracts (trades)</span>
                                        <input
                                            type='number'
                                            min='1'
                                            step='1'
                                            value={settings.max_trades}
                                            disabled={is_running}
                                            onChange={event => patch({ max_trades: event.target.value })}
                                        />
                                    </label>
                                </div>
                                <label className='ah-field'>
                                    <span>Account trading mode</span>
                                    <select
                                        value={settings.account_mode}
                                        disabled={is_running}
                                        onChange={event => patch({ account_mode: event.target.value as TAdaptiveAccountMode })}
                                    >
                                        <option value='auto'>Automatic (use the signed-in account)</option>
                                        <option value='demo'>Demo account only</option>
                                        <option value='real'>Real account only</option>
                                    </select>
                                </label>
                                <div className='ah-check-list'>
                                    <label className='ah-check'>
                                        <input type='checkbox' checked={settings.sound} onChange={event => patch({ sound: event.target.checked })} />
                                        <span>Sound alerts</span>
                                    </label>
                                    <label className='ah-check'>
                                        <input type='checkbox' checked={settings.notifications} onChange={requestNotifications} />
                                        <span>Desktop alerts</span>
                                    </label>
                                </div>
                            </div>
                        </section>
                    </div>

                    <div className='ah-col ah-col--main'>
                        {/* Mode selection */}
                        <section className='ah-panel'>
                            <div className='ah-panel__head'>
                                <div>
                                    <span className='ah-step-tag'>04</span>
                                    <h2>Win-only operating mode</h2>
                                </div>
                                <span className='ah-hint'>{mode_info.short}</span>
                            </div>
                            <div className='ah-panel__body'>
                                <div className='ah-modes' role='radiogroup' aria-label='Adaptive operating mode'>
                                    {ADAPTIVE_MODES.map(mode => (
                                        <button
                                            key={mode.value}
                                            type='button'
                                            role='radio'
                                            aria-checked={settings.mode === mode.value}
                                            className={`ah-mode ${settings.mode === mode.value ? 'is-active' : ''}`}
                                            disabled={is_running}
                                            onClick={() => patch({ mode: mode.value as TAdaptiveMode })}
                                        >
                                            <strong>{mode.label}</strong>
                                            <small>{mode.short}</small>
                                        </button>
                                    ))}
                                </div>
                                <p className='ah-muted'>{mode_info.description}</p>

                                {(settings.mode === 'rehedge' || settings.mode === 'autonomous') && (
                                    <label className='ah-field'>
                                        <span>Win-only buys before a new paired probe</span>
                                        <input
                                            type='number'
                                            min='1'
                                            step='1'
                                            value={settings.follow_trades}
                                            disabled={is_running}
                                            onChange={event => patch({ follow_trades: event.target.value })}
                                        />
                                    </label>
                                )}
                                {(settings.mode === 'switching' || settings.mode === 'autonomous') && (
                                    <label className='ah-field'>
                                        <span>Consecutive losses on the active side before a new paired probe</span>
                                        <input
                                            type='number'
                                            min='1'
                                            step='1'
                                            value={settings.switch_after_losses}
                                            disabled={is_running}
                                            onChange={event => patch({ switch_after_losses: event.target.value })}
                                        />
                                    </label>
                                )}

                                <label className='ah-check'>
                                    <input
                                        type='checkbox'
                                        checked={settings.win_filter}
                                        disabled={is_running}
                                        onChange={event => patch({ win_filter: event.target.checked })}
                                    />
                                    <span>Win filter: buy the winning side only when the last two ticks move in its favour</span>
                                </label>
                                <p className='ah-muted ah-small'>
                                    For CALL and HIGHER types, price must rise for two ticks in a row. For PUT and LOWER types,
                                    price must fall for two ticks in a row. After a loss, two confirming ticks are needed before
                                    the next buy. Non-directional types such as digits pass the filter. No filter can know a result
                                    before the contract settles.
                                </p>

                                <label className='ah-field'>
                                    <span>Rule when both probe contracts win, both lose, or the result is unclear</span>
                                    <select
                                        value={settings.ambiguity_rule}
                                        disabled={is_running}
                                        onChange={event => patch({ ambiguity_rule: event.target.value as TAmbiguityRule })}
                                    >
                                        {AMBIGUITY_RULES.map(rule => (
                                            <option key={rule.value} value={rule.value}>
                                                {rule.label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <p className='ah-muted ah-small'>
                                    {AMBIGUITY_RULES.find(rule => rule.value === settings.ambiguity_rule)?.description}
                                </p>
                            </div>
                        </section>

                        {/* Profitability analysis */}
                        <section className='ah-panel'>
                            <div className='ah-panel__head'>
                                <div>
                                    <span className='ah-step-tag'>05</span>
                                    <h2>Combined profitability analysis</h2>
                                </div>
                                <span className='ah-hint'>Real settled values only</span>
                            </div>
                            <div className='ah-panel__body'>
                                <div className='ah-analysis'>
                                    <div className='ah-analysis__row ah-analysis__row--head'>
                                        <span>Line</span>
                                        <span>Cost</span>
                                        <span>Payout</span>
                                        <span>Net result</span>
                                    </div>
                                    <div className='ah-analysis__row'>
                                        <span>Contract A</span>
                                        <span>{formatMoney(stats?.contract_a_cost ?? 0, active_currency)}</span>
                                        <span>{formatMoney(stats?.contract_a_payout ?? 0, active_currency)}</span>
                                        <span className={(stats?.contract_a_net ?? 0) >= 0 ? 'is-up' : 'is-down'}>
                                            {formatMoney(stats?.contract_a_net ?? 0, active_currency)}
                                        </span>
                                    </div>
                                    <div className='ah-analysis__row'>
                                        <span>Contract B</span>
                                        <span>{formatMoney(stats?.contract_b_cost ?? 0, active_currency)}</span>
                                        <span>{formatMoney(stats?.contract_b_payout ?? 0, active_currency)}</span>
                                        <span className={(stats?.contract_b_net ?? 0) >= 0 ? 'is-up' : 'is-down'}>
                                            {formatMoney(stats?.contract_b_net ?? 0, active_currency)}
                                        </span>
                                    </div>
                                    <div className='ah-analysis__row ah-analysis__row--total'>
                                        <span>Combined</span>
                                        <span>{formatMoney((stats?.contract_a_cost ?? 0) + (stats?.contract_b_cost ?? 0), active_currency)}</span>
                                        <span>{formatMoney((stats?.contract_a_payout ?? 0) + (stats?.contract_b_payout ?? 0), active_currency)}</span>
                                        <span className={(stats?.total_pnl ?? 0) >= 0 ? 'is-up' : 'is-down'}>
                                            {formatMoney(stats?.total_pnl ?? 0, active_currency)}
                                        </span>
                                    </div>
                                </div>
                                <div className='ah-stats-grid'>
                                    <div>
                                        <span>Dual probe P/L</span>
                                        <strong className={(stats?.discovery_pnl ?? 0) >= 0 ? 'is-up' : 'is-down'}>
                                            {formatMoney(stats?.discovery_pnl ?? 0, active_currency)}
                                        </strong>
                                        <small>{stats?.discovery_cycles ?? 0} paired cycle(s)</small>
                                    </div>
                                    <div>
                                        <span>Win-only buying P/L</span>
                                        <strong className={(stats?.follow_pnl ?? 0) >= 0 ? 'is-up' : 'is-down'}>
                                            {formatMoney(stats?.follow_pnl ?? 0, active_currency)}
                                        </strong>
                                        <small>{stats?.follow_trades ?? 0} win-only buy(s)</small>
                                    </div>
                                    <div>
                                        <span>Recovery expenditure</span>
                                        <strong>{formatMoney(stats?.recovery_spend ?? 0, active_currency)}</strong>
                                        <small>Stake spent on recovery-step trades</small>
                                    </div>
                                    <div>
                                        <span>Total realized session P/L</span>
                                        <strong className={(stats?.total_pnl ?? 0) >= 0 ? 'is-up' : 'is-down'}>
                                            {formatMoney(stats?.total_pnl ?? 0, active_currency)}
                                        </strong>
                                        <small>
                                            {stats?.wins ?? 0} wins · {stats?.losses ?? 0} losses · {stats?.settled ?? 0} settled
                                        </small>
                                    </div>
                                </div>
                                <p className='ah-muted ah-small'>
                                    A paired hedge is not counted as profitable just because one contract wins. Every result here uses the
                                    actual payout and profit of each settled Deriv contract.
                                </p>
                                {snapshot?.preview && (
                                    <div className='ah-preview'>
                                        <span className='ah-label'>Latest live pair quote (no purchase)</span>
                                        <div className='ah-preview__grid'>
                                            <div><span>{snapshot.preview.a_label} cost</span><strong>{formatMoney(snapshot.preview.a_cost, active_currency)}</strong></div>
                                            <div><span>{snapshot.preview.b_label} cost</span><strong>{formatMoney(snapshot.preview.b_cost, active_currency)}</strong></div>
                                            <div><span>Combined cost</span><strong>{formatMoney(snapshot.preview.math.total_cost, active_currency)}</strong></div>
                                            <div><span>If A wins only</span><strong>{formatMoney(snapshot.preview.math.a_wins, active_currency)}</strong></div>
                                            <div><span>If B wins only</span><strong>{formatMoney(snapshot.preview.math.b_wins, active_currency)}</strong></div>
                                            <div><span>If both lose</span><strong>{formatMoney(snapshot.preview.math.both_lose, active_currency)}</strong></div>
                                        </div>
                                    </div>
                                )}
                                {snapshot?.preview_error && <p className='ah-error-text'>{snapshot.preview_error}</p>}
                            </div>
                        </section>

                        {/* Live contract monitor */}
                        <section className='ah-panel' aria-label='Live contract monitor'>
                            <div className='ah-panel__head'>
                                <div>
                                    <span className='ah-step-tag'>06</span>
                                    <h2>Live contract monitor</h2>
                                </div>
                                <span className='ah-hint'>
                                    {snapshot?.active_contracts ?? 0} active · spot {formatDecimal(snapshot?.current_spot ?? null)}
                                </span>
                            </div>
                            <div className='ah-panel__body'>
                                {cards.length === 0 ? (
                                    <div className='ah-empty'>
                                        <span className='ah-empty__icon'>◎</span>
                                        <strong>No contracts yet</strong>
                                        <p>Start the bot. The dual probe buys Contract A and Contract B together. After that, only the winning side is bought. Each contract is monitored by its own Deriv contract ID.</p>
                                    </div>
                                ) : (
                                    <div className='ah-contracts'>
                                        {cards.map(card => (
                                            <article key={card.id} className={`ah-contract ${cardTone(card.status)}`}>
                                                <header>
                                                    <div>
                                                        <span className='ah-tag'>
                                                            {card.stage === 'discovery' ? 'DUAL PROBE' : 'WIN-ONLY BUY'} · CONTRACT {card.side} · {card.label}
                                                        </span>
                                                        <strong>#{card.contract_id}</strong>
                                                    </div>
                                                    <span className={`ah-status ${cardTone(card.status)}`}>{CARD_LABEL[card.status]}</span>
                                                </header>
                                                <dl>
                                                    <div><dt>Market</dt><dd>{card.symbol || '—'}</dd></div>
                                                    <div><dt>Stake</dt><dd>{formatMoney(card.stake, active_currency)}</dd></div>
                                                    <div><dt>Entry spot</dt><dd>{formatDecimal(card.entry_spot)}</dd></div>
                                                    <div><dt>Current spot</dt><dd>{formatDecimal(card.current_spot)}</dd></div>
                                                    <div><dt>Exit spot</dt><dd>{formatDecimal(card.exit_spot)}</dd></div>
                                                    <div><dt>Payout</dt><dd>{card.payout > 0 ? formatMoney(card.payout, active_currency) : '—'}</dd></div>
                                                    <div>
                                                        <dt>Profit / loss</dt>
                                                        <dd className={card.profit !== null ? (card.profit >= 0 ? 'is-up' : 'is-down') : ''}>
                                                            {card.profit !== null ? formatMoney(card.profit, active_currency) : '—'}
                                                        </dd>
                                                    </div>
                                                    <div><dt>Purchased</dt><dd>{formatTime(card.purchased_at)}</dd></div>
                                                    <div><dt>Settled</dt><dd>{formatTime(card.settled_at)}</dd></div>
                                                </dl>
                                                {card.error && <p className='ah-contract__error'>{card.error}</p>}
                                            </article>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </section>

                        {/* Activity log */}
                        <section className='ah-panel' aria-label='Activity log'>
                            <div className='ah-panel__head'>
                                <div>
                                    <span className='ah-step-tag'>07</span>
                                    <h2>Adaptive engine log</h2>
                                </div>
                                <span className='ah-hint'>{log.length} events</span>
                            </div>
                            <div className='ah-panel__body'>
                                {log.length === 0 ? (
                                    <div className='ah-empty'>
                                        <span className='ah-empty__icon'>⌁</span>
                                        <strong>Waiting for activity</strong>
                                        <p>Quotes, dual probes, winner selection, win-only buys, win filter waits, re-probes and limits appear here.</p>
                                    </div>
                                ) : (
                                    <ol className='ah-log'>
                                        {log.map(entry => (
                                            <li key={entry.id} className={`is-${entry.level}`}>
                                                <span className='ah-log__time'>{formatTime(entry.at)}</span>
                                                <i aria-hidden='true' />
                                                <span>{entry.text}</span>
                                            </li>
                                        ))}
                                    </ol>
                                )}
                            </div>
                        </section>
                    </div>
                </div>

                <footer className='ah-foot'>
                    <span>Adaptive Hedge AI uses the shared Deriv WebSocket, live ticks and real contract settlements. It never shows fake trades or fake balances.</span>
                    <span>Automated trading carries risk. The win filter can reduce low-quality entries, but it cannot guarantee a win. Check your limits before you start.</span>
                </footer>
            </div>

            {popup && (
                <div key={popup.id} className={`ah-popup ${popup.won ? 'is-win' : 'is-loss'}`} role='status' aria-live='polite'>
                    <span className='ah-popup__eyebrow'>{popup.won ? 'CONGRATULATIONS! 🎉' : 'CONTRACT CLOSED'}</span>
                    <h3>{popup.won ? 'CONTRACT WON!' : 'CONTRACT LOST'}</h3>
                    <div className='ah-popup__amount'>
                        {popup.won ? 'Profit: ' : 'Loss: '}
                        <strong>
                            {popup.profit >= 0 ? '+' : '−'}
                            {formatMoney(Math.abs(popup.profit), active_currency)}
                        </strong>
                    </div>
                    <p className='ah-popup__context'>
                        {popup.label}
                        {popup.contract_id ? ` · Contract ${popup.contract_id}` : ''}
                    </p>
                    <p className='ah-popup__context'>{popup.text}</p>
                </div>
            )}

            {confirm_clear && (
                <div className='ah-modal' role='dialog' aria-modal='true' aria-label='Clear history'>
                    <div className='ah-modal__box ah-modal__box--clear'>
                        <span className='ah-modal__badge'>CLEAR HISTORY</span>
                        <h3>Clear trades and reset the execution?</h3>
                        <p>
                            This clears the contract cards, the activity log, the statistics and the current winner. It also
                            resets the execution so the next cycle starts with a new dual probe. Open contracts stay monitored
                            and your configuration is kept. This clears local page data only. Deriv account transactions are
                            not deleted.
                        </p>
                        <div className='ah-modal__actions'>
                            <button type='button' className='ah-btn ah-btn--ghost' onClick={() => setConfirmClear(false)}>
                                CANCEL
                            </button>
                            <button type='button' className='ah-btn ah-btn--ghost' onClick={() => handleClearHistory('session')}>
                                CLEAR CURRENT SESSION
                            </button>
                            <button type='button' className='ah-btn ah-btn--halt' onClick={() => handleClearHistory('all')}>
                                CLEAR ALL LOCAL HISTORY
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {confirm_real && (
                <div className='ah-modal' role='dialog' aria-modal='true' aria-label='Confirm real-money trading'>
                    <div className='ah-modal__box'>
                        <span className='ah-modal__badge'>REAL ACCOUNT</span>
                        <h3>Start Adaptive Hedge AI with real money?</h3>
                        <p>
                            Account {loginid} is a real account. The bot can buy real Deriv contracts automatically and can lose real
                            money. Your configured stake, exposure, trade and loss limits are checked before every order.
                        </p>
                        <dl>
                            <div><dt>Market</dt><dd>{market_name}</dd></div>
                            <div><dt>Mode</dt><dd>{mode_info.short}</dd></div>
                            <div><dt>Dual probe stakes</dt><dd>{formatMoney(numberOr(settings.stake_a), active_currency)} + {formatMoney(numberOr(settings.stake_b), active_currency)}</dd></div>
                            <div><dt>Maximum total exposure</dt><dd>{formatMoney(numberOr(settings.max_exposure), active_currency)}</dd></div>
                        </dl>
                        <div className='ah-modal__actions'>
                            <button type='button' className='ah-btn ah-btn--ghost' onClick={() => setConfirmReal(false)}>
                                Cancel
                            </button>
                            <button type='button' className='ah-btn ah-btn--halt' onClick={() => void doStart()} disabled={busy_action !== null}>
                                I understand, start real trading
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
};

export default AdaptiveHedgeAI;
