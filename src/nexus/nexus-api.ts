import { withNexusMarketData, type TNexusBacktestHint } from '@/nexus/nexus-market-data';
import { getOAuthSession } from '@/utils/deriv-oauth';

/** Browser client for the NEXUS AI backend. No external AI key exists. */

export type TNexusConnectionState =
    | 'CONNECTED'
    | 'DISCONNECTED'
    | 'CONNECTING'
    | 'AUTHENTICATION_REQUIRED'
    | 'MODEL_UNAVAILABLE'
    | 'ERROR';

export type TNexusStatus = {
    provider: string;
    provider_id: string;
    api: string;
    engine: { provider: string; provider_id: string; api: string; engine: string; external_ai: boolean };
    external_ai: boolean;
    ai_provider_required: boolean;
    ai_api_key_required: boolean;
    model: {
        configured_id: string;
        name: string;
        returned_id: string | null;
        status: TNexusConnectionState;
        http_status: number | null;
        error: string | null;
        error_code: string | null;
    };
    deriv: {
        status: TNexusConnectionState;
        error: string | null;
        account: {
            loginid: string;
            currency: string;
            balance: number;
            is_demo: boolean;
            account_type: string;
            accounts: Array<{ loginid: string; currency: string; balance: number; is_demo: boolean; account_type: string }>;
        } | null;
    };
    market_data: { status: TNexusConnectionState; error: string | null; symbol_count: number };
    database: { status: TNexusConnectionState; error: string | null };
    execution: { status: string; engine: string; note: string | null };
    last_successful_ai_request: { model: string; at: number } | null;
    usage: null;
    server_time: number;
};

export type TNexusContract = { contract_type: string; barrier: number | null; open_barrier?: boolean };

export type TNexusInterpretation = {
    instruction: string;
    supported: boolean;
    intent: string;
    label: string;
    task: Record<string, unknown>;
    missing: string[];
    explanation: string;
    requires_confirmation: boolean;
};

export type TNexusProgressStep = { step: string; status: 'done' | 'running' | 'failed' | string; detail: string | null };

export type TNexusContractStudy = {
    contract_type: string;
    barrier: number | null;
    label: string;
    entries: number;
    wins: number;
    empirical_win_probability: number | null;
    recent_entries?: number;
    recent_win_probability?: number | null;
    random_baseline_win_probability: number | null;
    ci_lower: number | null;
    ci_upper: number | null;
    edge_vs_baseline: number | null;
    payout_multiplier: number | null;
    breakeven_probability: number | null;
    expected_value_per_trade: number | null;
    baseline_ev_per_trade: number | null;
    evidence: 'supported' | 'no_edge' | 'unproven' | 'payout_unavailable' | 'insufficient_data' | string;
    sample_size: number;
    caveat: string;
};

export type TNexusAnalysis = {
    symbol: string;
    display_name: string;
    market: string;
    submarket: string;
    pip_size: number;
    skipped?: boolean;
    reason?: string;
    error?: string;
    tick_count?: number;
    contract?: TNexusContract;
    contract_label?: string;
    latest_price?: number | null;
    latest_digit?: number | null;
    latest_epoch?: number | null;
    recent_digits?: number[];
    offered_contracts?: string[];
    payout?: { multiplier: number; ask_price: number; payout: number } | null;
    payout_error?: string | null;
    analysis?: {
        sample_size: number;
        latest_price: number | null;
        latest_digit: number | null;
        latest_epoch: number | null;
        recent_digits: number[];
        digit_counts: number[];
        digit_frequency: number[];
        digit_frequency_recent: number[];
        even_fraction: number | null;
        odd_fraction: number | null;
        uniformity: { chi_square: number; critical_value_5pct: number; deviates_from_uniform: boolean; note: string };
        change_detection: { recent_window: number; previous_window: number; statistic: number; critical_value_5pct: number; detected: boolean; note: string };
        volatility: { mean_abs_change: number | null; std_dev_change: number | null; max_abs_change: number | null; note: string };
        contract_study: TNexusContractStudy | null;
        risk: { level: string; note: string };
        baseline_note: string;
    };
    score?: number | null;
};

export type TNexusMarketSummary = {
    symbol: string;
    display_name: string;
    contract: TNexusContract;
    contract_label: string;
    tick_count: number;
    payout_multiplier: number | null;
    entries: number | null;
    historical_win_probability: number | null;
    baseline_win_probability: number | null;
    ci_lower: number | null;
    confidence_range: [number | null, number | null];
    edge_vs_baseline: number | null;
    expected_value_per_trade: number | null;
    evidence: string;
    risk: { level: string; note: string } | null;
    change_detected: boolean | null;
    uniformity_chi_square: number | null;
    sample_size: number | null;
    score: number | null;
};

