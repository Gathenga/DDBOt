import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
    analyseNexusMarkets,
    buildNexusPlan,
    deleteNexusConversation,
    fetchNexusAuditLogs,
    fetchNexusBacktests,
    fetchNexusConversation,
    fetchNexusConversations,
    fetchNexusRiskEvents,
    fetchNexusSessions,
    fetchNexusSignals,
    fetchNexusStatus,
    fetchNexusStrategies,
    fetchNexusSymbols,
    fetchNexusTrades,
    generateNexusStrategy,
    isNexusSignedIn,
    runNexusBacktest,
    saveNexusStrategy,
    sendNexusMessage,
    startNexusSession,
    updateNexusSession,
    type TNexusAnalysis,
    type TNexusAnalysisResult,
    type TNexusAuditLog,
    type TNexusAutonomousPlan,
    type TNexusBacktest,
    type TNexusConversationSummary,
    type TNexusMessage,
    type TNexusRiskEvent,
    type TNexusSession,
    type TNexusSignal,
    type TNexusStatus,
    type TNexusStrategy,
    type TNexusSymbol,
    type TNexusTrade,
} from '@/nexus/nexus-api';
import {
    nexusEngine,
    type TNexusExecutionConfig,
    type TNexusLatencySummary,
    type TNexusStageTiming,
    type TNexusStrategyInput,
} from '@/nexus/nexus-execution';
import { api_base } from '@/external/bot-skeleton';
import { buildDigitBotXml } from '@/pages/analysis-centre/analysis-utils';
import { getOAuthSession, setActiveOAuthAccount } from '@/utils/deriv-oauth';
import './nexus.scss';

type TTab = 'command' | 'markets' | 'lab' | 'autopilot' | 'performance';

const TABS: Array<{ id: TTab; label: string }> = [
    { id: 'command', label: 'Command Centre' },
    { id: 'markets', label: 'Markets' },
    { id: 'lab', label: 'Strategy Lab' },
    { id: 'autopilot', label: 'Autonomous Trading' },
    { id: 'performance', label: 'History & Audit' },
];

const QUICK_PROMPTS = [
    'Analyse Volatility 75 and find the strongest Over strategy.',
    'Find the best market for Under 7.',
    'Backtest an Even strategy using 2,000 ticks.',
    'Compare all available synthetic markets and rank the strongest opportunities.',
    'Create a strategy that trades Over 2 and recovers with Under 7 after a loss.',
    'Show me today\'s performance.',
    'Explain why you selected this strategy.',
];

const CONTRACT_OPTIONS: Array<{ value: string; label: string }> = [
    { value: 'DIGITOVER', label: 'Over (DIGITOVER)' },
    { value: 'DIGITUNDER', label: 'Under (DIGITUNDER)' },
    { value: 'DIGITMATCH', label: 'Matches (DIGITMATCH)' },
    { value: 'DIGITDIFF', label: 'Differs (DIGITDIFF)' },
    { value: 'DIGITEVEN', label: 'Even (DIGITEVEN)' },
    { value: 'DIGITODD', label: 'Odd (DIGITODD)' },
    { value: 'CALL', label: 'Rise (CALL)' },
    { value: 'PUT', label: 'Fall (PUT)' },
];

const BARRIER_CONTRACTS = new Set(['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF']);

const ENTRY_KINDS = [
    'every_tick',
    'digit_over',
    'digit_under',
    'digit_even',
    'digit_odd',
    'digit_matches',
    'digit_differs',
    'rise',
    'fall',
];

const STATUS_LABEL: Record<string, string> = {
    CONNECTED: 'CONNECTED',
    DISCONNECTED: 'DISCONNECTED',
    CONNECTING: 'CONNECTING',
    AUTHENTICATION_REQUIRED: 'AUTHENTICATION REQUIRED',
    MODEL_UNAVAILABLE: 'UNAVAILABLE',
    ERROR: 'ERROR',
};

const statusClass = (status: string | undefined) => `nexus-status nexus-status--${String(status || 'DISCONNECTED').toLowerCase()}`;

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
        return `${Number(value).toFixed(2)} ${currency}`;
    }
};

const pct = (value: number | null | undefined): string =>
    value === null || value === undefined || !Number.isFinite(value) ? '—' : `${(value * 100).toFixed(1)}%`;

const num = (value: string, fallback = 0): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
};

const contractText = (strategy: TNexusStrategy): string => {
    const barrier = strategy.barrier === null || strategy.barrier === undefined || strategy.barrier === '' ? '' : ` ${strategy.barrier}`;
    return `${strategy.market} · ${strategy.contract_type}${barrier}`;
};

const DEFAULT_CONTROL = {
    initial_stake: '1',
    max_stake: '5',
    max_exposure: '10',
    max_balance_percent: '5',
    take_profit: '20',
    stop_loss: '20',
    max_consecutive_losses: '5',
    max_trades: '20',
    max_open_contracts: '1',
    max_daily_loss: '50',
    execution_mode: 'standard' as 'standard' | 'fast' | 'super',
    allow_recovery: false,
};

const DEFAULT_LAB = {
    name: '',
    description: '',
    market: 'R_100',
    contract_type: 'DIGITOVER',
    barrier: '2',
    entry_kind: 'digit_over',
    initial_stake: '1',
    max_stake: '5',
    duration_ticks: '1',
    recovery_enabled: false,
    recovery_multiplier: '2',
    recovery_max_steps: '3',
    recovery_contract_type: '',
    recovery_barrier: '7',
    max_consecutive_losses: '5',
    max_trades_per_session: '20',
    max_open_contracts: '1',
    take_profit: '20',
    stop_loss: '20',
    max_daily_loss: '50',
};

const LatencyCard = ({ label, summary, hint }: { label: string; summary: TNexusLatencySummary; hint?: string }) => (
    <div className='nexus-latency-card'>
        <span className='nexus-latency-card__label'>{label}</span>
        <div className='nexus-latency-card__row'>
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
        <span className='nexus-latency-card__hint'>{hint || `${summary.samples} sample${summary.samples === 1 ? '' : 's'}`}</span>
    </div>
);

const evidenceClass = (evidence: string | null | undefined) => {
    if (evidence === 'supported') return 'CONNECTED';
    if (evidence === 'no_edge' || evidence === 'payout_unavailable') return 'ERROR';
    return 'CONNECTING';
};

