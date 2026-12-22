import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
    deleteAstraConversation,
    fetchAstraBacktests,
    fetchAstraConversation,
    fetchAstraConversations,
    fetchAstraSignals,
    fetchAstraStatus,
    fetchAstraStrategies,
    fetchAstraSymbols,
    fetchAstraTrades,
    isAstraSignedIn,
    runAstraBacktest,
    sendAstraMessage,
    type TAstraBacktest,
    type TAstraConversationSummary,
    type TAstraMessage,
    type TAstraSignal,
    type TAstraStatus,
    type TAstraStrategy,
    type TAstraSymbol,
    type TAstraTrade,
} from '@/astra/astra-api';
import {
    astraEngine,
    type TAstraExecutionConfig,
    type TAstraLatencySummary,
    type TAstraStageTiming,
    type TAstraStrategyInput,
} from '@/astra/astra-execution';
import { api_base } from '@/external/bot-skeleton';
import { getOAuthSession, setActiveOAuthAccount } from '@/utils/deriv-oauth';
import './astra.scss';

const QUICK_PROMPTS = [
    'Analyse all available Deriv synthetic indices.',
    'Research the best statistically supported Even/Odd strategies.',
    'Develop an Over 2 trading strategy for Volatility 100 and backtest it.',
    'Compare Volatility 75 and Jump 100.',
    'Examine the last 5,000 ticks of Volatility 100.',
    'Explain why my current strategy is losing.',
    'Recommend a lower-risk strategy.',
];

const STATUS_LABEL: Record<string, string> = {
    CONNECTED: 'CONNECTED',
    DISCONNECTED: 'DISCONNECTED',
    CONNECTING: 'CONNECTING',
    AUTHENTICATION_REQUIRED: 'AUTHENTICATION REQUIRED',
    MODEL_UNAVAILABLE: 'MODEL UNAVAILABLE',
    ERROR: 'ERROR',
};

const statusClass = (status: string | undefined) => `astra-status astra-status--${String(status || 'DISCONNECTED').toLowerCase()}`;

const formatTime = (value: number | null | undefined): string => {
    if (!value) return '—';
    try {
        return new Date(value).toLocaleTimeString();
    } catch {
        return '—';
    }
};

const formatDateTime = (value: number | null | undefined): string => {
    if (!value) return '—';
    try {
        return new Date(value).toLocaleString();
    } catch {
        return '—';
    }
};

const formatMoney = (value: number | null | undefined, currency: string): string => {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    try {
        return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'USD', maximumFractionDigits: 2 }).format(value);
    } catch {
        return `${value.toFixed(2)} ${currency}`;
    }
};

const pct = (value: number | null | undefined): string =>
    value === null || value === undefined || !Number.isFinite(value) ? '—' : `${(value * 100).toFixed(2)}%`;

const LatencyCard = ({ label, summary, hint }: { label: string; summary: TAstraLatencySummary; hint?: string }) => (
    <div className='astra-latency-card'>
        <span className='astra-latency-card__label'>{label}</span>
        <div className='astra-latency-card__row'>
            <span>
                avg <b>{summary.average_ms === null ? '—' : `${summary.average_ms} ms`}</b>
            </span>
            <span>
                med <b>{summary.median_ms === null ? '—' : `${summary.median_ms} ms`}</b>
            </span>
            <span>
                p95 <b>{summary.p95_ms === null ? '—' : `${summary.p95_ms} ms`}</b>
            </span>
        </div>
        <span className='astra-latency-card__hint'>{hint || `${summary.samples} sample${summary.samples === 1 ? '' : 's'}`}</span>
    </div>
);

const DEFAULT_TRADING = {
    initial_stake: '1',
    max_stake: '10',
    take_profit: '20',
    stop_loss: '20',
    max_consecutive_losses: '5',
    max_trades: '20',
    max_open_contracts: '3',
    max_daily_loss: '50',
    execution_mode: 'standard' as 'standard' | 'fast' | 'super',
    allow_recovery: false,
};