export type TNexusAnalysisResult = {
    tick_count: number;
    requested_contract: TNexusContract | null;
    markets_requested: string[];
    capped: boolean;
    markets_examined: number;
    examined: TNexusAnalysis[];
    skipped: Array<{ symbol: string; reason: string }>;
    failed: Array<{ symbol: string; error: string }>;
    ranking: TNexusAnalysis[];
    has_justified_opportunity: boolean;
    analysed_at: number;
    note: string;
};

export type TNexusMessage = {
    id: string;
    role: 'user' | 'assistant';
    content: string;
    model?: string | null;
    engine?: string | null;
    task?: {
        interpretation?: TNexusInterpretation;
        progress?: TNexusProgressStep[];
        result?: Record<string, unknown> | null;
        action?: Record<string, unknown> | null;
    };
    created_at: number;
};

export type TNexusConversationSummary = { id: string; title: string; created_at: number; updated_at: number };

export type TNexusStrategy = {
    id: string;
    name: string;
    description: string;
    market: string;
    contract_type: string;
    entry_conditions: { kind: string; barrier?: number };
    exit_conditions: { duration_ticks?: number; duration_unit?: string };
    barrier: number | string | null;
    stake_config: { initial_stake?: number; max_stake?: number };
    recovery_rules: { enabled?: boolean; multiplier?: number; max_steps?: number; contract_type?: string; barrier?: number | null };
    risk_limits: Record<string, number>;
    status: 'candidate' | 'approved' | 'rejected' | string;
    version: string;
    validation_results: Record<string, unknown> | null;
    evidence: Record<string, unknown>;
    created_at: number;
    updated_at: number;
};

export type TNexusBacktest = {
    id: string;
    strategy_id: string | null;
    symbol: string;
    contract_type: string;
    params: Record<string, unknown>;
    data_source: Record<string, unknown>;
    train: TNexusWindow | null;
    validation: TNexusWindow | null;
    metrics: Record<string, unknown>;
    verdict: string;
    verdict_reason: string;
    created_at: number;
};

export type TNexusWindow = {
    ticks: number;
    trades: number;
    wins: number;
    losses: number;
    win_rate: number;
    net_profit: number;
    expected_value_per_trade: number | null;
    max_drawdown: number;
    max_losing_streak: number;
    condition_matches: number;
    recovery_switches?: number;
    profit_factor: number | null;
    win_rate_ci_lower?: number;
    win_rate_ci_upper?: number;
    edge_vs_baseline?: number;
};

export type TNexusTrade = {
    id: string;
    contract_id: string;
    signal_id: string | null;
    strategy_id: string | null;
    symbol: string;
    contract_type: string;
    stake: number;
    currency: string;
    status: 'open' | 'settled';
    payout: number | null;
    profit: number | null;
    execution_mode: string;
    latency: Record<string, number | null>;
    telemetry: Record<string, unknown>;
    error: string | null;
    opened_at: number | null;
    settled_at: number | null;
    created_at: number;
    updated_at: number;
};

export type TNexusSignal = {
    id: string;
    strategy_id: string;
    symbol: string;
    contract_type: string;
    prediction: string | null;
    duration: number;
    duration_unit: string;
    stake: number;
    currency: string;
    evidence: { evidence?: string; entry_conditions?: Record<string, unknown> };
    estimated_probability: number | null;
    confidence: number | null;
    risk_assessment: { risk_assessment?: string };
    expires_at: number;
    status: string;
    created_at: number;
};

export type TNexusSession = {
    id: string;
    loginid: string;
    strategy_id: string | null;
    symbol: string | null;
    contract_type: string | null;
    mode: string;
    account_type: string;
    is_demo: boolean;
    status: string;
    reason: string | null;
    config: Record<string, unknown>;
    started_at: number;
    ended_at: number | null;
    updated_at: number;
};

export type TNexusAuditLog = { id: string; action: string; detail: Record<string, unknown>; created_at: number };
export type TNexusRiskEvent = { id: string; kind: string; detail: Record<string, unknown>; created_at: number };

export type TNexusAutonomousPlan = {
    plan: {
        market: string;
        display_name: string;
        pip_size: number;
        contract: TNexusContract;
        contract_label: string;
        analysis: TNexusAnalysis['analysis'];
        strategy: TNexusStrategy;
        backtest: TNexusBacktest;
        risk: { level: string; note: string };
    } | null;
    attempts: Array<{ symbol: string; contract: string; verdict: string; reason: string; strategy_id?: string }>;
    ranking: TNexusAnalysis[];
    markets_examined: number;
    skipped: Array<{ symbol: string; reason: string }>;
    failed: Array<{ symbol: string; error: string }>;
    reason: string;
    analysed_at: number;
};