const NexusTradingCentre = () => {
    // The site-wide Deriv OAuth session. Account switching stays explicit.
    const [signed_in, setSignedIn] = useState(() => isNexusSignedIn());
    const [session_account_id, setSessionAccountId] = useState(() => getOAuthSession()?.active_account_id || '');
    const snapshot = useSyncExternalStore(nexusEngine.subscribe, nexusEngine.getSnapshot, nexusEngine.getSnapshot);

    const [tab, setTab] = useState<TTab>('command');
    const [status, setStatus] = useState<TNexusStatus | null>(null);
    const [status_loading, setStatusLoading] = useState(true);
    const [status_error, setStatusError] = useState<string | null>(null);
    const [selected_account_id, setSelectedAccountId] = useState<string>('');

    const [symbols, setSymbols] = useState<TNexusSymbol[]>([]);
    const [symbols_error, setSymbolsError] = useState<string | null>(null);
    const [workspace_error, setWorkspaceError] = useState<string | null>(null);

    const [conversations, setConversations] = useState<TNexusConversationSummary[]>([]);
    const [conversation_id, setConversationId] = useState<string | null>(null);
    const [messages, setMessages] = useState<TNexusMessage[]>([]);
    const [draft, setDraft] = useState('');
    const [chat_busy, setChatBusy] = useState(false);
    const [chat_error, setChatError] = useState<string | null>(null);
    const [prepared_note, setPreparedNote] = useState<string | null>(null);
    const chat_end_ref = useRef<HTMLDivElement | null>(null);
    const status_inflight_ref = useRef(false);
    const current_session_ref = useRef<string | null>(null);

    const [strategies, setStrategies] = useState<TNexusStrategy[]>([]);
    const [backtests, setBacktests] = useState<TNexusBacktest[]>([]);
    const [signals, setSignals] = useState<TNexusSignal[]>([]);
    const [trades, setTrades] = useState<TNexusTrade[]>([]);
    const [trade_summary, setTradeSummary] = useState<{ today_realized_pnl: number; currency: string; wins: number; losses: number; settled: number; realized_pnl: number } | null>(null);
    const [sessions, setSessions] = useState<TNexusSession[]>([]);
    const [audit_logs, setAuditLogs] = useState<TNexusAuditLog[]>([]);
    const [risk_events, setRiskEvents] = useState<TNexusRiskEvent[]>([]);

    const [lab_busy, setLabBusy] = useState<string | null>(null);
    const [lab_error, setLabError] = useState<string | null>(null);
    const [lab_tick_count, setLabTickCount] = useState('2000');
    const [lab, setLab] = useState(DEFAULT_LAB);
    const [editing_strategy_id, setEditingStrategyId] = useState<string | null>(null);

    const [market_contract_type, setMarketContractType] = useState('');
    const [market_barrier, setMarketBarrier] = useState('2');
    const [market_tick_count, setMarketTickCount] = useState('1000');
    const [market_busy, setMarketBusy] = useState(false);
    const [market_error, setMarketError] = useState<string | null>(null);
    const [market_result, setMarketResult] = useState<TNexusAnalysisResult | null>(null);

    const [plan_busy, setPlanBusy] = useState(false);
    const [plan_error, setPlanError] = useState<string | null>(null);
    const [plan_result, setPlanResult] = useState<TNexusAutonomousPlan | null>(null);

    const [manual_market, setManualMarket] = useState('');
    const [manual_contract, setManualContract] = useState('');
    const [selected_strategy_id, setSelectedStrategyId] = useState('');
    const [control, setControl] = useState(DEFAULT_CONTROL);
    const [real_authorized, setRealAuthorized] = useState(false);
    const [start_error, setStartError] = useState<string | null>(null);

    const account = status?.deriv.account || null;
    const accounts = account?.accounts || [];
    const selected_account = accounts.find(item => item.loginid === selected_account_id) || accounts[0] || null;
    const approved_strategies = useMemo(() => strategies.filter(item => item.status === 'approved'), [strategies]);
    const selected_strategy = useMemo(() => strategies.find(item => item.id === selected_strategy_id) || null, [strategies, selected_strategy_id]);

    const refreshStatus = useCallback(
        async (account_id?: string) => {
            if (status_inflight_ref.current) return;
            status_inflight_ref.current = true;
            setStatusLoading(true);
            try {
                const next = await fetchNexusStatus(account_id || selected_account_id || undefined);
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
            }
        },
        [selected_account_id]
    );

    const refreshWorkspace = useCallback(
        async (account_id?: string) => {
            if (!isNexusSignedIn()) return;
            try {
                const [conv, strat, bts, sigs, trade_result, ses, logs, risks] = await Promise.all([
                    fetchNexusConversations(),
                    fetchNexusStrategies(),
                    fetchNexusBacktests(),
                    fetchNexusSignals(),
                    fetchNexusTrades(account_id || selected_account_id || undefined),
                    fetchNexusSessions(),
                    fetchNexusAuditLogs(80),
                    fetchNexusRiskEvents(),
                ]);
                setConversations(conv.conversations || []);
                setStrategies(strat.strategies || []);
                setBacktests(bts.backtests || []);
                setSignals(sigs.signals || []);
                setTrades(trade_result.trades || []);
                setTradeSummary(trade_result.summary || null);
                setSessions(ses.sessions || []);
                setAuditLogs(logs.logs || []);
                setRiskEvents(risks.events || []);
                setWorkspaceError(null);
                setSelectedStrategyId(prev => {
                    if (prev && (strat.strategies || []).some(item => item.id === prev)) return prev;
                    const approved = (strat.strategies || []).filter(item => item.status === 'approved');
                    return approved[0]?.id || (strat.strategies || [])[0]?.id || '';
                });
            } catch (error) {
                setWorkspaceError(error instanceof Error ? error.message : 'The NEXUS workspace could not be loaded.');
            }
        },
        [selected_account_id]
    );

    const refreshSymbols = useCallback(
        async (account_id?: string) => {
            if (!isNexusSignedIn()) return;
            try {
                const result = await fetchNexusSymbols(account_id || selected_account_id || undefined);
                setSymbols(result.symbols || []);
                setSymbolsError(null);
            } catch (error) {
                setSymbolsError(error instanceof Error ? error.message : 'Deriv symbols could not be loaded.');
            }
        },
        [selected_account_id]
    );

    useEffect(() => {
        const syncSession = () => {
            setSignedIn(isNexusSignedIn());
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

    useEffect(() => {
        void refreshStatus();
    }, [refreshStatus]);

    useEffect(() => {
        if (!signed_in) return;
        void refreshWorkspace();
        void refreshSymbols();
    }, [signed_in, refreshWorkspace, refreshSymbols]);

    // Start the shared Deriv WebSocket when the app shell has not started it,
    // so NEXUS can read real ticks, contract lists and quotes from Deriv in the
    // browser when Deriv rate-limits the server gateway.
    useEffect(() => {
        if (!signed_in) return;
        if (!api_base.api) {
            api_base.init?.()?.catch?.(() => undefined);
            return;
        }
        if (!api_base.active_symbols?.length && !api_base.active_symbols_promise) {
            const base = api_base as unknown as { getActiveSymbols?: () => Promise<unknown> };
            const request = base.getActiveSymbols?.();
            if (request) api_base.active_symbols_promise = request;
        }
    }, [signed_in]);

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
        void fetchNexusConversation(conversation_id)
            .then(result => setMessages(result.messages || []))
            .catch(error => setChatError(error instanceof Error ? error.message : 'The conversation could not be loaded.'));
    }, [conversation_id]);

    useEffect(() => {
        chat_end_ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, [messages, chat_busy]);

    useEffect(() => {
        if (!signed_in) return;
        void refreshWorkspace();
    }, [snapshot.trades, signed_in, refreshWorkspace]);

    // Record the end of a session in the audit database once the engine stops.
    useEffect(() => {
        const status_value = snapshot.status;
        if (!current_session_ref.current) return;
        if (status_value === 'stopped' || status_value === 'error') {
            const session_id = current_session_ref.current;
            current_session_ref.current = null;
            void updateNexusSession(session_id, { status: status_value === 'error' ? 'error' : 'stopped', reason: snapshot.stop_reason || 'Session ended.' }).catch(() => undefined);
            void refreshWorkspace();
        }
    }, [snapshot.status, snapshot.stop_reason, refreshWorkspace]);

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
            await deleteNexusConversation(id);
            if (conversation_id === id) startNewConversation();
            void refreshWorkspace();
        } catch (error) {
            setChatError(error instanceof Error ? error.message : 'The conversation could not be deleted.');
        }
    };

    const applyPreparedSession = (action: Record<string, unknown>) => {
        const patch: Partial<typeof DEFAULT_CONTROL> = {};
        if (typeof action.initial_stake === 'number') patch.initial_stake = String(action.initial_stake);
        if (typeof action.max_stake === 'number') {
            patch.max_stake = String(action.max_stake);
            if (typeof action.initial_stake !== 'number' && action.initial_stake === null) patch.initial_stake = String(Math.min(1, action.max_stake));
        }
        if (typeof action.stop_loss === 'number') patch.stop_loss = String(action.stop_loss);
        if (typeof action.take_profit === 'number') patch.take_profit = String(action.take_profit);
        if (typeof action.max_trades === 'number') patch.max_trades = String(action.max_trades);
        setControl(current => ({ ...current, ...patch }));
        if (typeof action.market === 'string' && action.market) setManualMarket(action.market);
        const contract = action.contract as { contract_type?: string; barrier?: number | null } | null | undefined;
        if (contract?.contract_type) setManualContract(contract.contract_type);
        setPreparedNote(
            action.account_mode === 'real'
                ? 'A REAL-account request was prepared. Real trading still needs the explicit confirmation checkbox in Autonomous Trading.'
                : 'Demo session settings were prepared in Autonomous Trading. No purchase was sent. Review the configuration and press Start Autonomous Session.'
        );
        setTab('autopilot');
    };

    const sendMessage = async (text?: string) => {
        const content = (text ?? draft).trim();
        if (!content || chat_busy) return;
        if (!signed_in) {
            setChatError('Sign in with Deriv to use the NEXUS command centre.');
            return;
        }
        setDraft('');
        setChatError(null);
        setChatBusy(true);
        const temp_user: TNexusMessage = { id: `local_${Date.now()}`, role: 'user', content, created_at: Date.now() };
        setMessages(current => [...current, temp_user]);
        try {
            const response = await sendNexusMessage(content, conversation_id, selected_account?.loginid, manual_market || undefined);
            setConversationId(response.conversation_id);
            setMessages(current => [
                ...current.filter(item => item.id !== temp_user.id),
                { ...temp_user },
                {
                    id: response.message.id,
                    role: 'assistant',
                    content: response.message.content,
                    model: response.message.model,
                    engine: response.message.engine,
                    task: response.message.task,
                    created_at: response.message.created_at,
                },
            ]);
            const action = response.action;
            if (action?.type === 'stop') nexusEngine.stop('Stopped by a NEXUS command.');
            else if (action?.type === 'pause') nexusEngine.pause();
            else if (action?.type === 'resume') nexusEngine.resume();
            else if (action?.type === 'prepare_session') applyPreparedSession(action);
            void refreshWorkspace();
            void refreshStatus(selected_account?.loginid);
        } catch (error) {
            setMessages(current => current.filter(item => item.id !== temp_user.id));
            setDraft(content);
            setChatError(error instanceof Error ? error.message : 'NEXUS could not run the instruction.');
        } finally {
            setChatBusy(false);
        }
    };

    const runMarketAnalysis = async () => {
        if (market_busy || !signed_in) return;
        setMarketBusy(true);
        setMarketError(null);
        try {
            const payload: { contract_type?: string; barrier?: number | null; tick_count?: number } = {
                tick_count: Math.min(5000, Math.max(200, Math.round(Number(market_tick_count) || 1000))),
            };
            if (market_contract_type) {
                payload.contract_type = market_contract_type;
                if (BARRIER_CONTRACTS.has(market_contract_type)) {
                    const barrier = Math.round(Number(market_barrier));
                    if (!Number.isInteger(barrier) || barrier < 0 || barrier > 9) throw new Error('The barrier must be a whole number from 0 to 9.');
                    payload.barrier = barrier;
                }
            }
            const result = await analyseNexusMarkets(payload, selected_account?.loginid);
            setMarketResult(result.analysis);
        } catch (error) {
            setMarketError(error instanceof Error ? error.message : 'The market analysis failed.');
        } finally {
            setMarketBusy(false);
        }
    };

    const pickStrategy = (strategy: TNexusStrategy) => {
        setSelectedStrategyId(strategy.id);
        setManualMarket(strategy.market);
        setManualContract(strategy.contract_type);
        setControl(current => ({
            ...current,
            initial_stake: String(strategy.stake_config?.initial_stake ?? current.initial_stake),
            max_stake: String(strategy.stake_config?.max_stake ?? current.max_stake),
            take_profit: String(strategy.risk_limits?.take_profit ?? current.take_profit),
            stop_loss: String(strategy.risk_limits?.stop_loss ?? current.stop_loss),
            max_consecutive_losses: String(strategy.risk_limits?.max_consecutive_losses ?? current.max_consecutive_losses),
            max_trades: String(strategy.risk_limits?.max_trades_per_session ?? current.max_trades),
            max_open_contracts: String(strategy.risk_limits?.max_open_contracts ?? current.max_open_contracts),
            max_daily_loss: String(strategy.risk_limits?.max_daily_loss ?? current.max_daily_loss),
            allow_recovery: strategy.recovery_rules?.enabled === true,
        }));
    };

    const planWithNexus = async () => {
        if (plan_busy || !signed_in) return;
        setPlanBusy(true);
        setPlanError(null);
        setPlanResult(null);
        try {
            const result = await buildNexusPlan(
                {
                    tick_count: 1500,
                    backtest_tick_count: Math.min(5000, Math.max(200, Math.round(Number(lab_tick_count) || 2000))),
                    initial_stake: num(control.initial_stake, 1),
                    max_stake: num(control.max_stake, 5),
                },
                selected_account?.loginid
            );
            setPlanResult(result);
            await refreshWorkspace();
            if (result.plan) {
                pickStrategy(result.plan.strategy);
                setManualMarket(result.plan.market);
                setManualContract(result.plan.strategy.contract_type);
            }
        } catch (error) {
            setPlanError(error instanceof Error ? error.message : 'NEXUS could not build a plan.');
        } finally {
            setPlanBusy(false);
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
    const contract_options = useMemo(
        () => Array.from(new Set(approved_strategies.filter(item => item.market === manual_market).map(item => item.contract_type))),
        [approved_strategies, manual_market]
    );

    const startSession = async () => {
        setStartError(null);
        if (!signed_in || !selected_account) {
            setStartError('Sign in to a Deriv account first.');
            return;
        }
        if (!strategy_for_selection || strategy_for_selection.status !== 'approved') {
            setStartError('Choose an approved strategy. Press "Plan with NEXUS" or run a backtest in the Strategy Lab first.');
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
        if (status?.deriv.status !== 'CONNECTED') {
            setStartError('Deriv account is not connected.');
            return;
        }
        if (status.database?.status !== 'CONNECTED') {
            setStartError('The NEXUS database is not connected. Backend authorization cannot run.');
            return;
        }
        const strategy = strategy_for_selection;
        const strategy_input: TNexusStrategyInput = {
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
        try {
            const initial_stake = num(control.initial_stake, 1);
            const max_stake = num(control.max_stake, 5);
            const config: TNexusExecutionConfig = {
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
                initial_stake,
                max_stake,
                take_profit: Math.max(0, num(control.take_profit, 0)),
                stop_loss: Math.max(0, num(control.stop_loss, 0)),
                max_consecutive_losses: Math.max(1, Math.round(num(control.max_consecutive_losses, 5))),
                max_trades: Math.max(1, Math.round(num(control.max_trades, 20))),
                max_open_contracts: Math.max(1, Math.min(10, Math.round(num(control.max_open_contracts, 1)))),
                max_daily_loss: Math.max(0, num(control.max_daily_loss, 0)),
                execution_mode: control.execution_mode,
                allow_recovery: control.allow_recovery,
                autonomous: true,
                max_exposure: Math.max(0, num(control.max_exposure, 0)),
                max_balance_percent: Math.max(0, num(control.max_balance_percent, 0)),
                today_pnl: trade_summary?.currency === selected_account.currency ? trade_summary.today_realized_pnl : 0,
                ai_decision_latency_ms: null,
            };
            if (!(initial_stake > 0) || initial_stake > max_stake) throw new Error('Initial stake must be greater than 0 and no more than the maximum stake.');
            if (control.allow_recovery && strategy.recovery_rules?.enabled !== true) {
                throw new Error('This strategy does not define recovery rules. Enable them in the Strategy Lab first.');
            }
            const started = nexusEngine.start(config);
            if (!started.ok) {
                setStartError(started.error);
                return;
            }
            setTab('autopilot');
            void startNexusSession(
                {
                    strategy_id: strategy.id,
                    symbol: strategy.market,
                    contract_type: strategy.contract_type,
                    is_demo: selected_account.is_demo,
                    real_authorized: selected_account.is_demo ? true : real_authorized,
                    mode: 'autonomous',
                    config: {
                        initial_stake,
                        max_stake,
                        max_exposure: config.max_exposure,
                        max_balance_percent: config.max_balance_percent,
                        take_profit: config.take_profit,
                        stop_loss: config.stop_loss,
                        max_consecutive_losses: config.max_consecutive_losses,
                        max_trades: config.max_trades,
                        max_open_contracts: config.max_open_contracts,
                        max_daily_loss: config.max_daily_loss,
                        allow_recovery: config.allow_recovery,
                        execution_mode: config.execution_mode,
                    },
                },
                selected_account.loginid
            )
                .then(result => {
                    current_session_ref.current = result.session.id;
                })
                .catch(() => undefined);
        } catch (error) {
            setStartError(error instanceof Error ? error.message : 'The trading configuration is not valid.');
        }
    };

    const stopSession = () => {
        nexusEngine.stop('Emergency STOP pressed. No new purchases will be sent.');
    };

    const buildLabPayload = (name_override?: string) => {
        const barrier_number = Math.round(Number(lab.barrier));
        const contract_type = lab.contract_type;
        if (BARRIER_CONTRACTS.has(contract_type)) {
            if (!Number.isInteger(barrier_number) || barrier_number < 0 || barrier_number > 9) throw new Error('The barrier must be a whole number from 0 to 9.');
        }
        const entry_kind = lab.entry_kind || 'every_tick';
        const entry_conditions: Record<string, unknown> = { kind: entry_kind };
        if (['digit_over', 'digit_under', 'digit_matches', 'digit_differs'].includes(entry_kind)) entry_conditions.barrier = barrier_number;
        const recovery_rules: Record<string, unknown> = {
            enabled: lab.recovery_enabled,
            multiplier: Math.max(1.01, num(lab.recovery_multiplier, 2)),
            max_steps: lab.recovery_enabled ? Math.max(1, Math.min(5, Math.round(num(lab.recovery_max_steps, 3)))) : 0,
        };
        if (lab.recovery_enabled && lab.recovery_contract_type) {
            recovery_rules.contract_type = lab.recovery_contract_type;
            if (BARRIER_CONTRACTS.has(lab.recovery_contract_type)) {
                const recovery_barrier = Math.round(Number(lab.recovery_barrier));
                if (!Number.isInteger(recovery_barrier) || recovery_barrier < 0 || recovery_barrier > 9) throw new Error('The recovery barrier must be a whole number from 0 to 9.');
                recovery_rules.barrier = recovery_barrier;
            }
        }
        const market = (lab.market || '').trim().toUpperCase();
        const contract_label = `${contract_type}${BARRIER_CONTRACTS.has(contract_type) ? ` ${barrier_number}` : ''}`;
        return {
            ...(editing_strategy_id ? { strategy_id: editing_strategy_id } : {}),
            name: (name_override ?? lab.name).trim() || `NEXUS ${market} ${contract_label}`,
            description:
                (lab.description || '').trim() ||
                `NEXUS Strategy Lab rule: trade ${contract_label} on ${market} when the entry condition (${entry_kind}) matches${
                    lab.recovery_enabled ? ', with optional capped recovery after a loss' : ''
                }. Tested on real Deriv ticks with a train window and a separate unseen validation window.`,
            market,
            contract_type,
            barrier: BARRIER_CONTRACTS.has(contract_type) ? barrier_number : null,
            entry_conditions,
            exit_conditions: { duration_ticks: Math.max(1, Math.min(20, Math.round(num(lab.duration_ticks, 1)))) },
            stake_config: { initial_stake: Math.max(0.01, num(lab.initial_stake, 1)), max_stake: Math.max(0.01, num(lab.max_stake, 5)) },
            recovery_rules,
            risk_limits: {
                max_consecutive_losses: Math.max(1, Math.round(num(lab.max_consecutive_losses, 5))),
                max_trades_per_session: Math.max(1, Math.round(num(lab.max_trades_per_session, 20))),
                max_open_contracts: Math.max(1, Math.min(10, Math.round(num(lab.max_open_contracts, 1)))),
                take_profit: Math.max(0, num(lab.take_profit, 0)),
                stop_loss: Math.max(0, num(lab.stop_loss, 0)),
                max_daily_loss: Math.max(0, num(lab.max_daily_loss, 0)),
            },
            evidence: { generated_by: 'nexus-strategy-lab', warning: 'A strategy is a candidate until the unseen validation window passes. It is never a promise of profit.' },
        };
    };

    const loadStrategyIntoLab = (strategy: TNexusStrategy) => {
        setEditingStrategyId(strategy.id);
        setLab(current => ({
            ...current,
            name: strategy.name,
            description: strategy.description,
            market: strategy.market,
            contract_type: strategy.contract_type,
            barrier: String(strategy.barrier ?? 2),
            entry_kind: strategy.entry_conditions?.kind || 'every_tick',
            initial_stake: String(strategy.stake_config?.initial_stake ?? 1),
            max_stake: String(strategy.stake_config?.max_stake ?? 5),
            duration_ticks: String(strategy.exit_conditions?.duration_ticks ?? 1),
            recovery_enabled: strategy.recovery_rules?.enabled === true,
            recovery_multiplier: String(strategy.recovery_rules?.multiplier ?? 2),
            recovery_max_steps: String(strategy.recovery_rules?.max_steps ?? 3),
            recovery_contract_type: strategy.recovery_rules?.contract_type || '',
            recovery_barrier: String(strategy.recovery_rules?.barrier ?? 7),
            max_consecutive_losses: String(strategy.risk_limits?.max_consecutive_losses ?? 5),
            max_trades_per_session: String(strategy.risk_limits?.max_trades_per_session ?? 20),
            max_open_contracts: String(strategy.risk_limits?.max_open_contracts ?? 1),
            take_profit: String(strategy.risk_limits?.take_profit ?? 20),
            stop_loss: String(strategy.risk_limits?.stop_loss ?? 20),
            max_daily_loss: String(strategy.risk_limits?.max_daily_loss ?? 50),
        }));
        setTab('lab');
    };

    const saveLabStrategy = async () => {
        if (lab_busy) return;
        setLabError(null);
        setLabBusy('save');
        try {
            const payload = buildLabPayload();
            if (!payload.market || payload.market.length < 2) throw new Error('Choose a market symbol.');
            const result = await saveNexusStrategy(payload, selected_account?.loginid);
            setEditingStrategyId(result.strategy.id);
            await refreshWorkspace();
        } catch (error) {
            setLabError(error instanceof Error ? error.message : 'The strategy could not be saved.');
        } finally {
            setLabBusy(null);
        }
    };

    const generateLabStrategy = async () => {
        if (lab_busy) return;
        setLabError(null);
        setLabBusy('generate');
        try {
            const payload = buildLabPayload();
            const result = await generateNexusStrategy(
                {
                    market: payload.market,
                    contract_type: payload.contract_type,
                    barrier: payload.barrier,
                    initial_stake: payload.stake_config.initial_stake,
                    max_stake: payload.stake_config.max_stake,
                    risk_limits: payload.risk_limits,
                    ...(lab.recovery_enabled && lab.recovery_contract_type
                        ? { recovery_contract_type: lab.recovery_contract_type, recovery_barrier: BARRIER_CONTRACTS.has(lab.recovery_contract_type) ? num(lab.recovery_barrier, 7) : null }
                        : {}),
                },
                selected_account?.loginid
            );
            await refreshWorkspace();
            loadStrategyIntoLab(result.strategy);
            setTab('lab');
        } catch (error) {
            setLabError(error instanceof Error ? error.message : 'The candidate strategy could not be generated.');
        } finally {
            setLabBusy(null);
        }
    };

    const runLabBacktest = async (strategy: TNexusStrategy) => {
        if (lab_busy) return;
        setLabBusy(strategy.id);
        setLabError(null);
        try {
            const count = Math.min(5000, Math.max(200, Math.round(Number(lab_tick_count) || 2000)));
            await runNexusBacktest(strategy.id, count, selected_account?.loginid, {
                market: strategy.market,
                contract_type: strategy.contract_type,
                barrier: strategy.barrier,
            });
            await refreshWorkspace();
        } catch (error) {
            setLabError(error instanceof Error ? error.message : 'The backtest could not run.');
        } finally {
            setLabBusy(null);
        }
    };

    const exportStrategyXml = (strategy: TNexusStrategy) => {
        try {
            const info = symbols.find(item => item.symbol === strategy.market);
            const xml = buildDigitBotXml({
                symbol: strategy.market,
                market: info?.market || 'synthetic_index',
                submarket: info?.submarket || 'random_index',
                contract_type: strategy.contract_type as Parameters<typeof buildDigitBotXml>[0]['contract_type'],
                prediction: Math.max(0, Math.min(9, Math.round(Number(strategy.barrier) || 0))),
                stake: Number(strategy.stake_config?.initial_stake ?? 1),
                duration: Math.max(1, Math.round(Number(strategy.exit_conditions?.duration_ticks ?? 1))),
                duration_unit: 't',
                currency: selected_account?.currency || 'USD',
            });
            const manifest = JSON.stringify({
                nexus_strategy: {
                    id: strategy.id,
                    name: strategy.name,
                    market: strategy.market,
                    contract_type: strategy.contract_type,
                    barrier: strategy.barrier,
                    entry_conditions: strategy.entry_conditions,
                    stake_config: strategy.stake_config,
                    recovery_rules: strategy.recovery_rules,
                    risk_limits: strategy.risk_limits,
                    status: strategy.status,
                    version: strategy.version,
                    warning: 'A derivative of this rule needs a fresh unseen-data backtest. Recovery staking is optional and can increase losses quickly.',
                },
            }).replace(/--/g, '- -');
            const content = xml.replace(/(<xml\b[^>]*>)/, `$1\n  <!-- nexus-strategy:${manifest} -->`);
            const blob = new Blob([content], { type: 'application/xml' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `${strategy.market}-${strategy.contract_type.toLowerCase()}-nexus.xml`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(url);
        } catch (error) {
            setLabError(error instanceof Error ? error.message : 'The strategy XML could not be exported.');
        }
    };

    const latest_backtest_by_strategy = useMemo(() => {
        const map = new Map<string, TNexusBacktest>();
        backtests.forEach(item => {
            if (item.strategy_id && !map.has(item.strategy_id)) map.set(item.strategy_id, item);
        });
        return map;
    }, [backtests]);

    const active = snapshot.status === 'running' || snapshot.status === 'paused' || snapshot.status === 'stopping';
    const engine_debug_reset = !active && snapshot.status !== 'idle';
    const current_exposure = snapshot.open_contracts.reduce((sum, item) => sum + item.stake, 0);
    const remaining_loss = Math.max(0, num(control.stop_loss, 0) - Math.max(0, -snapshot.realized_pnl));

    return (
        <main className='nexus-page'>
            <header className='nexus-hero'>
                <div className='nexus-hero__orb' aria-hidden='true'>
                    <span />
                    <span />
                    <span />
                </div>
                <div className='nexus-hero__text'>
                    <span className='nexus-hero__eyebrow'>KHABIB FX TRADING HUB · INBUILT AUTONOMOUS INTELLIGENCE</span>
                    <h1>
                        NEXUS AI <span>AUTONOMOUS TRADING INTELLIGENCE</span>
                    </h1>
                    <p>
                        NEXUS runs in this application. It uses deterministic statistical models and real Deriv data. It needs no OpenAI, GPT, Gemini or
                        OpenRouter API key. A Deriv OAuth session is still required for account access and trading.
                    </p>
                    <div className='nexus-hero__chips'>
                        <span className={statusClass('CONNECTED')}>ENGINE CONNECTED</span>
                        <span className='nexus-chip'>Provider: {status?.provider || 'NEXUS AI'}</span>
                        <span className='nexus-chip'>External AI API: NONE</span>
                        <span className='nexus-chip'>Demo-first execution</span>
                    </div>
                </div>
                <div className='nexus-hero__stats'>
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
                <section className='nexus-banner nexus-banner--warn'>
                    <b>Deriv sign-in required.</b> NEXUS shows engine status, but commands, market analysis, backtests, account checks and demo trading need a
                    signed-in Deriv account. Sign in with Deriv from the header, then reload this page.
                </section>
            )}
            {status_error && (
                <section className='nexus-banner nexus-banner--error' role='alert'>
                    <b>Status error:</b> {status_error}
                </section>
            )}
            {workspace_error && (
                <section className='nexus-banner nexus-banner--warn'>
                    <b>Workspace:</b> {workspace_error}
                </section>
            )}

            {/* SYSTEM STATUS STRIP */}
            <section className='nexus-panel nexus-status-panel' aria-labelledby='nexus-status-heading'>
                <div className='nexus-panel__head'>
                    <div>
                        <h2 id='nexus-status-heading'>NEXUS System Status</h2>
                        <p>Every state below comes from a real check. The engine is inbuilt; Deriv, market data and the database are still real external services.</p>
                    </div>
                    <div className='nexus-panel__actions'>
                        {accounts.length > 1 && (
                            <label className='nexus-field nexus-field--inline'>
                                <span>Account</span>
                                <select
                                    value={selected_account?.loginid || ''}
                                    onChange={event => {
                                        const next_id = event.target.value;
                                        setSelectedAccountId(next_id);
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
                        <button
                            type='button'
                            className='nexus-btn nexus-btn--ghost'
                            onClick={() => {
                                void refreshStatus();
                                void refreshWorkspace();
                                void refreshSymbols();
                            }}
                            disabled={status_loading}
                        >
                            {status_loading ? 'Checking…' : 'Refresh'}
                        </button>
                    </div>
                </div>
                <div className='nexus-status-grid'>
                    <article className='nexus-status-card'>
                        <span className='nexus-status-card__label'>Intelligence engine</span>
                        <strong>NEXUS AI (inbuilt)</strong>
                        <small>Engine {status?.engine?.engine || 'nexus-statistical-v1'} · no external AI API · no API key required</small>
                    </article>
                    <article className='nexus-status-card'>
                        <span className='nexus-status-card__label'>External AI provider</span>
                        <span className={statusClass('DISCONNECTED')}>NOT USED</span>
                        <small>No OpenAI, GPT, Gemini or OpenRouter call is made by NEXUS.</small>
                    </article>
                    <article className='nexus-status-card'>
                        <span className='nexus-status-card__label'>Deriv connection</span>
                        <span className={statusClass(status?.deriv.status)}>{STATUS_LABEL[status?.deriv.status || 'AUTHENTICATION_REQUIRED'] || status?.deriv.status}</span>
                        <small>{status?.deriv.error || (account ? `Account ${account.loginid} · ${account.is_demo ? 'Demo' : 'Real'} · ${account.currency}` : 'Sign in required')}</small>
                    </article>
                    <article className='nexus-status-card'>
                        <span className='nexus-status-card__label'>Market data</span>
                        <span className={statusClass(status?.market_data.status)}>{STATUS_LABEL[status?.market_data.status || 'DISCONNECTED'] || status?.market_data.status}</span>
                        <small>{status?.market_data.error || `${status?.market_data.symbol_count ?? 0} real Deriv symbols available`}</small>
                    </article>
                    <article className='nexus-status-card'>
                        <span className='nexus-status-card__label'>Strategy database</span>
                        <span className={statusClass(status?.database.status)}>{STATUS_LABEL[status?.database.status || 'DISCONNECTED'] || status?.database.status}</span>
                        <small>{status?.database.error || 'Strategies, backtests, trades, sessions and audit logs are stored per Deriv account.'}</small>
                    </article>
                    <article className='nexus-status-card'>
                        <span className='nexus-status-card__label'>Execution engine</span>
                        <span className={statusClass(status?.execution.status === 'READY' ? 'CONNECTED' : 'DISCONNECTED')}>{status?.execution.status || 'NOT_READY'}</span>
                        <small>{status?.execution.note || status?.execution.engine || 'Browser real-time execution engine (shared Deriv WebSocket)'}</small>
                    </article>
                </div>
            </section>

            <nav className='nexus-tabs' role='tablist' aria-label='NEXUS workspaces'>
                {TABS.map(item => (
                    <button
                        key={item.id}
                        type='button'
                        role='tab'
                        aria-selected={tab === item.id}
                        className={tab === item.id ? 'is-active' : ''}
                        onClick={() => setTab(item.id)}
                    >
                        {item.label}
                    </button>
                ))}
            </nav>

            {/* ============================ COMMAND CENTRE ============================ */}
            {tab === 'command' && (
                <div className='nexus-grid nexus-grid--two'>
                    <section className='nexus-panel nexus-chat' aria-labelledby='nexus-command-heading'>
                        <div className='nexus-panel__head'>
                            <div>
                                <h2 id='nexus-command-heading'>NEXUS Command Centre</h2>
                                <p>Write an instruction in plain language. The inbuilt interpreter turns it into a structured task. Unsupported instructions are explained, not invented.</p>
                            </div>
                            <div className='nexus-panel__actions'>
                                <button type='button' className='nexus-btn nexus-btn--ghost' onClick={startNewConversation}>
                                    New chat
                                </button>
                            </div>
                        </div>
                        <div className='nexus-quick-prompts'>
                            {QUICK_PROMPTS.map(prompt => (
                                <button key={prompt} type='button' onClick={() => void sendMessage(prompt)} disabled={chat_busy || !signed_in}>
                                    {prompt}
                                </button>
                            ))}
                        </div>
                        <div className='nexus-chat__body'>
                            {conversations.length > 0 && (
                                <aside className='nexus-chat__history' aria-label='Conversations'>
                                    {conversations.slice(0, 12).map(item => (
                                        <div key={item.id} className={`nexus-chat__history-item ${conversation_id === item.id ? 'is-active' : ''}`}>
                                            <button type='button' onClick={() => openConversation(item.id)} title={item.title}>
                                                {item.title || 'Conversation'}
                                            </button>
                                            <button type='button' className='nexus-chat__delete' aria-label='Delete conversation' onClick={() => void removeConversation(item.id)}>
                                                ×
                                            </button>
                                        </div>
                                    ))}
                                </aside>
                            )}
                            <div className='nexus-chat__messages' role='log' aria-live='polite'>
                                {messages.length === 0 && !chat_busy && (
                                    <div className='nexus-empty'>
                                        <b>Give NEXUS an instruction.</b>
                                        <p>
                                            Example: “Analyse Volatility 75 and find the strongest Over strategy.” NEXUS shows the interpretation, the analysis progress, the markets
                                            examined, the statistical findings, the recommended strategy, the risk assessment and a final execution recommendation.
                                        </p>
                                    </div>
                                )}
                                {messages.map(message => (
                                    <article key={message.id} className={`nexus-message nexus-message--${message.role}`}>
                                        <div className='nexus-message__meta'>
                                            <b>{message.role === 'assistant' ? 'NEXUS AI' : 'You'}</b>
                                            {message.role === 'assistant' && message.engine && <span>engine: {message.engine}</span>}
                                            <span>{formatTime(message.created_at)}</span>
                                        </div>
                                        <div className='nexus-message__content'>{message.content}</div>
                                        {message.role === 'assistant' && message.task?.interpretation && (
                                            <div className='nexus-task'>
                                                <div className='nexus-task__row'>
                                                    <span>
                                                        <b>Task interpretation:</b> {message.task.interpretation.label || '—'}
                                                    </span>
                                                    <span>
                                                        <b>Supported:</b> {message.task.interpretation.supported ? 'yes' : 'no'}
                                                    </span>
                                                    {message.task.interpretation.missing?.length > 0 && (
                                                        <span>
                                                            <b>Missing:</b> {message.task.interpretation.missing.join(', ')}
                                                        </span>
                                                    )}
                                                </div>
                                                {message.task.progress && message.task.progress.length > 0 && (
                                                    <ul className='nexus-task__steps'>
                                                        {message.task.progress.map((step, index) => (
                                                            <li key={`${message.id}_step_${index}`}>
                                                                <span className={step.status === 'failed' ? 'is-failed' : step.status === 'running' ? 'is-running' : ''}>{step.status}</span>
                                                                <b>{step.step}</b>
                                                                {step.detail ? <em>{step.detail}</em> : null}
                                                            </li>
                                                        ))}
                                                    </ul>
                                                )}
                                            </div>
                                        )}
                                    </article>
                                ))}
                                {chat_busy && (
                                    <article className='nexus-message nexus-message--assistant nexus-message--thinking'>
                                        <div className='nexus-message__meta'>
                                            <b>NEXUS AI</b>
                                            <span>interpreting the instruction and reading real Deriv data…</span>
                                        </div>
                                    </article>
                                )}
                                <div ref={chat_end_ref} />
                            </div>
                        </div>
                        {chat_error && (
                            <div className='nexus-banner nexus-banner--error' role='alert'>
                                <b>NEXUS command failed:</b> {chat_error}
                            </div>
                        )}
                        {prepared_note && (
                            <div className='nexus-plan-box'>
                                <b>Session settings prepared.</b> {prepared_note}
                            </div>
                        )}
                        <div className='nexus-chat__composer'>
                            <textarea
                                value={draft}
                                onChange={event => setDraft(event.target.value)}
                                placeholder={signed_in ? 'Tell NEXUS what to analyse, test, create or control…' : 'Sign in with Deriv to use NEXUS AI'}
                                rows={2}
                                maxLength={4000}
                                disabled={!signed_in || chat_busy}
                                onKeyDown={event => {
                                    if (event.key === 'Enter' && !event.shiftKey) {
                                        event.preventDefault();
                                        void sendMessage();
                                    }
                                }}
                            />
                            <button type='button' className='nexus-btn nexus-btn--primary' onClick={() => void sendMessage()} disabled={!signed_in || chat_busy || !draft.trim()}>
                                {chat_busy ? 'Working…' : 'Send to NEXUS'}
                            </button>
                        </div>
                    </section>

                    <section className='nexus-panel' aria-labelledby='nexus-overview-heading'>
                        <div className='nexus-panel__head'>
                            <div>
                                <h2 id='nexus-overview-heading'>Intelligence Snapshot</h2>
                                <p>No external model is called. NEXUS uses statistics over real Deriv ticks and real payouts.</p>
                            </div>
                        </div>
                        <div className='nexus-control__metrics'>
                            <div>
                                <span>Saved strategies</span>
                                <b>{strategies.length}</b>
                            </div>
                            <div>
                                <span>Approved by validation</span>
                                <b>{approved_strategies.length}</b>
                            </div>
                            <div>
                                <span>Backtests</span>
                                <b>{backtests.length}</b>
                            </div>
                            <div>
                                <span>Recorded trades</span>
                                <b>{trades.length}</b>
                            </div>
                            <div>
                                <span>Today P/L</span>
                                <b className={(trade_summary?.today_realized_pnl ?? 0) >= 0 ? 'is-positive' : 'is-negative'}>
                                    {trade_summary ? formatMoney(trade_summary.today_realized_pnl, trade_summary.currency) : '—'}
                                </b>
                            </div>
                            <div>
                                <span>Autonomous engine</span>
                                <b>{snapshot.status.toUpperCase()}</b>
                            </div>
                        </div>
                        <div className='nexus-task'>
                            <div className='nexus-task__row'>
                                <span>
                                    <b>Provider:</b> {status?.provider || 'NEXUS AI'}
                                </span>
                                <span>
                                    <b>API:</b> {status?.api || 'Inbuilt deterministic statistical engine'}
                                </span>
                            </div>
                            <div className='nexus-task__row'>
                                <span>
                                    <b>AI API key required:</b> no
                                </span>
                                <span>
                                    <b>Trading data:</b> Deriv OAuth + WebSocket + D1
                                </span>
                            </div>
                        </div>
                        <p className='nexus-hint'>
                            Statistical probabilities are estimates from finite historical samples. They are not guaranteed predictions. NEXUS can and will conclude
                            that no trade is justified.
                        </p>
                        <div className='nexus-control__buttons'>
                            <button type='button' className='nexus-btn nexus-btn--primary' onClick={() => setTab('markets')}>
                                Open Market Intelligence
                            </button>
                            <button type='button' className='nexus-btn' onClick={() => setTab('lab')}>
                                Open Strategy Lab
                            </button>
                            <button type='button' className='nexus-btn' onClick={() => setTab('autopilot')}>
                                Open Autonomous Trading
                            </button>
                        </div>
                    </section>
                </div>
            )}

            {/* ============================ MARKET INTELLIGENCE ============================ */}
            {tab === 'markets' && (
                <section className='nexus-panel' aria-labelledby='nexus-markets-heading'>
                    <div className='nexus-panel__head'>
                        <div>
                            <h2 id='nexus-markets-heading'>Market Intelligence</h2>
                            <p>Real Deriv historical ticks and real payouts. NEXUS analyses up to 10 liquid synthetic markets at a time, skips markets that do not offer the contract, and ranks only measurable evidence.</p>
                        </div>
                    </div>
                    <div className='nexus-form-grid'>
                        <label className='nexus-field'>
                            <span>Contract</span>
                            <select value={market_contract_type} onChange={event => setMarketContractType(event.target.value)} disabled={market_busy}>
                                <option value=''>Screen strongest digit contract</option>
                                {CONTRACT_OPTIONS.filter(item => item.value.startsWith('DIGIT')).map(item => (
                                    <option key={item.value} value={item.value}>
                                        {item.label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className='nexus-field'>
                            <span>Barrier / prediction (0–9)</span>
                            <input type='number' min='0' max='9' step='1' value={market_barrier} onChange={event => setMarketBarrier(event.target.value)} disabled={!BARRIER_CONTRACTS.has(market_contract_type) || market_busy} />
                        </label>
                        <label className='nexus-field'>
                            <span>Ticks per market</span>
                            <select value={market_tick_count} onChange={event => setMarketTickCount(event.target.value)} disabled={market_busy}>
                                <option value='500'>500 ticks</option>
                                <option value='1000'>1,000 ticks</option>
                                <option value='2000'>2,000 ticks</option>
                                <option value='5000'>5,000 ticks</option>
                            </select>
                        </label>
                        <label className='nexus-field nexus-field--wide'>
                            <span>&nbsp;</span>
                            <button type='button' className='nexus-btn nexus-btn--primary' onClick={() => void runMarketAnalysis()} disabled={market_busy || !signed_in}>
                                {market_busy ? 'Analysing real Deriv data…' : 'Run Market Analysis'}
                            </button>
                        </label>
                    </div>
                    <p className='nexus-hint'>
                        Markets are examined live: Volatility indices (1s and standard) and, for a specified contract, Jump indices too. Results show the latest historical tick, digit
                        distribution, rolling probability, change detection, volatility, payout, expected value, sample size and risk. They are not predictions.
                    </p>
                    {market_error && (
                        <div className='nexus-banner nexus-banner--error' role='alert'>
                            {market_error}
                        </div>
                    )}
                    {market_result && (
                        <>
                            <div className='nexus-autopilot-banner'>
                                <div>
                                    <strong>
                                        {market_result.markets_examined} market{market_result.markets_examined === 1 ? '' : 's'} analysed · {market_result.tick_count} ticks each
                                    </strong>
                                    <br />
                                    <small>
                                        {market_result.skipped.length} skipped · {market_result.failed.length} failed ·{' '}
                                        {market_result.has_justified_opportunity
                                            ? 'At least one candidate showed measurable evidence in this sample.'
                                            : 'No market showed measurable evidence above its baseline. No trade is justified now.'}
                                    </small>
                                </div>
                                <span className={statusClass(market_result.has_justified_opportunity ? 'CONNECTED' : 'ERROR')}>
                                    {market_result.has_justified_opportunity ? 'EVIDENCE FOUND' : 'NO TRADE JUSTIFIED'}
                                </span>
                            </div>
                            {(market_result.skipped.length > 0 || market_result.failed.length > 0) && (
                                <p className='nexus-hint'>
                                    Skipped: {market_result.skipped.map(item => `${item.symbol} (${item.reason})`).join('; ') || 'none'}
                                    {market_result.failed.length > 0 ? ` · Failed: ${market_result.failed.map(item => `${item.symbol} (${item.error})`).join('; ')}` : ''}
                                </p>
                            )}
                            <div className='nexus-market-grid'>
                                {market_result.ranking.map((item: TNexusAnalysis) => {
                                    const study = item.analysis?.contract_study;
                                    const digits = item.analysis?.digit_frequency || [];
                                    const recent = item.analysis?.digit_frequency_recent || [];
                                    return (
                                        <article key={item.symbol} className='nexus-market-card'>
                                            <header>
                                                <div>
                                                    <h3>{item.display_name || item.symbol}</h3>
                                                    <small>
                                                        {item.symbol} · {item.contract_label || item.contract?.contract_type} · {item.tick_count ?? item.analysis?.sample_size} real ticks
                                                    </small>
                                                </div>
                                                <span className={statusClass(evidenceClass(study?.evidence))}>{String(study?.evidence || 'unknown').replace('_', ' ')}</span>
                                            </header>
                                            <div className='nexus-market-card__price'>
                                                <span>
                                                    Latest price <b>{item.analysis?.latest_price ?? '—'}</b>
                                                </span>
                                                <span>
                                                    Latest digit <b>{item.analysis?.latest_digit ?? '—'}</b>
                                                </span>
                                                <span>
                                                    Latest tick time <b>{formatTime(item.analysis?.latest_epoch ? item.analysis.latest_epoch * 1000 : null)}</b>
                                                </span>
                                            </div>
                                            <div className='nexus-digits' aria-label='Digit distribution'>
                                                {digits.map((freq, digit) => (
                                                    <div key={digit} className={recent[digit] !== undefined && freq >= 0.1 ? 'is-hot' : ''} title={`Recent 200-tick frequency: ${pct(recent[digit])}`}>
                                                        <b>{digit}</b>
                                                        <span>{pct(freq)}</span>
                                                    </div>
                                                ))}
                                            </div>
                                            <div className='nexus-market-card__stats'>
                                                <div>
                                                    <span>Payout multiplier</span>
                                                    <b>{study?.payout_multiplier ? `×${study.payout_multiplier}` : '—'}</b>
                                                </div>
                                                <div>
                                                    <span>Break-even win rate</span>
                                                    <b>{pct(study?.breakeven_probability)}</b>
                                                </div>
                                                <div>
                                                    <span>Historical win rate</span>
                                                    <b>{pct(study?.empirical_win_probability)}</b>
                                                </div>
                                                <div>
                                                    <span>Random baseline</span>
                                                    <b>{pct(study?.random_baseline_win_probability)}</b>
                                                </div>
                                                <div>
                                                    <span>95% range</span>
                                                    <b>
                                                        {pct(study?.ci_lower)} – {pct(study?.ci_upper)}
                                                    </b>
                                                </div>
                                                <div>
                                                    <span>Expected value / trade</span>
                                                    <b className={(study?.expected_value_per_trade ?? 0) > 0 ? 'is-positive' : 'is-negative'}>
                                                        {study?.expected_value_per_trade === null || study?.expected_value_per_trade === undefined ? '—' : study.expected_value_per_trade}
                                                    </b>
                                                </div>
                                                <div>
                                                    <span>Sample / entries</span>
                                                    <b>
                                                        {study?.sample_size ?? '—'} / {study?.entries ?? '—'}
                                                    </b>
                                                </div>
                                                <div>
                                                    <span>Even / odd</span>
                                                    <b>
                                                        {pct(item.analysis?.even_fraction)} / {pct(item.analysis?.odd_fraction)}
                                                    </b>
                                                </div>
                                                <div>
                                                    <span>Volatility (σ of change)</span>
                                                    <b>{item.analysis?.volatility?.std_dev_change ?? '—'}</b>
                                                </div>
                                                <div>
                                                    <span>Change detected</span>
                                                    <b>{item.analysis?.change_detection?.detected ? 'signal' : 'no'}</b>
                                                </div>
                                            </div>
                                            <p className='nexus-market-card__note'>
                                                <b>Risk:</b> {item.analysis?.risk?.note || '—'}
                                            </p>
                                            <p className='nexus-market-card__note'>
                                                Recent digits (last 30): {(item.analysis?.recent_digits || []).join(' ')}
                                            </p>
                                        </article>
                                    );
                                })}
                            </div>
                            <p className='nexus-hint'>{market_result.note}</p>
                        </>
                    )}
                </section>
            )}

            {/* ============================ STRATEGY LAB ============================ */}
            {tab === 'lab' && (
                <>
                    <section className='nexus-panel nexus-lab' aria-labelledby='nexus-lab-heading'>
                        <div className='nexus-panel__head'>
                            <div>
                                <h2 id='nexus-lab-heading'>Strategy Laboratory</h2>
                                <p>Specify the rules, generate a candidate, edit it and export it into the existing Deriv Bot Builder as XML. Every saved change creates a new version.</p>
                            </div>
                            <div className='nexus-panel__actions'>
                                <label className='nexus-field nexus-field--inline'>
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
                            <div className='nexus-banner nexus-banner--error' role='alert'>
                                {lab_error}
                            </div>
                        )}
                        <div className='nexus-task'>
                            <div className='nexus-task__row'>
                                <span>
                                    <b>{editing_strategy_id ? `Editing strategy ${editing_strategy_id}` : 'New strategy'}</b>
                                </span>
                                {editing_strategy_id && (
                                    <button
                                        type='button'
                                        className='nexus-btn nexus-btn--ghost'
                                        onClick={() => {
                                            setEditingStrategyId(null);
                                            setLab(DEFAULT_LAB);
                                        }}
                                    >
                                        Start new strategy
                                    </button>
                                )}
                            </div>
                        </div>
                        <div className='nexus-strategy-form'>
                            <label className='nexus-field'>
                                <span>Market symbol</span>
                                <input type='text' value={lab.market} onChange={event => setLab({ ...lab, market: event.target.value.toUpperCase() })} placeholder='R_100' list='nexus-symbol-list' />
                                <datalist id='nexus-symbol-list'>
                                    {symbols.slice(0, 200).map(item => (
                                        <option key={item.symbol} value={item.symbol}>
                                            {item.display_name}
                                        </option>
                                    ))}
                                </datalist>
                            </label>
                            <label className='nexus-field'>
                                <span>Contract type</span>
                                <select value={lab.contract_type} onChange={event => setLab({ ...lab, contract_type: event.target.value })}>
                                    {CONTRACT_OPTIONS.map(item => (
                                        <option key={item.value} value={item.value}>
                                            {item.label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className='nexus-field'>
                                <span>Barrier / prediction</span>
                                <input type='number' min='0' max='9' step='1' value={lab.barrier} onChange={event => setLab({ ...lab, barrier: event.target.value })} disabled={!BARRIER_CONTRACTS.has(lab.contract_type)} />
                            </label>
                            <label className='nexus-field'>
                                <span>Prediction condition (entry rule)</span>
                                <select value={lab.entry_kind} onChange={event => setLab({ ...lab, entry_kind: event.target.value })}>
                                    {ENTRY_KINDS.map(kind => (
                                        <option key={kind} value={kind}>
                                            {kind}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className='nexus-field'>
                                <span>Initial stake ({selected_account?.currency || 'account currency'})</span>
                                <input type='number' min='0.01' step='0.01' value={lab.initial_stake} onChange={event => setLab({ ...lab, initial_stake: event.target.value })} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum stake</span>
                                <input type='number' min='0.01' step='0.01' value={lab.max_stake} onChange={event => setLab({ ...lab, max_stake: event.target.value })} />
                            </label>
                            <label className='nexus-field'>
                                <span>Duration (ticks)</span>
                                <input type='number' min='1' max='20' step='1' value={lab.duration_ticks} onChange={event => setLab({ ...lab, duration_ticks: event.target.value })} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum consecutive losses</span>
                                <input type='number' min='1' step='1' value={lab.max_consecutive_losses} onChange={event => setLab({ ...lab, max_consecutive_losses: event.target.value })} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum trades</span>
                                <input type='number' min='1' step='1' value={lab.max_trades_per_session} onChange={event => setLab({ ...lab, max_trades_per_session: event.target.value })} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum open contracts</span>
                                <input type='number' min='1' max='10' step='1' value={lab.max_open_contracts} onChange={event => setLab({ ...lab, max_open_contracts: event.target.value })} />
                            </label>
                            <label className='nexus-field'>
                                <span>Take profit</span>
                                <input type='number' min='0' step='0.01' value={lab.take_profit} onChange={event => setLab({ ...lab, take_profit: event.target.value })} />
                            </label>
                            <label className='nexus-field'>
                                <span>Stop loss</span>
                                <input type='number' min='0' step='0.01' value={lab.stop_loss} onChange={event => setLab({ ...lab, stop_loss: event.target.value })} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum daily loss</span>
                                <input type='number' min='0' step='0.01' value={lab.max_daily_loss} onChange={event => setLab({ ...lab, max_daily_loss: event.target.value })} />
                            </label>
                            <label className='nexus-field'>
                                <span>Strategy name (optional)</span>
                                <input type='text' value={lab.name} onChange={event => setLab({ ...lab, name: event.target.value })} placeholder='Auto-generated when empty' />
                            </label>
                            <label className='nexus-field nexus-field--wide'>
                                <span>Description (optional)</span>
                                <input type='text' value={lab.description} onChange={event => setLab({ ...lab, description: event.target.value })} placeholder='NEXUS writes a description when empty' />
                            </label>
                        </div>
                        <label className='nexus-check'>
                            <input type='checkbox' checked={lab.recovery_enabled} onChange={event => setLab({ ...lab, recovery_enabled: event.target.checked })} />
                            <span>Enable recovery staking and optional recovery contract after a loss</span>
                        </label>
                        {lab.recovery_enabled && (
                            <>
                                <div className='nexus-risk-warning'>
                                    <b>Recovery / martingale warning:</b> after a loss the stake is multiplied and can grow very fast. Losses can increase rapidly and
                                    reach the maximum stake. Recovery is optional. Enable it only when you accept that risk.
                                </div>
                                <div className='nexus-strategy-form'>
                                    <label className='nexus-field'>
                                        <span>Recovery multiplier</span>
                                        <input type='number' min='1.01' step='0.1' value={lab.recovery_multiplier} onChange={event => setLab({ ...lab, recovery_multiplier: event.target.value })} />
                                    </label>
                                    <label className='nexus-field'>
                                        <span>Maximum recovery steps</span>
                                        <input type='number' min='1' max='5' step='1' value={lab.recovery_max_steps} onChange={event => setLab({ ...lab, recovery_max_steps: event.target.value })} />
                                    </label>
                                    <label className='nexus-field'>
                                        <span>Recovery contract (optional)</span>
                                        <select value={lab.recovery_contract_type} onChange={event => setLab({ ...lab, recovery_contract_type: event.target.value })}>
                                            <option value=''>Same contract</option>
                                            {CONTRACT_OPTIONS.filter(item => item.value.startsWith('DIGIT')).map(item => (
                                                <option key={item.value} value={item.value}>
                                                    {item.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    <label className='nexus-field'>
                                        <span>Recovery barrier / prediction</span>
                                        <input
                                            type='number'
                                            min='0'
                                            max='9'
                                            step='1'
                                            value={lab.recovery_barrier}
                                            onChange={event => setLab({ ...lab, recovery_barrier: event.target.value })}
                                            disabled={!BARRIER_CONTRACTS.has(lab.recovery_contract_type)}
                                        />
                                    </label>
                                </div>
                            </>
                        )}
                        <div className='nexus-control__buttons'>
                            <button type='button' className='nexus-btn' onClick={() => void generateLabStrategy()} disabled={!!lab_busy || !signed_in}>
                                {lab_busy === 'generate' ? 'Generating…' : 'Generate candidate from rules'}
                            </button>
                            <button type='button' className='nexus-btn nexus-btn--primary' onClick={() => void saveLabStrategy()} disabled={!!lab_busy || !signed_in}>
                                {lab_busy === 'save' ? 'Saving…' : editing_strategy_id ? 'Save new version' : 'Save strategy'}
                            </button>
                        </div>
                    </section>

                    <section className='nexus-panel nexus-lab'>
                        <div className='nexus-panel__head'>
                            <div>
                                <h2>Saved Strategies</h2>
                                <p>“Approved” means the unseen validation window beat break-even with the 95% lower bound above it. It is never a guarantee.</p>
                            </div>
                        </div>
                        {strategies.length === 0 ? (
                            <div className='nexus-empty'>
                                <b>No strategies saved yet.</b>
                                <p>Create one with the form above, generate a candidate from rules, or ask the Command Centre to create one.</p>
                            </div>
                        ) : (
                            <div className='nexus-table-wrap'>
                                <table className='nexus-table'>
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
                                                        {contractText(strategy)}
                                                        <small>
                                                            Entry: {strategy.entry_conditions?.kind}
                                                            {strategy.recovery_rules?.enabled ? ` · recovery ×${strategy.recovery_rules.multiplier} (${strategy.recovery_rules.max_steps ?? 0} steps)` : ''}
                                                            {strategy.recovery_rules?.contract_type ? ` to ${strategy.recovery_rules.contract_type} ${strategy.recovery_rules.barrier ?? ''}` : ''}
                                                        </small>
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
                                                                    {validation.trades} trades · win {pct(validation.win_rate)} · 95% lower {pct(validation.win_rate_ci_lower)} · max DD {formatMoney(validation.max_drawdown, 'USD')} · streak{' '}
                                                                    {validation.max_losing_streak}
                                                                </small>
                                                                <small>
                                                                    Payout ×{String(latest?.metrics?.payout_multiplier ?? '—')} · {String(latest?.data_source?.tick_count ?? 0)} real ticks · recovery switches{' '}
                                                                    {validation.recovery_switches ?? 0}
                                                                </small>
                                                                <small>{latest?.verdict_reason}</small>
                                                            </>
                                                        ) : (
                                                            <small>Not tested. No profitability claim can be made.</small>
                                                        )}
                                                    </td>
                                                    <td>
                                                        <div className='nexus-table__actions'>
                                                            <button type='button' className='nexus-btn nexus-btn--ghost' onClick={() => loadStrategyIntoLab(strategy)} disabled={active}>
                                                                Edit
                                                            </button>
                                                            <button type='button' className='nexus-btn nexus-btn--ghost' onClick={() => exportStrategyXml(strategy)}>
                                                                Export XML
                                                            </button>
                                                            <button type='button' className='nexus-btn nexus-btn--ghost' onClick={() => pickStrategy(strategy)} disabled={strategy.status !== 'approved' || active}>
                                                                Use in Autopilot
                                                            </button>
                                                            <button type='button' className='nexus-btn nexus-btn--primary' onClick={() => void runLabBacktest(strategy)} disabled={!!lab_busy || !signed_in}>
                                                                {lab_busy === strategy.id ? 'Testing…' : 'Run backtest'}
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
                    </section>
                </>
            )}

            {/* ============================ AUTONOMOUS TRADING ============================ */}
            {tab === 'autopilot' && (
                <>
                    <section className='nexus-panel nexus-control' aria-labelledby='nexus-control-heading'>
                        <div className='nexus-panel__head'>
                            <div>
                                <h2 id='nexus-control-heading'>Autonomous Trading Control</h2>
                                <p>Authorise once. NEXUS then watches live Deriv ticks, waits when conditions do not qualify, executes qualifying trades and enforces every risk limit before each purchase.</p>
                            </div>
                            <span
                                className={statusClass(
                                    snapshot.status === 'running'
                                        ? 'CONNECTED'
                                        : snapshot.status === 'error'
                                          ? 'ERROR'
                                          : snapshot.status === 'paused' || snapshot.status === 'stopping'
                                            ? 'CONNECTING'
                                            : 'DISCONNECTED'
                                )}
                            >
                                {snapshot.status.toUpperCase()}
                            </span>
                        </div>

                        <div className='nexus-autopilot-banner'>
                            <div>
                                <strong>{selected_account ? `${selected_account.loginid} · ${selected_account.currency}` : 'No Deriv account'}</strong>
                                <br />
                                <small>{selected_account ? (selected_account.is_demo ? 'DEMO account — no real money is used.' : 'REAL account — explicit confirmation is required.') : 'Sign in to continue.'}</small>
                            </div>
                            <span className={`nexus-pill ${selected_account?.is_demo ? 'nexus-pill--demo' : 'nexus-pill--real'}`}>{selected_account ? (selected_account.is_demo ? 'DEMO' : 'REAL') : 'NO ACCOUNT'}</span>
                            <div>
                                <small>Available balance</small>
                                <br />
                                <strong>{selected_account ? formatMoney(selected_account.balance, selected_account.currency) : '—'}</strong>
                            </div>
                            <div>
                                <small>Engine balance</small>
                                <br />
                                <strong>{snapshot.currency ? formatMoney(snapshot.balance, snapshot.currency) : '—'}</strong>
                            </div>
                        </div>

                        {prepared_note && (
                            <div className='nexus-plan-box'>
                                <b>Prepared from your command:</b> {prepared_note}
                            </div>
                        )}

                        <div className='nexus-autopilot-banner' style={{ marginTop: 12 }}>
                            <div>
                                <strong>Let NEXUS plan the market and strategy</strong>
                                <br />
                                <small>NEXUS analyses real markets, screens contracts, generates a candidate and only selects it when the unseen validation window passes.</small>
                            </div>
                            <button type='button' className='nexus-btn nexus-btn--primary' onClick={() => void planWithNexus()} disabled={plan_busy || active || !signed_in}>
                                {plan_busy ? 'Analysing and backtesting real data…' : 'Plan with NEXUS'}
                            </button>
                        </div>
                        {plan_error && (
                            <div className='nexus-banner nexus-banner--error' role='alert'>
                                {plan_error}
                            </div>
                        )}
                        {plan_result && (
                            <div className={`nexus-plan-box ${plan_result.plan ? '' : 'nexus-plan-box--rejected'}`}>
                                {plan_result.plan ? (
                                    <>
                                        <b>Selected: {plan_result.plan.market} {plan_result.plan.contract_label}.</b> {plan_result.reason}
                                        <br />
                                        Strategy “{plan_result.plan.strategy.name}” v{plan_result.plan.strategy.version} · validation {plan_result.plan.backtest.validation?.trades} trades · win{' '}
                                        {pct(plan_result.plan.backtest.validation?.win_rate)} · net {plan_result.plan.backtest.validation?.net_profit} ·{' '}
                                        {plan_result.plan.market} examined {plan_result.markets_examined} markets.
                                        <br />
                                        <small>Risk: {plan_result.plan.risk?.note}. Review the configuration below and press Start Autonomous Session.</small>
                                    </>
                                ) : (
                                    <>
                                        <b>No trade is justified now.</b> {plan_result.reason}
                                        {plan_result.attempts.length > 0 && (
                                            <>
                                                <br />
                                                Attempts: {plan_result.attempts.map(item => `${item.symbol} ${item.contract} → ${item.verdict}`).join('; ')}
                                            </>
                                        )}
                                    </>
                                )}
                            </div>
                        )}

                        {selected_account && !selected_account.is_demo && (
                            <label className='nexus-check nexus-check--danger'>
                                <input type='checkbox' checked={real_authorized} onChange={event => setRealAuthorized(event.target.checked)} disabled={active} />
                                <span>I explicitly authorize real-money trading on {selected_account.loginid}. Demo trading is the default.</span>
                            </label>
                        )}

                        <div className='nexus-form-grid'>
                            <label className='nexus-field'>
                                <span>Market</span>
                                <select
                                    value={manual_market}
                                    onChange={event => {
                                        const next_symbol = event.target.value;
                                        setManualMarket(next_symbol);
                                        const matching = approved_strategies.find(item => item.market === next_symbol);
                                        setManualContract(matching?.contract_type || '');
                                        if (matching) pickStrategy(matching);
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
                            <label className='nexus-field'>
                                <span>Contract</span>
                                <select
                                    value={manual_contract}
                                    onChange={event => {
                                        const next_contract = event.target.value;
                                        setManualContract(next_contract);
                                        const matching = approved_strategies.find(item => item.market === manual_market && item.contract_type === next_contract);
                                        if (matching) pickStrategy(matching);
                                    }}
                                    disabled={active}
                                >
                                    <option value=''>{contract_options.length ? 'Choose a contract' : 'No approved contract for this market'}</option>
                                    {contract_options.map(item => (
                                        <option key={item} value={item}>
                                            {item}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className='nexus-field nexus-field--wide'>
                                <span>Approved strategy</span>
                                <select value={strategy_for_selection?.id || ''} onChange={event => {
                                    const found = strategies.find(item => item.id === event.target.value);
                                    if (found) pickStrategy(found);
                                }} disabled={active}>
                                    <option value=''>{approved_strategies.length ? 'Choose an approved strategy' : 'No approved strategy yet — run a backtest or plan first'}</option>
                                    {approved_strategies.map(item => (
                                        <option key={item.id} value={item.id}>
                                            {item.name} · v{item.version} · {item.market} · {item.contract_type}
                                        </option>
                                    ))}
                                </select>
                                {symbols_error && <small className='nexus-error-text'>{symbols_error}</small>}
                                {manual_market && !strategy_for_selection && <small className='nexus-hint'>No approved strategy matches this market and contract. Run a backtest or use “Plan with NEXUS”.</small>}
                            </label>
                            <label className='nexus-field'>
                                <span>Execution mode</span>
                                <select value={control.execution_mode} onChange={event => setControl({ ...control, execution_mode: event.target.value as 'standard' | 'fast' | 'super' })} disabled={active}>
                                    <option value='standard'>Standard — one trade, wait for settlement</option>
                                    <option value='fast'>Fast — skip one tick after a signal</option>
                                    <option value='super'>Super — every eligible tick, concurrent</option>
                                </select>
                            </label>
                            <label className='nexus-field'>
                                <span>Initial stake ({selected_account?.currency || 'account currency'})</span>
                                <input type='number' min='0.01' step='0.01' value={control.initial_stake} onChange={event => setControl({ ...control, initial_stake: event.target.value })} disabled={active} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum stake per trade</span>
                                <input type='number' min='0.01' step='0.01' value={control.max_stake} onChange={event => setControl({ ...control, max_stake: event.target.value })} disabled={active} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum total session exposure</span>
                                <input type='number' min='0' step='0.01' value={control.max_exposure} onChange={event => setControl({ ...control, max_exposure: event.target.value })} disabled={active} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum stake as % of balance</span>
                                <input type='number' min='0' max='100' step='0.1' value={control.max_balance_percent} onChange={event => setControl({ ...control, max_balance_percent: event.target.value })} disabled={active} />
                            </label>
                            <label className='nexus-field'>
                                <span>Session take profit</span>
                                <input type='number' min='0' step='0.01' value={control.take_profit} onChange={event => setControl({ ...control, take_profit: event.target.value })} disabled={active} />
                            </label>
                            <label className='nexus-field'>
                                <span>Session stop loss</span>
                                <input type='number' min='0' step='0.01' value={control.stop_loss} onChange={event => setControl({ ...control, stop_loss: event.target.value })} disabled={active} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum consecutive losses</span>
                                <input type='number' min='1' step='1' value={control.max_consecutive_losses} onChange={event => setControl({ ...control, max_consecutive_losses: event.target.value })} disabled={active} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum number of trades</span>
                                <input type='number' min='1' step='1' value={control.max_trades} onChange={event => setControl({ ...control, max_trades: event.target.value })} disabled={active} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum open contracts</span>
                                <input type='number' min='1' max='10' step='1' value={control.max_open_contracts} onChange={event => setControl({ ...control, max_open_contracts: event.target.value })} disabled={active} />
                            </label>
                            <label className='nexus-field'>
                                <span>Maximum daily loss</span>
                                <input type='number' min='0' step='0.01' value={control.max_daily_loss} onChange={event => setControl({ ...control, max_daily_loss: event.target.value })} disabled={active} />
                            </label>
                        </div>
                        <label className='nexus-check'>
                            <input type='checkbox' checked={control.allow_recovery} onChange={event => setControl({ ...control, allow_recovery: event.target.checked })} disabled={active} />
                            <span>Allow this strategy’s configured recovery stake after a loss (only if the strategy enables recovery, within the maximum stake and exposure limits).</span>
                        </label>
                        {control.allow_recovery && (
                            <div className='nexus-risk-warning'>
                                <b>Recovery is enabled.</b> Stakes can rise after every loss up to the maximum stake. Losses can grow quickly. Keep strict stop and exposure limits.
                            </div>
                        )}
                        <p className='nexus-hint'>
                            Stakes, quotes, payouts and profit/loss always use the active Deriv account currency ({selected_account?.currency || '—'}). The display-currency
                            preference never changes a stake. Tick-driven execution cannot guarantee entry at the exact instant of a tick; Deriv sets the entry from the
                            accepted purchase and contract terms. NEXUS never silently increases stakes or bypasses risk limits.
                        </p>
                        {start_error && (
                            <div className='nexus-banner nexus-banner--error' role='alert'>
                                {start_error}
                            </div>
                        )}
                        {snapshot.last_error && (
                            <div className='nexus-banner nexus-banner--warn'>
                                <b>Last engine error:</b> {snapshot.last_error}
                            </div>
                        )}
                        {snapshot.stop_reason && <div className='nexus-banner'>{snapshot.stop_reason}</div>}
                        <div className='nexus-control__buttons'>
                            <button type='button' className='nexus-btn nexus-btn--primary' onClick={() => void startSession()} disabled={active || !strategy_for_selection || !signed_in}>
                                START AUTONOMOUS SESSION
                            </button>
                            <button type='button' className='nexus-btn' onClick={() => nexusEngine.pause()} disabled={snapshot.status !== 'running'}>
                                PAUSE
                            </button>
                            <button type='button' className='nexus-btn' onClick={() => nexusEngine.resume()} disabled={snapshot.status !== 'paused'}>
                                RESUME
                            </button>
                            <button type='button' className='nexus-btn nexus-btn--danger' onClick={stopSession} disabled={!active}>
                                EMERGENCY STOP
                            </button>
                            {engine_debug_reset && (
                                <button type='button' className='nexus-btn nexus-btn--ghost' onClick={() => nexusEngine.reset()}>
                                    Clear session
                                </button>
                            )}
                        </div>
                        <div className='nexus-task'>
                            <div className='nexus-task__row'>
                                <span>
                                    <b>Engine decision:</b> {snapshot.decision}
                                </span>
                            </div>
                            <div className='nexus-task__row'>
                                <span>
                                    <b>Autonomous:</b> {snapshot.autonomous ? 'yes' : 'no'}
                                </span>
                                <span>
                                    <b>Mode:</b> {snapshot.mode}
                                </span>
                                <span>
                                    <b>Strategy:</b> {snapshot.strategy_name || '—'}
                                </span>
                                <span>
                                    <b>Market:</b> {snapshot.symbol ? `${snapshot.symbol} ${snapshot.contract_type || ''}` : '—'}
                                </span>
                            </div>
                        </div>
                        <div className='nexus-control__metrics'>
                            <div>
                                <span>Session P/L</span>
                                <b className={snapshot.realized_pnl >= 0 ? 'is-positive' : 'is-negative'}>{snapshot.currency ? formatMoney(snapshot.realized_pnl, snapshot.currency) : '—'}</b>
                            </div>
                            <div>
                                <span>Remaining loss allowance</span>
                                <b>{snapshot.currency ? formatMoney(remaining_loss, snapshot.currency) : '—'}</b>
                            </div>
                            <div>
                                <span>Current exposure</span>
                                <b>{snapshot.currency ? formatMoney(current_exposure, snapshot.currency) : '—'}</b>
                            </div>
                            <div>
                                <span>Trades / limit</span>
                                <b>
                                    {snapshot.trades} / {snapshot.trades_limit || '—'}
                                </b>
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
                            <div className='nexus-metric nexus-metric--wide'>
                                <span>Live tick</span>
                                <b>
                                    {snapshot.last_tick
                                        ? `${snapshot.last_tick.quote} · digit ${snapshot.last_tick.digit} · ${formatTime(snapshot.last_tick.received_at)} · feed ${snapshot.tick_status}`
                                        : snapshot.tick_status}
                                </b>
                            </div>
                            <div className='nexus-metric nexus-metric--wide'>
                                <span>Counters</span>
                                <b className='nexus-counters'>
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
                            <div className='nexus-open-contracts'>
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

                    <section className='nexus-panel' aria-labelledby='nexus-telemetry-heading'>
                        <div className='nexus-panel__head'>
                            <div>
                                <h2 id='nexus-telemetry-heading'>Execution Telemetry &amp; Audit Events</h2>
                                <p>Measured with performance.now() on this device and saved per trade. No speed claim is made without these samples.</p>
                            </div>
                            <span className='nexus-chip'>Signal tick is recorded separately from the Deriv-confirmed contract entry.</span>
                        </div>
                        <div className='nexus-latency-grid'>
                            <LatencyCard label='Tick receipt → strategy evaluation' summary={snapshot.latency_summary.tick_receive_to_eval_ms} />
                            <LatencyCard label='Signal → confirmed purchase' summary={snapshot.latency_summary.signal_to_purchase_ms} />
                            <LatencyCard label='Tick receipt → confirmed purchase' summary={snapshot.latency_summary.total_execution_ms} />
                            <LatencyCard label='Proposal response' summary={snapshot.latency_summary.proposal_response_ms} />
                            <LatencyCard label='Purchase confirmation' summary={snapshot.latency_summary.buy_ack_ms} />
                        </div>
                        {snapshot.telemetry_log.length > 0 ? (
                            <div className='nexus-table-wrap'>
                                <table className='nexus-table nexus-table--compact'>
                                    <thead>
                                        <tr>
                                            <th>Tick</th>
                                            <th>Stages (ms)</th>
                                            <th>Outcome</th>
                                            <th>Contract</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {snapshot.telemetry_log.slice(0, 12).map((row: TNexusStageTiming, index) => (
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
                            <div className='nexus-empty'>
                                <b>No samples yet.</b>
                                <p>Start an autonomous session with an approved strategy to measure real execution latency.</p>
                            </div>
                        )}
                        {snapshot.events.length > 0 && (
                            <div className='nexus-events'>
                                {snapshot.events.slice(0, 8).map((item, index) => (
                                    <div key={`${item.at}_${index}`} className={`nexus-events__row nexus-events__row--${item.level}`}>
                                        <span>{formatTime(item.at)}</span>
                                        <p>{item.message}</p>
                                    </div>
                                ))}
                            </div>
                        )}
                    </section>
                </>
            )}

            {/* ============================ HISTORY, TRADES & AUDIT ============================ */}
            {tab === 'performance' && (
                <div className='nexus-grid nexus-grid--two'>
                    <section className='nexus-panel' aria-labelledby='nexus-trades-heading'>
                        <div className='nexus-panel__head'>
                            <div>
                                <h2 id='nexus-trades-heading'>Trading History &amp; Account Performance</h2>
                                <p>Actual Deriv contract results saved under this account. Settled rows are immutable in the backend.</p>
                            </div>
                            {trade_summary && (
                                <span className='nexus-chip'>
                                    Today: {formatMoney(trade_summary.today_realized_pnl, trade_summary.currency)} · {trade_summary.wins}W / {trade_summary.losses}L
                                </span>
                            )}
                        </div>
                        {trades.length === 0 ? (
                            <p className='nexus-hint'>No NEXUS trades recorded for this account yet.</p>
                        ) : (
                            <div className='nexus-table-wrap'>
                                <table className='nexus-table nexus-table--compact'>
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
                                        {trades.slice(0, 20).map(trade => (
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

                        <h3>Session History</h3>
                        {sessions.length === 0 ? (
                            <p className='nexus-hint'>No autonomous sessions recorded yet.</p>
                        ) : (
                            <div className='nexus-table-wrap'>
                                <table className='nexus-table nexus-table--compact'>
                                    <thead>
                                        <tr>
                                            <th>Started</th>
                                            <th>Market</th>
                                            <th>Mode</th>
                                            <th>Account</th>
                                            <th>Status</th>
                                            <th>Reason</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {sessions.slice(0, 12).map(session => (
                                            <tr key={session.id}>
                                                <td>{formatDateTime(session.started_at)}</td>
                                                <td>
                                                    {session.symbol || '—'} · {session.contract_type || '—'}
                                                </td>
                                                <td>{session.mode}</td>
                                                <td>{session.is_demo ? 'demo' : 'real'}</td>
                                                <td>{session.status}</td>
                                                <td>
                                                    <small>{session.reason || '—'}</small>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}

                        <h3>Generated Signals</h3>
                        {signals.length === 0 ? (
                            <p className='nexus-hint'>No structured signals yet. A signal can be created only for an approved strategy.</p>
                        ) : (
                            <div className='nexus-table-wrap'>
                                <table className='nexus-table nexus-table--compact'>
                                    <thead>
                                        <tr>
                                            <th>Market</th>
                                            <th>Contract</th>
                                            <th>Stake</th>
                                            <th>Expiry</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {signals.slice(0, 8).map(signal => (
                                            <tr key={signal.id}>
                                                <td>{signal.symbol}</td>
                                                <td>
                                                    {signal.contract_type} {signal.prediction ?? ''}
                                                </td>
                                                <td>{formatMoney(signal.stake, signal.currency)}</td>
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
                    </section>

                    <section className='nexus-panel' aria-labelledby='nexus-audit-heading'>
                        <div className='nexus-panel__head'>
                            <div>
                                <h2 id='nexus-audit-heading'>Audit Log &amp; Risk Events</h2>
                                <p>Commands, strategy changes, backtests, authorisations, trades, session starts and risk blocks are recorded per account.</p>
                            </div>
                            <button type='button' className='nexus-btn nexus-btn--ghost' onClick={() => void refreshWorkspace()} disabled={!signed_in}>
                                Refresh
                            </button>
                        </div>
                        <h3>Risk Events</h3>
                        {risk_events.length === 0 ? (
                            <p className='nexus-hint'>No risk events recorded.</p>
                        ) : (
                            <div className='nexus-events'>
                                {risk_events.slice(0, 10).map(event => (
                                    <div key={event.id} className='nexus-events__row nexus-events__row--warning'>
                                        <span>{formatTime(event.created_at)}</span>
                                        <p>
                                            <b>{event.kind}</b> — {String(event.detail?.code || event.detail?.reason || event.detail?.error || '')}
                                        </p>
                                    </div>
                                ))}
                            </div>
                        )}
                        <h3>Audit Log</h3>
                        {audit_logs.length === 0 ? (
                            <p className='nexus-hint'>No audit rows recorded yet.</p>
                        ) : (
                            <div className='nexus-events'>
                                {audit_logs.slice(0, 30).map(log => (
                                    <div key={log.id} className='nexus-events__row'>
                                        <span>{formatTime(log.created_at)}</span>
                                        <p>
                                            <b>{log.action}</b>
                                            {log.detail && Object.keys(log.detail).length > 0 ? ` — ${JSON.stringify(log.detail).slice(0, 160)}` : ''}
                                        </p>
                                    </div>
                                ))}
                            </div>
                        )}
                    </section>
                </div>
            )}

            <footer className='nexus-footer'>
                <p>
                    NEXUS AI is an inbuilt autonomous trading intelligence engine, not a promise of profit. Deriv synthetic markets carry risk. Statistical
                    probabilities and backtests do not guarantee future outcomes. Demo trading is the default. Real trading needs explicit authorisation.
                </p>
                <p>
                    Engine: <code>{status?.engine?.engine || 'nexus-statistical-v1'}</code> · Provider: NEXUS AI (inbuilt, no external AI API) · Account currency:{' '}
                    {account?.currency || '—'} · Last status check: {formatDateTime(status?.server_time)}
                </p>
            </footer>
        </main>
    );
};

export default NexusTradingCentre;