const AstraTradingCentre = () => {
    // Use the same shared Deriv OAuth session as the rest of the site. Other
    // tabs and the header account switcher update this state without a reload.
    const [signed_in, setSignedIn] = useState(() => isAstraSignedIn());
    const [session_account_id, setSessionAccountId] = useState(() => getOAuthSession()?.active_account_id || '');
    const snapshot = useSyncExternalStore(astraEngine.subscribe, astraEngine.getSnapshot, astraEngine.getSnapshot);

    const [status, setStatus] = useState<TAstraStatus | null>(null);
    const [status_loading, setStatusLoading] = useState(true);
    const [status_error, setStatusError] = useState<string | null>(null);
    const [selected_account_id, setSelectedAccountId] = useState<string>('');

    const [symbols, setSymbols] = useState<TAstraSymbol[]>([]);
    const [symbols_error, setSymbolsError] = useState<string | null>(null);

    const [conversations, setConversations] = useState<TAstraConversationSummary[]>([]);
    const [conversation_id, setConversationId] = useState<string | null>(null);
    const [messages, setMessages] = useState<TAstraMessage[]>([]);
    const [draft, setDraft] = useState('');
    const [chat_busy, setChatBusy] = useState(false);
    const [chat_error, setChatError] = useState<string | null>(null);
    const [last_response_model, setLastResponseModel] = useState<string | null>(null);
    const chat_end_ref = useRef<HTMLDivElement | null>(null);
    const status_inflight_ref = useRef(false);
    const status_pending_ref = useRef<string | null>(null);

    useEffect(() => {
        const syncSession = () => {
            setSignedIn(isAstraSignedIn());
            setSessionAccountId(getOAuthSession()?.active_account_id || '');
        };
        window.addEventListener('storage', syncSession);
        window.addEventListener('davies:oauth-session', syncSession);
        syncSession();
        return () => {
            window.removeEventListener('storage', syncSession);
            window.removeEventListener('davies:oauth-session', syncSession);
        };
    }, []);

    const [strategies, setStrategies] = useState<TAstraStrategy[]>([]);
    const [backtests, setBacktests] = useState<TAstraBacktest[]>([]);
    const [signals, setSignals] = useState<TAstraSignal[]>([]);
    const [trades, setTrades] = useState<TAstraTrade[]>([]);
    const [trade_summary, setTradeSummary] = useState<{ today_realized_pnl: number; currency: string; wins: number; losses: number } | null>(null);
    const [lab_busy_id, setLabBusyId] = useState<string | null>(null);
    const [lab_error, setLabError] = useState<string | null>(null);
    const [selected_strategy_id, setSelectedStrategyId] = useState<string>('');
    const [lab_tick_count, setLabTickCount] = useState('2000');

    const [manual_market, setManualMarket] = useState('');
    const [manual_contract, setManualContract] = useState('');
    const [control, setControl] = useState(DEFAULT_TRADING);
    const [real_authorized, setRealAuthorized] = useState(false);
    const [start_error, setStartError] = useState<string | null>(null);

    const account = status?.deriv.account || null;
    const accounts = account?.accounts || [];
    const selected_account = accounts.find(item => item.loginid === selected_account_id) || accounts[0] || null;
    const approved_strategies = useMemo(() => strategies.filter(item => item.status === 'approved'), [strategies]);
    const selected_strategy = useMemo(
        () => strategies.find(item => item.id === selected_strategy_id) || null,
        [strategies, selected_strategy_id]
    );

    const refreshStatus = useCallback(async (account_id?: string) => {
        // Single-flight: one status check at a time so the server and Deriv are not hammered.
        if (status_inflight_ref.current) {
            status_pending_ref.current = account_id || selected_account_id || '';
            return;
        }
        status_inflight_ref.current = true;
        setStatusLoading(true);
        try {
            const next = await fetchAstraStatus(account_id || selected_account_id || undefined);
            setStatus(next);
            setStatusError(null);
            if (next.deriv.account?.accounts?.length) {
                const list = next.deriv.account.accounts;
                setSelectedAccountId(current => {
                    if (current && list.some(item => item.loginid === current)) return current;
                    const preferred = list.find(item => item.loginid === next.deriv.account?.loginid) || list.find(item => item.is_demo) || list[0];
                    return preferred?.loginid || '';
                });
            }
        } catch (error) {
            setStatusError(error instanceof Error ? error.message : 'Status could not be loaded.');
        } finally {
            status_inflight_ref.current = false;
            setStatusLoading(false);
            const pending = status_pending_ref.current;
            status_pending_ref.current = null;
            if (pending && pending !== (account_id || selected_account_id || '')) {
                void refreshStatus(pending);
            }
        }
    }, [selected_account_id]);

    const refreshWorkspace = useCallback(async (account_id?: string) => {
        if (!signed_in) return;
        try {
            const [conv, strat, bts, sigs, trade_result] = await Promise.all([
                fetchAstraConversations(),
                fetchAstraStrategies(),
                fetchAstraBacktests(),
                fetchAstraSignals(),
                fetchAstraTrades(account_id || selected_account_id || undefined),
            ]);
            setConversations(conv.conversations || []);
            setStrategies(strat.strategies || []);
            setBacktests(bts.backtests || []);
            setSignals(sigs.signals || []);
            setTrades(trade_result.trades || []);
            setTradeSummary(trade_result.summary || null);
            setSelectedStrategyId(prev => {
                if (prev && (strat.strategies || []).some(item => item.id === prev)) return prev;
                const approved = (strat.strategies || []).filter(item => item.status === 'approved');
                return approved[0]?.id || (strat.strategies || [])[0]?.id || '';
            });
        } catch {
            // The chat and status panels show the actionable error.
        }
    }, [signed_in, selected_account_id]);

    const refreshSymbols = useCallback(async (account_id?: string) => {
        if (!signed_in) return;
        try {
            const result = await fetchAstraSymbols(account_id || selected_account_id || undefined);
            setSymbols(result.symbols || []);
            setSymbolsError(null);
        } catch (error) {
            setSymbolsError(error instanceof Error ? error.message : 'Deriv symbols could not be loaded.');
        }
    }, [signed_in, selected_account_id]);

    useEffect(() => {
        void refreshStatus();
    }, [refreshStatus]);

    useEffect(() => {
        if (!signed_in) return;
        void refreshWorkspace();
        void refreshSymbols();
    }, [signed_in, refreshWorkspace, refreshSymbols]);

    // Follow the site-wide account context (header switcher or another tab).
    useEffect(() => {
        if (!session_account_id || session_account_id === selected_account_id) return;
        setSelectedAccountId(session_account_id);
        void refreshStatus(session_account_id);
        void refreshSymbols(session_account_id);
        void refreshWorkspace(session_account_id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session_account_id]);

    useEffect(() => {
        if (!conversation_id) return;
        void fetchAstraConversation(conversation_id)
            .then(result => {
                setMessages(result.messages || []);
                void refreshWorkspace();
            })
            .catch(error => setChatError(error instanceof Error ? error.message : 'The conversation could not be loaded.'));
    }, [conversation_id, refreshWorkspace]);

    useEffect(() => {
        chat_end_ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, [messages, chat_busy]);

    useEffect(() => {
        if (!signed_in) return;
        void refreshWorkspace();
    }, [snapshot.trades, signed_in, refreshWorkspace]);

    const startNewConversation = () => {
        setConversationId(null);
        setMessages([]);
        setChatError(null);
    };

    const openConversation = (id: string) => {
        setConversationId(id);
        setChatError(null);
        setMessages([]);
    };

    const removeConversation = async (id: string) => {
        try {
            await deleteAstraConversation(id);
            if (conversation_id === id) startNewConversation();
            void refreshWorkspace();
        } catch (error) {
            setChatError(error instanceof Error ? error.message : 'The conversation could not be deleted.');
        }
    };

    const sendMessage = async (text?: string) => {
        const content = (text ?? draft).trim();
        if (!content || chat_busy) return;
        if (!signed_in) {
            setChatError('Sign in with Deriv to talk to Astra.');
            return;
        }
        setDraft('');
        setChatError(null);
        setChatBusy(true);
        const temp_user: TAstraMessage = { id: `local_${Date.now()}`, role: 'user', content, created_at: Date.now() };
        setMessages(current => [...current, temp_user]);
        try {
            const response = await sendAstraMessage(content, conversation_id, selected_account?.loginid);
            setConversationId(response.conversation_id);
            setLastResponseModel(response.message.model);
            setMessages(current => [
                ...current.filter(item => item.id !== temp_user.id),
                { ...temp_user },
                {
                    id: response.message.id,
                    role: 'assistant',
                    content: response.message.content,
                    model: response.message.model,
                    tokens_in: response.message.usage.input_tokens,
                    tokens_out: response.message.usage.output_tokens,
                    cost_usd: response.message.cost_usd,
                    tool_trace: response.message.tool_trace,
                    created_at: response.message.created_at,
                },
            ]);
            void refreshWorkspace();
            void refreshStatus(selected_account?.loginid);
        } catch (error) {
            setMessages(current => current.filter(item => item.id !== temp_user.id));
            setDraft(content);
            setChatError(error instanceof Error ? error.message : 'Astra could not answer.');
        } finally {
            setChatBusy(false);
        }
    };

    const runBacktest = async (strategy: TAstraStrategy) => {
        if (lab_busy_id) return;
        setLabBusyId(strategy.id);
        setLabError(null);
        try {
            const count = Math.min(5000, Math.max(200, Math.round(Number(lab_tick_count) || 2000)));
            await runAstraBacktest(strategy.id, count, selected_account?.loginid);
            await refreshWorkspace();
        } catch (error) {
            setLabError(error instanceof Error ? error.message : 'The backtest could not run.');
        } finally {
            setLabBusyId(null);
        }
    };

    const pickStrategy = (id: string) => {
        setSelectedStrategyId(id);
        const found = strategies.find(item => item.id === id);
        if (found) {
            setManualMarket(found.market);
            setManualContract(found.contract_type);
            setControl(current => ({
                ...current,
                initial_stake: String(found.stake_config?.initial_stake ?? current.initial_stake),
                max_stake: String(found.stake_config?.max_stake ?? current.max_stake),
                take_profit: String(found.risk_limits?.take_profit ?? current.take_profit),
                stop_loss: String(found.risk_limits?.stop_loss ?? current.stop_loss),
                max_consecutive_losses: String(found.risk_limits?.max_consecutive_losses ?? current.max_consecutive_losses),
                max_trades: String(found.risk_limits?.max_trades_per_session ?? current.max_trades),
                max_open_contracts: String(found.risk_limits?.max_open_contracts ?? current.max_open_contracts),
                max_daily_loss: String(found.risk_limits?.max_daily_loss ?? current.max_daily_loss),
                allow_recovery: found.recovery_rules?.enabled === true,
            }));
        }
    };

    const strategy_for_selection = useMemo(() => {
        if (selected_strategy && selected_strategy.market === manual_market && selected_strategy.contract_type === manual_contract) return selected_strategy;
        return (
            approved_strategies.find(item => item.market === manual_market && item.contract_type === manual_contract) ||
            approved_strategies.find(item => item.market === manual_market) ||
            null
        );
    }, [selected_strategy, manual_market, manual_contract, approved_strategies]);

    const symbol_info = useMemo(() => symbols.find(item => item.symbol === manual_market) || null, [symbols, manual_market]);
    const market_options = useMemo(() => {
        const map = new Map<string, string>();
        approved_strategies.forEach(item => map.set(item.market, item.name));
        symbols.forEach(item => {
            if (!map.has(item.symbol)) map.set(item.symbol, `${item.display_name || item.symbol} (${item.symbol})`);
        });
        return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
    }, [approved_strategies, symbols]);
    const contract_options = useMemo(() => {
        const from_strategies = approved_strategies.filter(item => item.market === manual_market).map(item => item.contract_type);
        return Array.from(new Set(from_strategies));
    }, [approved_strategies, manual_market]);

    useEffect(() => {
        if (!manual_market && approved_strategies.length) {
            pickStrategy(approved_strategies[0].id);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [approved_strategies.length]);

    const startSession = () => {
        setStartError(null);
        if (!signed_in || !selected_account) {
            setStartError('Sign in to a Deriv account first.');
            return;
        }
        if (!strategy_for_selection || strategy_for_selection.status !== 'approved') {
            setStartError('Choose a market and contract that has an approved strategy. Ask Astra to research and backtest one first.');
            return;
        }
        if (!symbol_info) {
            setStartError('Select a real Deriv market.');
            return;
        }
        if (!selected_account.is_demo && !real_authorized) {
            setStartError('Tick the real-account authorization box before starting on a real account.');
            return;
        }
        if (!status?.deriv || status.deriv.status !== 'CONNECTED') {
            setStartError('Deriv account is not connected.');
            return;
        }
        if (status.database?.status !== 'CONNECTED') {
            setStartError('The Astra database is not connected. Backend authorization cannot run.');
            return;
        }
        const strategy = strategy_for_selection;
        const strategy_input: TAstraStrategyInput = {
            id: strategy.id,
            name: strategy.name,
            market: strategy.market,
            contract_type: strategy.contract_type,
            entry_conditions: strategy.entry_conditions,
            exit_conditions: strategy.exit_conditions,
            barrier: strategy.barrier,
            stake_config: strategy.stake_config,
            recovery_rules: strategy.recovery_rules,
            risk_limits: strategy.risk_limits,
            status: strategy.status,
            version: strategy.version,
        };
        const numeric = (value: string, label: string) => {
            const number = Number(value);
            if (!Number.isFinite(number)) throw new Error(`${label} must be a number.`);
            return number;
        };
        try {
            const config: TAstraExecutionConfig = {
                strategy: strategy_input,
                account: {
                    loginid: selected_account.loginid,
                    currency: selected_account.currency,
                    balance: selected_account.balance,
                    is_demo: selected_account.is_demo,
                    real_authorized: selected_account.is_demo ? false : real_authorized,
                },
                symbol: strategy.market,
                contract_type: strategy.contract_type,
                pip_size: symbol_info.pip || 0.01,
                initial_stake: numeric(control.initial_stake, 'Initial stake'),
                max_stake: numeric(control.max_stake, 'Maximum stake'),
                take_profit: Math.max(0, numeric(control.take_profit, 'Take profit')),
                stop_loss: Math.max(0, numeric(control.stop_loss, 'Stop loss')),
                max_consecutive_losses: Math.round(numeric(control.max_consecutive_losses, 'Maximum consecutive losses')),
                max_trades: Math.round(numeric(control.max_trades, 'Maximum trades')),
                max_open_contracts: Math.round(numeric(control.max_open_contracts, 'Maximum open contracts')),
                max_daily_loss: Math.max(0, numeric(control.max_daily_loss, 'Maximum daily loss')),
                execution_mode: control.execution_mode,
                allow_recovery: control.allow_recovery,
                today_pnl: trade_summary?.currency === selected_account.currency ? trade_summary.today_realized_pnl : 0,
                ai_decision_latency_ms: null,
            };
            if (!(config.initial_stake > 0) || config.initial_stake > config.max_stake) throw new Error('Initial stake must be greater than 0 and no more than the maximum stake.');
            if (config.max_open_contracts < 1 || config.max_open_contracts > 10) throw new Error('Maximum open contracts must be from 1 to 10.');
            if (config.max_consecutive_losses < 1 || config.max_trades < 1) throw new Error('Loss and trade limits must be at least 1.');
            const started = astraEngine.start(config);
            if (!started.ok) setStartError(started.error);
        } catch (error) {
            setStartError(error instanceof Error ? error.message : 'The trading configuration is not valid.');
        }
    };

    const latest_backtest_by_strategy = useMemo(() => {
        const map = new Map<string, TAstraBacktest>();
        backtests.forEach(item => {
            if (item.strategy_id && !map.has(item.strategy_id)) map.set(item.strategy_id, item);
        });
        return map;
    }, [backtests]);

    const active = snapshot.status === 'running' || snapshot.status === 'paused' || snapshot.status === 'stopping';
    const model = status?.model;
    const openai_status = model?.status || 'DISCONNECTED';
    const engine_debug_reset = !active && snapshot.status !== 'idle';

    return (
        <main className='astra-page'>
            <header className='astra-hero'>
                <div className='astra-hero__orb' aria-hidden='true'>
                    <span />
                    <span />
                    <span />
                </div>
                <div className='astra-hero__text'>
                    <span className='astra-hero__eyebrow'>KHABIB FX TRADING HUB · AI INTELLIGENCE</span>
                    <h1>
                        ASTRA <span>AI TRADING CENTRE</span>
                    </h1>
                    <p>
                        OpenAI GPT-6.3 Astra researches markets and strategies. The separate real-time engine watches live Deriv ticks and executes an
                        approved strategy under strict risk controls.
                    </p>
                    <div className='astra-hero__chips'>
                        <span className={statusClass(openai_status)}>{STATUS_LABEL[openai_status] || openai_status}</span>
                        <span className='astra-chip'>Model: {model?.returned_id || model?.configured_id || 'gpt-6.3-astra'}</span>
                        <span className='astra-chip'>API: {status?.api || 'Responses API'}</span>
                        <span className='astra-chip'>Demo-first execution</span>
                    </div>
                </div>
                <div className='astra-hero__stats'>
                    <div>
                        <span>Deriv account</span>
                        <b>{account ? `${account.loginid} · ${account.is_demo ? 'DEMO' : 'REAL'}` : 'Not signed in'}</b>
                    </div>
                    <div>
                        <span>Native balance</span>
                        <b>{account ? formatMoney(account.balance, account.currency) : '—'}</b>
                    </div>
                    <div>
                        <span>Account currency</span>
                        <b>{account?.currency || '—'}</b>
                    </div>
                </div>
            </header>

            {!signed_in && (
                <section className='astra-banner astra-banner--warn'>
                    <b>Deriv sign-in required.</b> Astra can show OpenAI status, but conversations, backtests, account checks and demo trading need a signed-in
                    Deriv account. Sign in with Deriv from the header, then reload this page.
                </section>
            )}
            {status_error && (
                <section className='astra-banner astra-banner--error' role='alert'>
                    <b>Status error:</b> {status_error}
                </section>
            )}

            {/* A. SYSTEM STATUS */}
            <section className='astra-panel astra-status-panel' aria-labelledby='astra-status-heading'>
                <div className='astra-panel__head'>
                    <div>
                        <h2 id='astra-status-heading'>Astra System Status</h2>
                        <p>Connection states come from real checks. CONNECTED is shown only after a successful response.</p>
                    </div>
                    <div className='astra-panel__actions'>
                        {accounts.length > 1 && (
                            <label className='astra-field astra-field--inline'>
                                <span>Account</span>
                                <select
                                    value={selected_account?.loginid || ''}
                                    onChange={event => {
                                        const next_id = event.target.value;
                                        setSelectedAccountId(next_id);
                                        // Change the shared session account, then let the site account
                                        // switcher move the trading socket to that account.
                                        if (!setActiveOAuthAccount(next_id)?.active_account_id) return;
                                        void api_base.init?.(true)?.catch?.(() => undefined);
                                        void refreshStatus(next_id);
                                        void refreshSymbols(next_id);
                                        void refreshWorkspace(next_id);
                                    }}
                                >
                                    {accounts.map(item => (
                                        <option key={item.loginid} value={item.loginid}>
                                            {item.loginid} · {item.is_demo ? 'Demo' : 'Real'} · {item.currency}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        )}
                        <button type='button' className='astra-btn astra-btn--ghost' onClick={() => { void refreshStatus(); void refreshWorkspace(); void refreshSymbols(); }} disabled={status_loading}>
                            {status_loading ? 'Checking…' : 'Refresh status'}
                        </button>
                    </div>
                </div>

                <div className='astra-status-grid'>
                    <article className='astra-status-card'>
                        <span className='astra-status-card__label'>AI provider</span>
                        <strong>{status?.provider || 'OpenAI'}</strong>
                        <small>API: {status?.api || 'Responses API'}</small>
                    </article>
                    <article className='astra-status-card'>
                        <span className='astra-status-card__label'>OpenAI connection</span>
                        <span className={statusClass(openai_status)}>{STATUS_LABEL[openai_status] || openai_status}</span>
                        <small>
                            Model name: {model?.name || 'GPT-6.3 Astra'} · Configured: <code>{model?.configured_id || 'gpt-6.3-astra'}</code> · Returned by API:{' '}
                            <code>{model?.returned_id || '—'}</code>
                        </small>
                        {model?.error && <small className='astra-error-text'>{model.error}</small>}
                    </article>
                    <article className='astra-status-card'>
                        <span className='astra-status-card__label'>Deriv connection</span>
                        <span className={statusClass(status?.deriv.status)}>{STATUS_LABEL[status?.deriv.status || 'AUTHENTICATION_REQUIRED']}</span>
                        <small>{status?.deriv.error || (account ? `Account ${account.loginid} · ${account.currency}` : 'Sign in required')}</small>
                    </article>
                    <article className='astra-status-card'>
                        <span className='astra-status-card__label'>Market data</span>
                        <span className={statusClass(status?.market_data.status)}>{STATUS_LABEL[status?.market_data.status || 'DISCONNECTED']}</span>
                        <small>{status?.market_data.error || `${status?.market_data.symbol_count ?? 0} real Deriv symbols available`}</small>
                    </article>
                    <article className='astra-status-card'>
                        <span className='astra-status-card__label'>Strategy database</span>
                        <span className={statusClass(status?.database.status)}>{STATUS_LABEL[status?.database.status || 'DISCONNECTED']}</span>
                        <small>{status?.database.error || 'Conversations, strategies, backtests, trades and usage are stored per Deriv account.'}</small>
                    </article>
                    <article className='astra-status-card'>
                        <span className='astra-status-card__label'>Execution engine</span>
                        <span className={statusClass(status?.execution.status === 'READY' ? 'CONNECTED' : 'DISCONNECTED')}>{status?.execution.status || 'NOT_READY'}</span>
                        <small>{status?.execution.note || status?.execution.engine || 'Browser real-time execution engine'}</small>
                    </article>
                    <article className='astra-status-card'>
                        <span className='astra-status-card__label'>Last successful AI request</span>
                        <strong>{status?.last_successful_ai_request ? status.last_successful_ai_request.model : '—'}</strong>
                        <small>{status?.last_successful_ai_request ? formatDateTime(status.last_successful_ai_request.at) : 'No recorded request for this account yet.'}</small>
                    </article>
                    <article className='astra-status-card'>
                        <span className='astra-status-card__label'>API usage &amp; estimated cost</span>
                        <strong>{status?.usage ? `$${status.usage.estimated_cost_usd.toFixed(4)}` : '—'}</strong>
                        <small>
                            {status?.usage
                                ? `${status.usage.requests} requests · ${status.usage.input_tokens.toLocaleString()} input / ${status.usage.output_tokens.toLocaleString()} output tokens`
                                : 'Sign in and talk to Astra to see usage.'}
                        </small>
                    </article>
                </div>
                {model?.status === 'MODEL_UNAVAILABLE' && (
                    <div className='astra-banner astra-banner--error'>
                        <b>AI activation stopped: model unavailable.</b> {model.error || 'The configured model is not accessible for this OpenAI account.'} No other model
                        was substituted.
                    </div>
                )}
                {model?.status === 'AUTHENTICATION_REQUIRED' && (
                    <div className='astra-banner astra-banner--warn'>
                        <b>OpenAI key missing or rejected.</b> {model.error || 'Add OPENAI_API_KEY on the server.'}
                    </div>
                )}
            </section>

            <div className='astra-grid astra-grid--two'>
                {/* B. COMMAND CENTRE */}
                <section className='astra-panel astra-chat' aria-labelledby='astra-command-heading'>
                    <div className='astra-panel__head'>
                        <div>
                            <h2 id='astra-command-heading'>Astra AI Command Centre</h2>
                            <p>Real GPT responses with tool calling against Deriv data and your saved performance records.</p>
                        </div>
                        <div className='astra-panel__actions'>
                            <button type='button' className='astra-btn astra-btn--ghost' onClick={startNewConversation}>
                                New chat
                            </button>
                        </div>
                    </div>
                    <div className='astra-quick-prompts'>
                        {QUICK_PROMPTS.map(prompt => (
                            <button key={prompt} type='button' onClick={() => void sendMessage(prompt)} disabled={chat_busy || !signed_in}>
                                {prompt}
                            </button>
                        ))}
                    </div>
                    <div className='astra-chat__body'>
                        {conversations.length > 0 && (
                            <aside className='astra-chat__history' aria-label='Conversations'>
                                {conversations.slice(0, 12).map(item => (
                                    <div key={item.id} className={`astra-chat__history-item ${conversation_id === item.id ? 'is-active' : ''}`}>
                                        <button type='button' onClick={() => openConversation(item.id)} title={item.title}>
                                            {item.title || 'Conversation'}
                                        </button>
                                        <button type='button' className='astra-chat__delete' aria-label='Delete conversation' onClick={() => void removeConversation(item.id)}>
                                            ×
                                        </button>
                                    </div>
                                ))}
                            </aside>
                        )}
                        <div className='astra-chat__messages' role='log' aria-live='polite'>
                            {messages.length === 0 && !chat_busy && (
                                <div className='astra-empty'>
                                    <b>Ask Astra to research a market.</b>
                                    <p>
                                        Example: “Research an Over 2 strategy on Volatility 100, save it, then backtest the last 2,000 ticks with the real payout and the
                                        unseen validation window.” Every number in the answer comes from tools.
                                    </p>
                                </div>
                            )}
                            {messages.map(message => (
                                <article key={message.id} className={`astra-message astra-message--${message.role}`}>
                                    <div className='astra-message__meta'>
                                        <b>{message.role === 'assistant' ? 'ASTRA' : 'You'}</b>
                                        {message.role === 'assistant' && message.model && <span>model: {message.model}</span>}
                                        <span>{formatTime(message.created_at)}</span>
                                    </div>
                                    <div className='astra-message__content'>{message.content}</div>
                                    {message.role === 'assistant' && message.tool_trace && message.tool_trace.length > 0 && (
                                        <div className='astra-message__tools'>
                                            {message.tool_trace.map((call, index) => (
                                                <span key={`${message.id}_tool_${index}`} className={call.ok === false ? 'is-failed' : ''}>
                                                    {call.ok === false ? '✕' : '✓'} {call.name}
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                    {message.role === 'assistant' && message.tokens_in !== undefined && (
                                        <div className='astra-message__usage'>
                                            {message.tokens_in.toLocaleString()} input · {message.tokens_out?.toLocaleString()} output tokens · est. $
                                            {Number(message.cost_usd || 0).toFixed(5)}
                                        </div>
                                    )}
                                </article>
                            ))}
                            {chat_busy && (
                                <article className='astra-message astra-message--assistant astra-message--thinking'>
                                    <div className='astra-message__meta'>
                                        <b>ASTRA</b>
                                        <span>thinking and calling tools…</span>
                                    </div>
                                </article>
                            )}
                            <div ref={chat_end_ref} />
                        </div>
                    </div>
                    {chat_error && (
                        <div className='astra-banner astra-banner--error' role='alert'>
                            <b>Astra request failed:</b> {chat_error}
                        </div>
                    )}
                    {last_response_model && (
                        <div className='astra-chat__model-note'>
                            Returned model identifier from the last API response: <code>{last_response_model}</code>
                        </div>
                    )}
                    <div className='astra-chat__composer'>
                        <textarea
                            value={draft}
                            onChange={event => setDraft(event.target.value)}
                            placeholder={signed_in ? 'Tell Astra what to research, test or explain…' : 'Sign in with Deriv to talk to Astra'}
                            rows={2}
                            maxLength={8000}
                            disabled={!signed_in || chat_busy}
                            onKeyDown={event => {
                                if (event.key === 'Enter' && !event.shiftKey) {
                                    event.preventDefault();
                                    void sendMessage();
                                }
                            }}
                        />
                        <button type='button' className='astra-btn astra-btn--primary' onClick={() => void sendMessage()} disabled={!signed_in || chat_busy || !draft.trim()}>
                            {chat_busy ? 'Researching…' : 'Send to Astra'}
                        </button>
                    </div>
                </section>

                {/* E. TRADING CONTROL PANEL */}
                <section className='astra-panel astra-control' aria-labelledby='astra-control-heading'>
                    <div className='astra-panel__head'>
                        <div>
                            <h2 id='astra-control-heading'>Astra Trading Control Panel</h2>
                            <p>The engine acts on live ticks; the AI does not analyse individual ticks.</p>
                        </div>
                        <span className={statusClass(snapshot.status === 'running' ? 'CONNECTED' : snapshot.status === 'error' ? 'ERROR' : snapshot.status === 'paused' || snapshot.status === 'stopping' ? 'CONNECTING' : 'DISCONNECTED')}>
                            {snapshot.status.toUpperCase()}
                        </span>
                    </div>

                    <div className='astra-control__account'>
                        <div>
                            <span>Account</span>
                            <b>{selected_account ? `${selected_account.loginid} · ${selected_account.is_demo ? 'DEMO' : 'REAL'} · ${selected_account.currency}` : '—'}</b>
                        </div>
                        <div>
                            <span>Engine balance</span>
                            <b>{snapshot.currency ? formatMoney(snapshot.balance, snapshot.currency) : selected_account ? formatMoney(selected_account.balance, selected_account.currency) : '—'}</b>
                        </div>
                    </div>
                    {selected_account && !selected_account.is_demo && (
                        <label className='astra-check astra-check--danger'>
                            <input type='checkbox' checked={real_authorized} onChange={event => setRealAuthorized(event.target.checked)} disabled={active} />
                            <span>I explicitly authorize real-money trading on {selected_account.loginid}. Demo trading is the default.</span>
                        </label>
                    )}

                    <div className='astra-form-grid'>
                        <label className='astra-field'>
                            <span>Market (manual or Astra-selected)</span>
                            <select
                                value={manual_market}
                                onChange={event => {
                                    const next_symbol = event.target.value;
                                    setManualMarket(next_symbol);
                                    const matching = approved_strategies.find(item => item.market === next_symbol);
                                    setManualContract(matching?.contract_type || '');
                                    if (matching) pickStrategy(matching.id);
                                }}
                                disabled={active}
                            >
                                <option value=''>Choose a Deriv market</option>
                                {market_options.map(([symbol, label]) => (
                                    <option key={symbol} value={symbol}>
                                        {label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className='astra-field'>
                            <span>Contract</span>
                            <select value={manual_contract} onChange={event => {
                                const next_contract = event.target.value;
                                setManualContract(next_contract);
                                const matching = approved_strategies.find(item => item.market === manual_market && item.contract_type === next_contract);
                                if (matching) pickStrategy(matching.id);
                            }} disabled={active}>
                                <option value=''>{contract_options.length ? 'Choose a contract' : 'No approved contract for this market'}</option>
                                {contract_options.map(item => (
                                    <option key={item} value={item}>
                                        {item}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className='astra-field astra-field--wide'>
                            <span>Astra-approved strategy</span>
                            <select value={strategy_for_selection?.id || ''} onChange={event => pickStrategy(event.target.value)} disabled={active}>
                                <option value=''>{approved_strategies.length ? 'Choose an approved strategy' : 'No approved strategy yet — run a backtest first'}</option>
                                {approved_strategies.map(item => (
                                    <option key={item.id} value={item.id}>
                                        {item.name} · v{item.version} · {item.market} · {item.contract_type}
                                    </option>
                                ))}
                            </select>
                            {symbols_error && <small className='astra-error-text'>{symbols_error}</small>}
                            {manual_market && !strategy_for_selection && (
                                <small className='astra-hint'>No approved strategy matches this market and contract. Ask Astra to research and backtest one first.</small>
                            )}
                        </label>
                        <label className='astra-field'>
                            <span>Execution mode</span>
                            <select value={control.execution_mode} onChange={event => setControl({ ...control, execution_mode: event.target.value as 'standard' | 'fast' | 'super' })} disabled={active}>
                                <option value='standard'>Standard — one trade, wait for settlement</option>
                                <option value='fast'>Fast — skip one tick after a signal</option>
                                <option value='super'>Super — every eligible tick, concurrent</option>
                            </select>
                        </label>
                        <label className='astra-field'>
                            <span>Initial stake ({selected_account?.currency || 'account currency'})</span>
                            <input type='number' min='0.01' step='0.01' value={control.initial_stake} onChange={event => setControl({ ...control, initial_stake: event.target.value })} disabled={active} />
                        </label>
                        <label className='astra-field'>
                            <span>Maximum stake</span>
                            <input type='number' min='0.01' step='0.01' value={control.max_stake} onChange={event => setControl({ ...control, max_stake: event.target.value })} disabled={active} />
                        </label>
                        <label className='astra-field'>
                            <span>Take profit</span>
                            <input type='number' min='0' step='0.01' value={control.take_profit} onChange={event => setControl({ ...control, take_profit: event.target.value })} disabled={active} />
                        </label>
                        <label className='astra-field'>
                            <span>Stop loss</span>
                            <input type='number' min='0' step='0.01' value={control.stop_loss} onChange={event => setControl({ ...control, stop_loss: event.target.value })} disabled={active} />
                        </label>
                        <label className='astra-field'>
                            <span>Max consecutive losses</span>
                            <input type='number' min='1' step='1' value={control.max_consecutive_losses} onChange={event => setControl({ ...control, max_consecutive_losses: event.target.value })} disabled={active} />
                        </label>
                        <label className='astra-field'>
                            <span>Max trades per session</span>
                            <input type='number' min='1' step='1' value={control.max_trades} onChange={event => setControl({ ...control, max_trades: event.target.value })} disabled={active} />
                        </label>
                        <label className='astra-field'>
                            <span>Max open contracts</span>
                            <input type='number' min='1' max='10' step='1' value={control.max_open_contracts} onChange={event => setControl({ ...control, max_open_contracts: event.target.value })} disabled={active} />
                        </label>
                        <label className='astra-field'>
                            <span>Max daily loss</span>
                            <input type='number' min='0' step='0.01' value={control.max_daily_loss} onChange={event => setControl({ ...control, max_daily_loss: event.target.value })} disabled={active} />
                        </label>
                    </div>
                    <label className='astra-check'>
                        <input type='checkbox' checked={control.allow_recovery} onChange={event => setControl({ ...control, allow_recovery: event.target.checked })} disabled={active} />
                        <span>
                            Allow this strategy’s configured recovery stake after a loss (only if the strategy enables it, within the maximum stake and exposure limits).
                        </span>
                    </label>
                    <p className='astra-hint'>
                        Stakes, quotes, payouts and profit/loss always use the active Deriv account currency ({selected_account?.currency || '—'}). The display-currency
                        preference never changes a stake. Tick-driven execution cannot guarantee entry at the exact instant of a tick; Deriv sets the entry from the
                        accepted purchase and contract terms.
                    </p>
                    {start_error && (
                        <div className='astra-banner astra-banner--error' role='alert'>
                            {start_error}
                        </div>
                    )}
                    {snapshot.last_error && (
                        <div className='astra-banner astra-banner--warn'>
                            <b>Last engine error:</b> {snapshot.last_error}
                        </div>
                    )}
                    {snapshot.stop_reason && <div className='astra-banner'>{snapshot.stop_reason}</div>}
                    <div className='astra-control__buttons'>
                        <button type='button' className='astra-btn astra-btn--primary' onClick={startSession} disabled={active || !strategy_for_selection || !signed_in}>
                            START ASTRA
                        </button>
                        <button type='button' className='astra-btn' onClick={() => astraEngine.pause()} disabled={snapshot.status !== 'running'}>
                            PAUSE
                        </button>
                        <button type='button' className='astra-btn' onClick={() => astraEngine.resume()} disabled={snapshot.status !== 'paused'}>
                            RESUME
                        </button>
                        <button type='button' className='astra-btn astra-btn--danger' onClick={() => astraEngine.stop()} disabled={!active}>
                            EMERGENCY STOP
                        </button>
                        {engine_debug_reset && (
                            <button type='button' className='astra-btn astra-btn--ghost' onClick={() => astraEngine.reset()}>
                                Clear session
                            </button>
                        )}
                    </div>
                    <div className='astra-control__metrics'>
                        <div>
                            <span>Realized P/L</span>
                            <b className={snapshot.realized_pnl >= 0 ? 'is-positive' : 'is-negative'}>{snapshot.currency ? formatMoney(snapshot.realized_pnl, snapshot.currency) : '—'}</b>
                        </div>
                        <div>
                            <span>Trades</span>
                            <b>{snapshot.trades}</b>
                        </div>
                        <div>
                            <span>Wins / losses</span>
                            <b>
                                {snapshot.wins} / {snapshot.losses}
                            </b>
                        </div>
                        <div>
                            <span>Open contracts</span>
                            <b>{snapshot.open_contracts.length}</b>
                        </div>
                        <div>
                            <span>Consecutive losses</span>
                            <b>{snapshot.consecutive_losses}</b>
                        </div>
                        <div>
                            <span>Next stake</span>
                            <b>{snapshot.currency ? formatMoney(snapshot.current_stake || Number(control.initial_stake || 0), snapshot.currency) : '—'}</b>
                        </div>
                        <div>
                            <span>Live tick</span>
                            <b>
                                {snapshot.last_tick
                                    ? `${snapshot.last_tick.quote} · digit ${snapshot.last_tick.digit} · ${formatTime(snapshot.last_tick.received_at)}`
                                    : snapshot.tick_status}
                            </b>
                        </div>
                        <div className='astra-metric astra-metric--wide'>
                            <span>Counters</span>
                            <b className='astra-counters'>
                                <span>missed {snapshot.missed_ticks}</span>
                                <span>skipped {snapshot.skipped_ticks}</span>
                                <span>rejected {snapshot.rejected_purchases}</span>
                                <span>dup ticks {snapshot.duplicate_ticks_blocked}</span>
                                <span>dup buys {snapshot.duplicate_purchases_blocked}</span>
                                <span>stale {snapshot.stale_signals}</span>
                            </b>
                        </div>
                    </div>
                    {snapshot.open_contracts.length > 0 && (
                        <div className='astra-open-contracts'>
                            <span>Open contracts (monitored independently until settlement)</span>
                            <ul>
                                {snapshot.open_contracts.map(item => (
                                    <li key={item.contract_id}>
                                        #{item.contract_id} · {item.symbol} {item.contract_type} · {formatMoney(item.stake, snapshot.currency || 'USD')} · opened {formatTime(item.opened_at)}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </section>
            </div>

            {/* C. STRATEGY LABORATORY + BACKTESTS */}
            <section className='astra-panel astra-lab' aria-labelledby='astra-lab-heading'>
                <div className='astra-panel__head'>
                    <div>
                        <h2 id='astra-lab-heading'>Astra Strategy Laboratory</h2>
                        <p>Every strategy is versioned. “Approved” means an unseen validation window beat break-even with a 95% lower bound above it; it is never a guarantee.</p>
                    </div>
                    <div className='astra-panel__actions'>
                        <label className='astra-field astra-field--inline'>
                            <span>Historical ticks</span>
                            <select value={lab_tick_count} onChange={event => setLabTickCount(event.target.value)}>
                                <option value='500'>500 ticks</option>
                                <option value='1000'>1,000 ticks</option>
                                <option value='2000'>2,000 ticks</option>
                                <option value='5000'>5,000 ticks</option>
                            </select>
                        </label>
                    </div>
                </div>
                {lab_error && (
                    <div className='astra-banner astra-banner--error' role='alert'>
                        {lab_error}
                    </div>
                )}
                {strategies.length === 0 ? (
                    <div className='astra-empty'>
                        <b>No strategies saved yet.</b>
                        <p>Ask Astra in the Command Centre to research a market and save a structured strategy, then run a backtest here.</p>
                    </div>
                ) : (
                    <div className='astra-table-wrap'>
                        <table className='astra-table'>
                            <thead>
                                <tr>
                                    <th>Strategy</th>
                                    <th>Market / contract</th>
                                    <th>Version</th>
                                    <th>Status</th>
                                    <th>Latest validation (unseen)</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {strategies.map(strategy => {
                                    const latest = latest_backtest_by_strategy.get(strategy.id);
                                    const validation = latest?.validation;
                                    return (
                                        <tr key={strategy.id} className={selected_strategy_id === strategy.id ? 'is-selected' : ''}>
                                            <td>
                                                <b>{strategy.name}</b>
                                                <small>{strategy.description}</small>
                                            </td>
                                            <td>
                                                {strategy.market} · {strategy.contract_type}
                                                {strategy.barrier !== null && strategy.barrier !== '' ? ` · barrier ${strategy.barrier}` : ''}
                                                <small>Entry: {strategy.entry_conditions?.kind}</small>
                                            </td>
                                            <td>v{strategy.version}</td>
                                            <td>
                                                <span className={statusClass(strategy.status === 'approved' ? 'CONNECTED' : strategy.status === 'rejected' ? 'ERROR' : 'CONNECTING')}>{strategy.status.toUpperCase()}</span>
                                            </td>
                                            <td>
                                                {validation ? (
                                                    <>
                                                        <b className={validation.net_profit >= 0 ? 'is-positive' : 'is-negative'}>{formatMoney(validation.net_profit, 'USD')}</b>
                                                        <small>
                                                            {validation.trades} trades · win {pct(validation.win_rate)} · p95 bound {pct(validation.win_rate_ci_lower)} · max DD {formatMoney(validation.max_drawdown, 'USD')} · streak {validation.max_losing_streak}
                                                        </small>
                                                        <small>
                                                            {latest?.data_source?.payout_source === 'deriv_proposal' ? 'Real Deriv payout' : 'Provided payout'} ×{String((latest?.data_source?.payout_request as { multiplier?: number } | undefined)?.multiplier ?? latest?.metrics?.payout_multiplier ?? '—')} ·{' '}
                                                            {String(latest?.data_source?.tick_count ?? 0)} ticks
                                                        </small>
                                                        <small>{latest?.verdict_reason}</small>
                                                    </>
                                                ) : (
                                                    <small>Not tested. No profitability claim can be made.</small>
                                                )}
                                            </td>
                                            <td>
                                                <div className='astra-table__actions'>
                                                    <button type='button' className='astra-btn astra-btn--ghost' onClick={() => pickStrategy(strategy.id)} disabled={active}>
                                                        Use strategy
                                                    </button>
                                                    <button type='button' className='astra-btn astra-btn--primary' onClick={() => void runBacktest(strategy)} disabled={!!lab_busy_id || !signed_in}>
                                                        {lab_busy_id === strategy.id ? 'Testing…' : 'Run backtest'}
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}

                {backtests.length > 0 && (
                    <div className='astra-lab__history'>
                        <h3>Saved Backtests</h3>
                        <div className='astra-table-wrap'>
                            <table className='astra-table'>
                                <thead>
                                    <tr>
                                        <th>When</th>
                                        <th>Market / contract</th>
                                        <th>Train (70%)</th>
                                        <th>Validation (30%, unseen)</th>
                                        <th>Baseline / break-even</th>
                                        <th>Verdict</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {backtests.slice(0, 12).map(item => (
                                        <tr key={item.id}>
                                            <td>{formatDateTime(item.created_at)}</td>
                                            <td>
                                                {item.symbol} · {item.contract_type}
                                                <small>{String(item.data_source?.tick_count ?? '—')} real ticks · payout ×{String(item.metrics?.payout_multiplier ?? '—')}</small>
                                            </td>
                                            <td>
                                                {item.train ? (
                                                    <>
                                                        {item.train.trades} trades · win {pct(item.train.win_rate)}
                                                        <small>net {formatMoney(item.train.net_profit, 'USD')}</small>
                                                    </>
                                                ) : (
                                                    '—'
                                                )}
                                            </td>
                                            <td>
                                                {item.validation ? (
                                                    <>
                                                        {item.validation.trades} trades · win {pct(item.validation.win_rate)}
                                                        <small>
                                                            net {formatMoney(item.validation.net_profit, 'USD')} · EV/trade {formatMoney(item.validation.expected_value_per_trade, 'USD')}
                                                        </small>
                                                        <small>DD {formatMoney(item.validation.max_drawdown, 'USD')} · max losing streak {item.validation.max_losing_streak}</small>
                                                    </>
                                                ) : (
                                                    '—'
                                                )}
                                            </td>
                                            <td>
                                                Win prob {pct(Number(item.metrics?.baseline_win_probability ?? NaN))}
                                                <small>break-even {pct(Number(item.metrics?.breakeven_probability ?? NaN))}</small>
                                            </td>
                                            <td>
                                                <b>{item.verdict}</b>
                                                <small>{item.verdict_reason}</small>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
            </section>

            <div className='astra-grid astra-grid--two'>
                {/* D. TELEMETRY */}
                <section className='astra-panel' aria-labelledby='astra-telemetry-heading'>
                    <div className='astra-panel__head'>
                        <div>
                            <h2 id='astra-telemetry-heading'>Execution Telemetry</h2>
                            <p>Measured with performance.now() on this device and saved per trade. No speed claim is made without these samples.</p>
                        </div>
                        <span className='astra-chip'>AI decision latency: {snapshot.last_ai_decision_latency_ms === null ? '—' : `${snapshot.last_ai_decision_latency_ms} ms`}</span>
                    </div>
                    <div className='astra-latency-grid'>
                        <LatencyCard label='Tick receipt → strategy evaluation' summary={snapshot.latency_summary.tick_receive_to_eval_ms} />
                        <LatencyCard label='Signal → confirmed purchase' summary={snapshot.latency_summary.signal_to_purchase_ms} />
                        <LatencyCard label='Tick receipt → confirmed purchase' summary={snapshot.latency_summary.total_execution_ms} />
                        <LatencyCard label='Proposal response' summary={snapshot.latency_summary.proposal_response_ms} />
                        <LatencyCard label='Purchase confirmation' summary={snapshot.latency_summary.buy_ack_ms} />
                    </div>
                    <p className='astra-hint'>
                        AI decision latency is the wall-clock time of the last Astra chat response, which is not on the tick execution path. Tick reception latency is
                        visible in the tick timestamp and local receive time above; Deriv server clocks can differ from this device.
                    </p>
                    {snapshot.telemetry_log.length > 0 ? (
                        <div className='astra-table-wrap'>
                            <table className='astra-table astra-table--compact'>
                                <thead>
                                    <tr>
                                        <th>Tick</th>
                                        <th>Stages (ms)</th>
                                        <th>Outcome</th>
                                        <th>Contract</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {snapshot.telemetry_log.slice(0, 12).map((row: TAstraStageTiming, index) => (
                                        <tr key={`${row.signal_id}_${index}`}>
                                            <td>
                                                epoch {row.tick_epoch}
                                                <small>{formatTime(row.tick_received_at)}</small>
                                            </td>
                                            <td>
                                                eval {row.eval_ms} · proposal {row.proposal_response_ms} · buy ack {row.buy_ack_ms}
                                                <small>
                                                    signal→buy {row.signal_to_purchase_ms} · total {row.total_execution_ms}
                                                </small>
                                            </td>
                                            <td>
                                                {row.outcome}
                                                {row.reject_reason ? <small>{row.reject_reason}</small> : null}
                                            </td>
                                            <td>{row.contract_id ? `#${row.contract_id}` : '—'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <div className='astra-empty'>
                            <b>No samples yet.</b>
                            <p>Start a session with an approved strategy to measure real execution latency.</p>
                        </div>
                    )}
                    {snapshot.events.length > 0 && (
                        <div className='astra-events'>
                            {snapshot.events.slice(0, 8).map((item, index) => (
                                <div key={`${item.at}_${index}`} className={`astra-events__row astra-events__row--${item.level}`}>
                                    <span>{formatTime(item.at)}</span>
                                    <p>{item.message}</p>
                                </div>
                            ))}
                        </div>
                    )}
                </section>

                {/* F. RECORDED TRADES & SIGNALS */}
                <section className='astra-panel' aria-labelledby='astra-records-heading'>
                    <div className='astra-panel__head'>
                        <div>
                            <h2 id='astra-records-heading'>Recorded Performance &amp; Signals</h2>
                            <p>Actual Deriv contract results saved under this account. Settled rows are immutable in the backend.</p>
                        </div>
                        {trade_summary && (
                            <span className='astra-chip'>
                                Today: {formatMoney(trade_summary.today_realized_pnl, trade_summary.currency)} · {trade_summary.wins}W / {trade_summary.losses}L
                            </span>
                        )}
                    </div>
                    <h3>Astra Signals</h3>
                    {signals.length === 0 ? (
                        <p className='astra-hint'>No AI signals yet. Astra can create a structured recommendation only for an approved strategy.</p>
                    ) : (
                        <div className='astra-table-wrap'>
                            <table className='astra-table astra-table--compact'>
                                <thead>
                                    <tr>
                                        <th>Market</th>
                                        <th>Instruction</th>
                                        <th>Evidence / risk</th>
                                        <th>Expiry</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {signals.slice(0, 8).map(signal => (
                                        <tr key={signal.id}>
                                            <td>
                                                {signal.symbol} · {signal.contract_type}
                                                <small>stake {formatMoney(signal.stake, signal.currency)}</small>
                                            </td>
                                            <td>
                                                {signal.prediction ?? '—'} · {signal.duration} {signal.duration_unit}
                                                <small>
                                                    est. prob {pct(signal.estimated_probability ?? NaN)} · conf {signal.confidence ?? '—'}
                                                </small>
                                            </td>
                                            <td>
                                                <small>{signal.evidence?.evidence || '—'}</small>
                                                <small>{signal.risk_assessment?.risk_assessment || ''}</small>
                                            </td>
                                            <td>
                                                {formatDateTime(signal.expires_at)}
                                                <small>{signal.status}</small>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    <h3>Trading History</h3>
                    {trades.length === 0 ? (
                        <p className='astra-hint'>No Astra trades recorded for this account yet.</p>
                    ) : (
                        <div className='astra-table-wrap'>
                            <table className='astra-table astra-table--compact'>
                                <thead>
                                    <tr>
                                        <th>Contract</th>
                                        <th>Market</th>
                                        <th>Stake</th>
                                        <th>Status</th>
                                        <th>Profit / loss</th>
                                        <th>Mode</th>
                                        <th>Total ms</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {trades.slice(0, 15).map(trade => (
                                        <tr key={trade.id}>
                                            <td>
                                                #{trade.contract_id}
                                                <small>{formatDateTime(trade.opened_at || trade.created_at)}</small>
                                            </td>
                                            <td>
                                                {trade.symbol} · {trade.contract_type}
                                            </td>
                                            <td>{formatMoney(trade.stake, trade.currency)}</td>
                                            <td>{trade.status}</td>
                                            <td className={(trade.profit ?? 0) >= 0 ? 'is-positive' : 'is-negative'}>{trade.profit === null ? '—' : formatMoney(trade.profit, trade.currency)}</td>
                                            <td>{trade.execution_mode}</td>
                                            <td>{trade.latency?.total_execution_ms !== undefined ? `${trade.latency.total_execution_ms} ms` : '—'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </section>
            </div>

            <footer className='astra-footer'>
                <p>
                    ASTRA is an AI research and execution assistant, not a promise of profit. Deriv synthetic markets carry risk. Historical results and backtests
                    do not guarantee future outcomes. Demo trading is the default.
                </p>
                <p>
                    Model: <code>{model?.returned_id || 'gpt-6.3-astra'}</code> · Provider: OpenAI Responses API · Last status check: {formatDateTime(status?.server_time)}
                </p>
            </footer>
        </main>
    );
};

export default AstraTradingCentre;