export type TNexusAuthorizeInput = {
    account_id: string;
    currency: string;
    symbol: string;
    contract_type: string;
    barrier?: number | null;
    stake: number;
    max_stake: number;
    open_positions: number;
    open_exposure: number;
    max_open_contracts: number;
    session_pnl: number;
    daily_pnl: number;
    daily_loss_limit: number;
    stop_loss: number;
    take_profit: number;
    expires_at: number;
    real_authorized: boolean;
    strategy_id: string | null;
    signal_id: string | null;
    execution_mode: string;
    max_exposure?: number;
    max_balance_percent?: number;
    max_consecutive_losses?: number;
    consecutive_losses?: number;
    max_trades?: number;
    trades_done?: number;
    autonomous?: boolean;
};

export type TNexusAuthorizeResult =
    | { authorized: true; checks: Array<{ code: string; ok: boolean; message: string }>; account: { loginid: string; currency: string; balance: number; is_demo: boolean } }
    | { authorized: false; error: string; code?: string; checks?: Array<{ code: string; ok: boolean; message: string }> };

export type TNexusError = Error & { status?: number; code?: string; payload?: Record<string, unknown> };

const API_ROOT = '/api/nexus';

export const isNexusSignedIn = (): boolean => Boolean(getOAuthSession()?.access_token);

export const nexusAuthHeaders = (account_id?: string): Record<string, string> => {
    const session = getOAuthSession();
    if (!session?.access_token) return {};
    return {
        Authorization: `Bearer ${session.access_token}`,
        'X-Nexus-Account': account_id || session.active_account_id || '',
    };
};

const makeError = (message: string, status?: number, code?: string, payload?: Record<string, unknown>): TNexusError => {
    const error = new Error(message) as TNexusError;
    error.status = status;
    error.code = code;
    error.payload = payload;
    return error;
};

export const nexusRequest = async <T>(
    path: string,
    options: { method?: string; body?: unknown; account_id?: string } = {}
): Promise<T> => {
    const headers: Record<string, string> = { Accept: 'application/json', ...nexusAuthHeaders(options.account_id) };
    let body: string | undefined;
    if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(options.body);
    }
    let response: Response;
    try {
        response = await fetch(`${API_ROOT}/${path.replace(/^\/+/, '')}`, {
            method: options.method || 'GET',
            headers,
            body,
            cache: 'no-store',
            credentials: 'same-origin',
        });
    } catch {
        throw makeError('The NEXUS AI service could not be reached. Check that the backend is deployed and you are online.', 0, 'NETWORK_ERROR');
    }
    const content_type = response.headers.get('content-type') || '';
    if (!content_type.includes('application/json')) {
        throw makeError('The NEXUS AI backend is not available on this deployment.', response.status, 'BACKEND_UNAVAILABLE');
    }
    let payload: Record<string, unknown> = {};
    try {
        payload = (await response.json()) as Record<string, unknown>;
    } catch {
        payload = {};
    }
    if (!response.ok) {
        throw makeError(
            String(payload.error || `The NEXUS AI request failed (HTTP ${response.status}).`),
            response.status,
            typeof payload.code === 'string' ? payload.code : undefined,
            payload
        );
    }
    return payload as T;
};

export const fetchNexusStatus = (account_id?: string) => nexusRequest<TNexusStatus>('status', { account_id });

export const fetchNexusConversations = () => nexusRequest<{ conversations: TNexusConversationSummary[] }>('conversations');

export const fetchNexusConversation = (id: string) =>
    nexusRequest<{ conversation: TNexusConversationSummary; messages: TNexusMessage[] }>(`conversations/${encodeURIComponent(id)}`);

