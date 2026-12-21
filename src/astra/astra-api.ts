import { getOAuthSession } from '@/utils/deriv-oauth';

/** Browser client for the ASTRA backend. The OpenAI key never reaches here. */

export type TAstraConnectionState =
    | 'CONNECTED'
    | 'DISCONNECTED'
    | 'CONNECTING'
    | 'AUTHENTICATION_REQUIRED'
    | 'MODEL_UNAVAILABLE'
    | 'ERROR';

export type TAstraStatus = {
    provider: string;
    api: string;
    model: {
        configured_id: string;
        name: string;
        returned_id: string | null;
        status: TAstraConnectionState;
        http_status: number | null;
        error: string | null;
        error_code: string | null;
    };
    openai: { status: TAstraConnectionState; error: string | null };
    deriv: {
        status: TAstraConnectionState;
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
    market_data: { status: TAstraConnectionState; error: string | null; symbol_count: number };
    database: { status: TAstraConnectionState; error: string | null };
    execution: { status: string; engine: string; note: string | null };
    last_successful_ai_request: { model: string; at: number } | null;
    usage: {
        requests: number;
        input_tokens: number;
        output_tokens: number;
        cached_tokens: number;
        estimated_cost_usd: number;
        pricing_note: string;
    } | null;
    server_time: number;
};

export type TAstraConversationSummary = { id: string; title: string; created_at: number; updated_at: number };
export type TAstraMessage = {
    id: string;
    role: 'user' | 'assistant';
    content: string;
    model?: string | null;
    tokens_in?: number;
    tokens_out?: number;
    cost_usd?: number;
    tool_trace?: Array<{ name: string; arguments?: Record<string, unknown>; ok?: boolean; result_summary?: unknown }>;
    created_at: number;
};
export type TAstraStrategy = {
    id: string;
    name: string;
    description: string;
    market: string;
    contract_type: string;
    entry_conditions: { kind: string; barrier?: number };
    exit_conditions: { duration_ticks?: number; duration_unit?: string };
    barrier: number | string | null;
    stake_config: { initial_stake?: number; max_stake?: number };
    recovery_rules: { enabled?: boolean; multiplier?: number; max_steps?: number };
    risk_limits: Record<string, number>;
    status: 'candidate' | 'approved' | 'rejected' | string;
    version: string;
    validation_results: Record<string, unknown> | null;
    evidence: Record<string, unknown>;
    created_at: number;
    updated_at: number;
};
export type TAstraBacktest = {
    id: string;
    strategy_id: string | null;
    symbol: string;
    contract_type: string;
    params: Record<string, unknown>;
    data_source: Record<string, unknown>;
    train: TAstraWindow | null;
    validation: TAstraWindow | null;
    metrics: Record<string, unknown>;
    verdict: string;
    verdict_reason: string;
    created_at: number;
};
export type TAstraWindow = {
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
    profit_factor: number | null;
    win_rate_ci_lower?: number;
    win_rate_ci_upper?: number;
    edge_vs_baseline?: number;
};
export type TAstraTrade = {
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
export type TAstraSignal = {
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
export type TAstraAuthorizeInput = {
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
};
export type TAstraAuthorizeResult =
    | { authorized: true; checks: Array<{ code: string; ok: boolean; message: string }>; account: { loginid: string; currency: string; balance: number; is_demo: boolean } }
    | { authorized: false; error: string; code?: string; checks?: Array<{ code: string; ok: boolean; message: string }> };

export type TAstraError = Error & { status?: number; code?: string; payload?: Record<string, unknown> };

const API_ROOT = '/api/astra';

export const isAstraSignedIn = (): boolean => Boolean(getOAuthSession()?.access_token);

export const astraAuthHeaders = (account_id?: string): Record<string, string> => {
    const session = getOAuthSession();
    if (!session?.access_token) return {};
    return {
        Authorization: `Bearer ${session.access_token}`,
        'X-Astra-Account': account_id || session.active_account_id || '',
    };
};

const makeError = (message: string, status?: number, code?: string, payload?: Record<string, unknown>): TAstraError => {
    const error = new Error(message) as TAstraError;
    error.status = status;
    error.code = code;
    error.payload = payload;
    return error;
};

export const astraRequest = async <T>(
    path: string,
    options: { method?: string; body?: unknown; account_id?: string } = {}
): Promise<T> => {
    const headers: Record<string, string> = { Accept: 'application/json', ...astraAuthHeaders(options.account_id) };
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
        throw makeError('The ASTRA service could not be reached. Check that the backend is deployed and you are online.', 0, 'NETWORK_ERROR');
    }
    const content_type = response.headers.get('content-type') || '';
    if (!content_type.includes('application/json')) {
        throw makeError('The ASTRA backend is not available on this deployment.', response.status, 'BACKEND_UNAVAILABLE');
    }
    let payload: Record<string, unknown> = {};
    try {
        payload = (await response.json()) as Record<string, unknown>;
    } catch {
        payload = {};
    }
    if (!response.ok) {
        throw makeError(
            String(payload.error || `The ASTRA request failed (HTTP ${response.status}).`),
            response.status,
            typeof payload.code === 'string' ? payload.code : undefined,
            payload
        );
    }
    return payload as T;
};

export const fetchAstraStatus = (account_id?: string) => astraRequest<TAstraStatus>('status', { account_id });

export const fetchAstraConversations = () => astraRequest<{ conversations: TAstraConversationSummary[] }>('conversations');

export const fetchAstraConversation = (id: string) =>
    astraRequest<{ conversation: TAstraConversationSummary; messages: TAstraMessage[] }>(`conversations/${encodeURIComponent(id)}`);

export const deleteAstraConversation = (id: string) =>
    astraRequest<{ message: string }>(`conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const sendAstraMessage = (message: string, conversation_id?: string | null, account_id?: string) =>
    astraRequest<{
        conversation_id: string;
        message: {
            id: string;
            role: 'assistant';
            content: string;
            model: string;
            model_name: string;
            usage: { input_tokens: number; output_tokens: number; cached_tokens: number };
            cost_usd: number;
            tool_trace: Array<{ name: string; arguments?: Record<string, unknown>; ok?: boolean; result_summary?: unknown }>;
            created_at: number;
        };
        response_id: string | null;
    }>('chat', { method: 'POST', body: { message, conversation_id: conversation_id || undefined }, account_id });

export const fetchAstraStrategies = () => astraRequest<{ strategies: TAstraStrategy[] }>('strategies');

export const fetchAstraBacktests = () => astraRequest<{ backtests: TAstraBacktest[] }>('backtests');

export const runAstraBacktest = (strategy_id: string, tick_count = 2000, account_id?: string) =>
    astraRequest<{ backtest: TAstraBacktest }>('backtests', { method: 'POST', body: { strategy_id, tick_count }, account_id });

export const fetchAstraSignals = () => astraRequest<{ signals: TAstraSignal[] }>('signals');

export const fetchAstraTrades = (account_id?: string, limit = 50) =>
    astraRequest<{
        trades: TAstraTrade[];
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

export const recordAstraTrade = (trade: Record<string, unknown>, account_id?: string) =>
    astraRequest<{ trade: TAstraTrade; idempotent: boolean }>('trades', { method: 'POST', body: trade, account_id });

export const authorizeAstraTrade = (input: TAstraAuthorizeInput, account_id?: string) =>
    astraRequest<TAstraAuthorizeResult>('trade/authorize', { method: 'POST', body: input, account_id });

export const recordAstraRiskEvent = (kind: string, detail: Record<string, unknown>, account_id?: string) =>
    astraRequest<{ recorded: boolean }>('risk-events', { method: 'POST', body: { kind, detail }, account_id }).catch(() => ({ recorded: false }));

export type TAstraSymbol = {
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

export const fetchAstraSymbols = (account_id?: string, query = '') =>
    astraRequest<{ total: number; symbols: TAstraSymbol[] }>(`symbols${query ? `?query=${encodeURIComponent(query)}` : ''}`, { account_id });

export const fetchAstraUsage = (account_id?: string) =>
    astraRequest<{
        totals: { requests: number; input_tokens: number; output_tokens: number; cached_tokens: number; estimated_cost_usd: number };
        recent: Array<Record<string, unknown>>;
        pricing_note: string;
    }>('usage', { account_id });