export const deleteNexusConversation = (id: string) =>
    nexusRequest<{ message: string }>(`conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const sendNexusMessage = (message: string, conversation_id?: string | null, account_id?: string, default_market?: string) =>
    withNexusMarketData(
        'chat',
        { message, conversation_id: conversation_id || undefined, default_market: default_market || undefined },
        body =>
            nexusRequest<{
                conversation_id: string;
                engine: { provider: string; provider_id: string; api: string; engine: string; external_ai: boolean };
                interpretation: TNexusInterpretation;
                progress: TNexusProgressStep[];
                result: Record<string, unknown> | null;
                action: Record<string, unknown> | null;
                message: {
                    id: string;
                    role: 'assistant';
                    content: string;
                    model: string;
                    model_name: string;
                    engine: string;
                    task: { interpretation: TNexusInterpretation; progress: TNexusProgressStep[]; result: Record<string, unknown> | null; action: Record<string, unknown> | null };
                    created_at: number;
                };
            }>('chat', { method: 'POST', body, account_id })
    );

export const fetchNexusStrategies = () => nexusRequest<{ strategies: TNexusStrategy[] }>('strategies');

export const saveNexusStrategy = (strategy: Record<string, unknown>, account_id?: string) =>
    nexusRequest<{ strategy: TNexusStrategy }>('strategies', { method: 'POST', body: strategy, account_id });

export const generateNexusStrategy = (input: Record<string, unknown>, account_id?: string) =>
    withNexusMarketData('strategies/generate', input, body => nexusRequest<{ strategy: TNexusStrategy; generated: boolean }>('strategies/generate', { method: 'POST', body, account_id }));

export const fetchNexusBacktests = () => nexusRequest<{ backtests: TNexusBacktest[] }>('backtests');

export const runNexusBacktest = (strategy_id: string, tick_count = 2000, account_id?: string, strategy_hint?: TNexusBacktestHint) =>
    withNexusMarketData(
        'backtests',
        { strategy_id, tick_count, ...(strategy_hint ? { strategy_hint } : {}) },
        body => nexusRequest<{ backtest: TNexusBacktest }>('backtests', { method: 'POST', body, account_id })
    );

export const fetchNexusSignals = () => nexusRequest<{ signals: TNexusSignal[] }>('signals');

export const fetchNexusTrades = (account_id?: string, limit = 50) =>
    nexusRequest<{
        trades: TNexusTrade[];
        summary: {
            total: number;
            settled: number;
            open: number;
            wins: number;
            losses: number;
            realized_pnl: number;
            today_realized_pnl: number;
            today_settled_trades: number;
            currency: string;
        };
        account_currency: string;
    }>(`trades?limit=${limit}`, { account_id });

export const recordNexusTrade = (trade: Record<string, unknown>, account_id?: string) =>
    nexusRequest<{ trade: TNexusTrade; idempotent: boolean }>('trades', { method: 'POST', body: trade, account_id });

export const authorizeNexusTrade = (input: TNexusAuthorizeInput, account_id?: string) =>
    nexusRequest<TNexusAuthorizeResult>('trade/authorize', { method: 'POST', body: input, account_id });

export const recordNexusRiskEvent = (kind: string, detail: Record<string, unknown>, account_id?: string) =>
    nexusRequest<{ recorded: boolean }>('risk-events', { method: 'POST', body: { kind, detail }, account_id }).catch(() => ({ recorded: false }));

export const fetchNexusRiskEvents = () => nexusRequest<{ events: TNexusRiskEvent[] }>('risk-events');

export const fetchNexusAuditLogs = (limit = 100) => nexusRequest<{ logs: TNexusAuditLog[] }>(`audit-logs?limit=${limit}`);

export const fetchNexusSessions = () => nexusRequest<{ sessions: TNexusSession[] }>('sessions');

export const startNexusSession = (input: Record<string, unknown>, account_id?: string) =>
    nexusRequest<{ session: TNexusSession }>('sessions', { method: 'POST', body: input, account_id });

export const updateNexusSession = (id: string, patch: Record<string, unknown>, account_id?: string) =>
    nexusRequest<{ session: TNexusSession }>(`sessions/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch, account_id });

export type TNexusSymbol = {
    symbol: string;
    display_name: string;
    market: string;
    submarket: string;
    market_display_name: string;
    submarket_display_name: string;
    pip: number;
    exchange_is_open: boolean;
    is_trading_suspended: boolean;
};

export const fetchNexusSymbols = (account_id?: string, query = '') =>
    nexusRequest<{ total: number; symbols: TNexusSymbol[] }>(`symbols${query ? `?query=${encodeURIComponent(query)}` : ''}`, { account_id });

export const analyseNexusMarkets = (
    input: { symbols?: string[]; contract_type?: string; barrier?: number | null; tick_count?: number },
    account_id?: string
) =>
    withNexusMarketData('markets/analyse', input, body =>
        nexusRequest<{ analysis: TNexusAnalysisResult; summary: TNexusMarketSummary[] }>('markets/analyse', {
            method: 'POST',
            body,
            account_id,
        })
    );

export const buildNexusPlan = (
    input: { symbols?: string[]; contract_type?: string; barrier?: number | null; tick_count?: number; backtest_tick_count?: number; initial_stake?: number; max_stake?: number },
    account_id?: string
) => withNexusMarketData('autonomous/plan', input, body => nexusRequest<TNexusAutonomousPlan>('autonomous/plan', { method: 'POST', body, account_id }));
