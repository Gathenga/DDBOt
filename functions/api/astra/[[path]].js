/**
 * ASTRA AI TRADING CENTRE backend — Cloudflare Pages Functions.
 *
 * Security model:
 *  - OPENAI_API_KEY is read only from the server environment. It never leaves
 *    this function and is never returned to the browser.
 *  - Every account, strategy, backtest, signal and trade row is scoped to the
 *    Deriv loginid verified from the OAuth token in the Authorization header.
 *  - The AI never gets raw SQL. It can call a fixed set of tools.
 *  - Settled trade results are immutable. The execution engine's risk checks
 *    are repeated here before any purchase is authorised.
 */
import { extractDigitsAndPrices,marketStudy, runBacktest } from './backtest.js';
import { ensureAstraSchema, getAstraDb } from './db.js';
import {
    DERIV_PUBLIC_APP_ID,
    DerivApiError,
    fetchActiveSymbols,
    fetchContractsFor,
    fetchPayoutMultiplier,
    fetchTicksHistory,
    isDemoDerivAccount,
    pickDerivAccount,
    verifyDerivToken,
} from './deriv.js';
import { checkAiProvider, getProviderInfo, hasAiProviderKey, runCompatibleChat } from './ai-provider.js';
import {
    checkOpenAIModel,
    createResponse,
    extractFunctionCalls,
    extractOutputText,
    getAstraModel,
    modelDisplayName,
    OpenAIError,
    probeAstraModel,
} from './openai.js';
import {
    BARRIER_CONTRACTS,
    CONTRACT_TYPES,
    ENTRY_CONDITION_KINDS,
    validateStrategy,
    validateTradingConfig,
} from './strategy.js';

const MAX_BODY_BYTES = 512 * 1024;
const MAX_CHAT_ROUNDS = 6;
const MAX_MESSAGE_CHARS = 8000;
const MIN_TICK_COUNT = 100;
const MAX_TICK_COUNT = 5000;
const HARD_MAX_STAKE_DEFAULT = 500;

const SYSTEM_PROMPT = `You are ASTRA, the AI trading intelligence inside KHABIB FX Trading Hub.
You reason about Deriv synthetic indices and other Deriv markets using ONLY data returned by your tools. Never invent a tick, price, balance, payout, win rate or account result.

Rules you must follow:
1. Historical digit frequencies are not predictive evidence. Always compare a result with the random baseline (for example 10% per digit, 50% for Even/Odd) and state the sample size.
2. A strategy is never profitable until a backtest on unseen validation data shows it. Never call an untested strategy profitable. Use run_backtest to test anything before recommending it.
3. Be explicit about fees/payout: Deriv digit contracts have a payout below 2x on many markets, so a win rate can look high and still lose money. Compare win rate with the break-even probability from the real payout.
4. When creating a strategy, call save_strategy with a complete structured strategy (name, description, market, contract type, entry_conditions, exit_conditions, barrier, stake_config, recovery_rules, risk_limits). Then call run_backtest on it. Report weak strategies as rejected or unproven.
5. You may generate a structured trading instruction with propose_signal only for an approved strategy and within its risk limits. The execution engine re-checks every risk limit independently before any purchase.
6. Never guarantee profits or predictions. Explain the evidence, uncertainty and main risks in plain language.
7. Account balances and trade results come from Deriv or the recorded trading database. Do not fabricate them.
8. Use get_deriv_symbols before naming a symbol if you are unsure of it. Supported contract types: ${CONTRACT_TYPES.join(', ')}.`;

const TOOLS = [
    {
        type: 'function',
        name: 'get_deriv_symbols',
        description: 'List real Deriv active symbols (market, display name, pip size, open status). Use this to choose real markets.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Optional text filter, for example volatility, jump, boom, crash, forex.' },
                limit: { type: 'integer', description: 'Maximum symbols to return (1-200).' },
            },
        },
    },
    {
        type: 'function',
        name: 'get_contracts_for',
        description: 'List the contract types Deriv really offers for one symbol, with duration limits.',
        parameters: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] },
    },
    {
        type: 'function',
        name: 'get_market_study',
        description:
            'Fetch real historical ticks from Deriv and return digit frequencies, recent ticks, streaks and (optionally) the historical win rate of a contract type against its random baseline. This is frequency analysis, not proof of prediction.',
        parameters: {
            type: 'object',
            properties: {
                symbol: { type: 'string' },
                count: { type: 'integer', description: 'Number of historical ticks to study (100-5000).' },
                contract_type: { type: 'string', enum: CONTRACT_TYPES },
                barrier: { type: 'integer', description: 'Barrier or prediction digit for digit conditions.' },
            },
            required: ['symbol'],
        },
    },
    {
        type: 'function',
        name: 'get_account_summary',
        description: 'Get the verified Deriv account summary (login id, real/demo, currency, balance) and today’s recorded trading result from the Astra database.',
        parameters: { type: 'object', properties: {} },
    },
    {
        type: 'function',
        name: 'get_performance_history',
        description: 'Get the user’s saved strategies, recent backtests, recent recorded trades and risk events from the Astra database.',
        parameters: { type: 'object', properties: {} },
    },
    {
        type: 'function',
        name: 'save_strategy',
        description:
            'Save a structured, versioned strategy for this user. A new or changed strategy starts as a candidate with no validation result. Save the strategy before running a backtest on it.',
        parameters: {
            type: 'object',
            properties: {
                strategy_id: { type: 'string', description: 'Existing strategy id to create a new version for. Omit for a new strategy.' },
                name: { type: 'string' },
                description: { type: 'string' },
                market: { type: 'string', description: 'Deriv symbol, for example R_100.' },
                contract_type: { type: 'string', enum: CONTRACT_TYPES },
                barrier: { type: ['integer', 'string', 'null'] },
                entry_conditions: {
                    type: 'object',
                    properties: {
                        kind: { type: 'string', enum: ENTRY_CONDITION_KINDS },
                        barrier: { type: 'integer' },
                    },
                },
                exit_conditions: {
                    type: 'object',
                    properties: { duration_ticks: { type: 'integer' } },
                },
                stake_config: {
                    type: 'object',
                    properties: { initial_stake: { type: 'number' }, max_stake: { type: 'number' } },
                },
                recovery_rules: {
                    type: 'object',
                    properties: { enabled: { type: 'boolean' }, multiplier: { type: 'number' }, max_steps: { type: 'integer' } },
                },
                risk_limits: {
                    type: 'object',
                    properties: {
                        max_consecutive_losses: { type: 'integer' },
                        max_trades_per_session: { type: 'integer' },
                        max_open_contracts: { type: 'integer' },
                        take_profit: { type: 'number' },
                        stop_loss: { type: 'number' },
                        max_daily_loss: { type: 'number' },
                    },
                },
                evidence: { type: 'object' },
            },
            required: ['name', 'description', 'market', 'contract_type'],
        },
    },
    {
        type: 'function',
        name: 'run_backtest',
        description:
            'Fetch real Deriv historical ticks, get the real payout multiplier from a Deriv proposal (or use a supplied one), split the data into train and unseen validation windows, and save the backtest. For an existing strategy pass strategy_id; otherwise pass the strategy fields inline.',
        parameters: {
            type: 'object',
            properties: {
                strategy_id: { type: 'string' },
                name: { type: 'string' },
                description: { type: 'string' },
                symbol: { type: 'string' },
                contract_type: { type: 'string', enum: CONTRACT_TYPES },
                barrier: { type: ['integer', 'string', 'null'] },
                entry_conditions: { type: 'object' },
                duration_ticks: { type: 'integer' },
                stake_config: { type: 'object' },
                recovery_rules: { type: 'object' },
                risk_limits: { type: 'object' },
                tick_count: { type: 'integer', description: 'Historical ticks to test (200-5000).' },
                payout_multiplier: { type: 'number', description: 'Only if a real payout was already fetched.' },
            },
        },
    },
    {
        type: 'function',
        name: 'compare_strategies',
        description: 'Compare saved strategies side by side using their latest backtests and recorded trades.',
        parameters: { type: 'object', properties: { strategy_ids: { type: 'array', items: { type: 'string' } } }, required: ['strategy_ids'] },
    },
    {
        type: 'function',
        name: 'propose_signal',
        description:
            'Create a structured trading instruction for an APPROVED strategy. It is saved as a recommendation only; no trade is placed by this tool. The user must start the execution controller.',
        parameters: {
            type: 'object',
            properties: {
                strategy_id: { type: 'string' },
                symbol: { type: 'string' },
                contract_type: { type: 'string', enum: CONTRACT_TYPES },
                prediction: { type: ['integer', 'string', 'null'] },
                duration: { type: 'integer' },
                stake: { type: 'number' },
                entry_conditions: { type: 'object' },
                evidence: { type: 'string' },
                estimated_probability: { type: 'number' },
                confidence: { type: 'number' },
                risk_assessment: { type: 'string' },
                expires_in_seconds: { type: 'integer' },
            },
            required: ['strategy_id', 'symbol', 'contract_type', 'stake', 'evidence', 'risk_assessment'],
        },
    },
];

const json = (data, status = 200, extra = {}) =>
    new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            ...extra,
        },
    });

const fail = (message, status = 400, extra = {}) => json({ error: message, ...extra }, status);
const now = () => Date.now();
const makeId = prefix => `${prefix}_${crypto.randomUUID()}`;
const cleanText = (value, max = 500) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const safeJson = (value, fallback) => {
    try {
        return JSON.parse(value);
    } catch {
        return fallback;
    }
};
const round = (value, places = 4) => {
    if (!Number.isFinite(Number(value))) return null;
    const factor = 10 ** places;
    return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
};

async function readJson(request) {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return { error: 'The request is too large.' };
    try {
        const body = JSON.parse(text || '{}');
        if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'The request body is not valid.' };
        return { body };
    } catch {
        return { error: 'The request body is not valid JSON.' };
    }
}

const SYMBOLS_CACHE_MS = 15 * 60 * 1000;
const SYMBOLS_BACKOFF_MS = 45 * 1000;
let symbols_inflight = null;
let symbols_backoff_until = 0;

const isRateLimitError = error => error?.code === 'DERIV_RATE_LIMITED' || /429|rate limit/i.test(String(error?.message || ''));

const readCacheRow = async (db, key) => {
    try {
        return await db.prepare('SELECT value, updated_at FROM astra_cache WHERE key = ?').bind(key).first();
    } catch {
        return null;
    }
};

/** Cache the real Deriv symbols list in D1 so public status checks do not hit rate limits. */
async function fetchSymbolsCached(context, options) {
    const db = getAstraDb(context.env);
    const now = Date.now();
    let stale = null;
    if (db) {
        await ensureAstraSchema(db);
        const row = await readCacheRow(db, 'active_symbols');
        if (row) {
            try {
                const cached = JSON.parse(row.value || '[]');
                if (Array.isArray(cached) && cached.length) {
                    if (now - Number(row.updated_at) < SYMBOLS_CACHE_MS) return cached;
                    stale = cached;
                }
            } catch {
                // Ignore a corrupted cache row and fetch fresh symbols.
            }
        }
        // Cross-isolate backoff: after a 429, serve the stale cache or fail
        // fast instead of adding load to the rate-limited gateway.
        const backoff = await readCacheRow(db, 'active_symbols_backoff');
        const backoff_until = Math.max(symbols_backoff_until, Number(backoff?.value) || 0);
        if (now < backoff_until) {
            if (stale) return stale;
            throw new DerivApiError(`Deriv is rate limiting market data (HTTP 429). Retry in about ${Math.max(1, Math.ceil((backoff_until - now) / 1000))} seconds.`, 'DERIV_RATE_LIMITED');
        }
    }
    if (symbols_inflight) return symbols_inflight;
    const request = (async () => {
        try {
            const symbols = await fetchActiveSymbols({ ...derivOptions(context), ...(options || {}) });
            if (db && symbols.length) {
                try {
                    await db
                        .prepare("INSERT INTO astra_cache (key, value, updated_at) VALUES ('active_symbols', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
                        .bind(JSON.stringify(symbols), Date.now())
                        .run();
                } catch {
                    // Cache write failure must not break market data.
                }
            }
            if (stale && !symbols.length) return stale;
            return symbols;
        } catch (error) {
            if (isRateLimitError(error)) {
                const delay = SYMBOLS_BACKOFF_MS;
                symbols_backoff_until = Date.now() + delay;
                if (db) {
                    try {
                        await db
                            .prepare("INSERT INTO astra_cache (key, value, updated_at) VALUES ('active_symbols_backoff', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
                            .bind(String(Date.now() + delay), Date.now())
                            .run();
                    } catch {
                        // The in-memory cooldown still applies.
                    }
                }
            }
            // Prefer older real symbols over an error card while Deriv cools down.
            if (stale) return stale;
            throw error;
        } finally {
            if (symbols_inflight === request) symbols_inflight = null;
        }
    })();
    symbols_inflight = request;
    return request;
}

const findSymbolCached = async (context, symbol) => (await fetchSymbolsCached(context)).find(item => item.symbol === symbol) || null;

const derivOptions = context => ({
    socket_factory: context.deriv_socket_factory,
    app_id: context.env?.DERIV_WS_APP_ID || DERIV_PUBLIC_APP_ID,
});

const openaiFetch = context => context.openai_fetch || fetch;
const derivFetch = context => context.deriv_fetch || fetch;

async function authenticate(context, required = true) {
    const header = context.request.headers.get('Authorization') || '';
    const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    if (!token) return required ? { error: fail('Sign in with Deriv to use ASTRA.', 401, { code: 'AUTHENTICATION_REQUIRED' }) } : { user: null };
    const verified = await verifyDerivToken(token, derivFetch(context));
    if (!verified.ok) {
        return required ? { error: fail(verified.error, verified.status || 401, { code: 'AUTHENTICATION_REQUIRED' }) } : { user: null, error: verified.error };
    }
    const wanted = context.request.headers.get('X-Astra-Account') || '';
    const account = pickDerivAccount(verified.accounts, wanted);
    if (!account) return required ? { error: fail('No Deriv account is linked to this session.', 401) } : { user: null };
    return {
        user: {
            loginid: String(account.account_id),
            account,
            accounts: verified.accounts,
            is_demo: isDemoDerivAccount(account),
            token,
        },
    };
}

const requireDb = env => {
    if (!getAstraDb(env)) {
        return fail('The Astra database is not connected. Bind a Cloudflare D1 database as ASTRA_DB (or MARKETPLACE_DB) and apply migrations/0002_astra.sql.', 503, {
            code: 'DB_NOT_CONFIGURED',
        });
    }
    return null;
};

const shapeStrategy = row => {
    if (!row) return null;
    return {
        id: row.id,
        loginid: row.loginid,
        strategy_id: row.id,
        name: row.name,
        description: row.description,
        market: row.market,
        contract_type: row.contract_type,
        entry_conditions: safeJson(row.entry_conditions_json, {}),
        exit_conditions: safeJson(row.exit_conditions_json, {}),
        barrier: row.barrier === null || row.barrier === undefined || row.barrier === '' ? null : Number.isFinite(Number(row.barrier)) ? Number(row.barrier) : row.barrier,
        stake_config: safeJson(row.stake_config_json, {}),
        recovery_rules: safeJson(row.recovery_rules_json, {}),
        risk_limits: safeJson(row.risk_limits_json, {}),
        status: row.status,
        version: row.version,
        validation_results: row.validation_json ? safeJson(row.validation_json, null) : null,
        evidence: safeJson(row.evidence_json, {}),
        created_at: Number(row.created_at),
        updated_at: Number(row.updated_at),
    };
};

const shapeBacktest = row => {
    if (!row) return null;
    return {
        id: row.id,
        loginid: row.loginid,
        strategy_id: row.strategy_id,
        symbol: row.symbol,
        contract_type: row.contract_type,
        params: safeJson(row.params_json, {}),
        data_source: safeJson(row.data_source_json, {}),
        train: safeJson(row.train_json, null),
        validation: safeJson(row.validation_json, null),
        metrics: safeJson(row.metrics_json, {}),
        verdict: row.verdict,
        verdict_reason: row.verdict_reason,
        created_at: Number(row.created_at),
    };
};

const shapeTrade = row => {
    if (!row) return null;
    return {
        id: row.id,
        contract_id: row.contract_id,
        signal_id: row.signal_id,
        strategy_id: row.strategy_id,
        symbol: row.symbol,
        contract_type: row.contract_type,
        stake: Number(row.stake),
        currency: row.currency,
        status: row.status,
        payout: row.payout === null || row.payout === undefined ? null : Number(row.payout),
        profit: row.profit === null || row.profit === undefined ? null : Number(row.profit),
        execution_mode: row.execution_mode,
        latency: safeJson(row.latency_json, {}),
        telemetry: safeJson(row.telemetry_json, {}),
        error: row.error || null,
        opened_at: row.opened_at === null || row.opened_at === undefined ? null : Number(row.opened_at),
        settled_at: row.settled_at === null || row.settled_at === undefined ? null : Number(row.settled_at),
        created_at: Number(row.created_at),
        updated_at: Number(row.updated_at),
    };
};

const shapeSignal = row => {
    if (!row) return null;
    return {
        id: row.id,
        strategy_id: row.strategy_id,
        symbol: row.symbol,
        contract_type: row.contract_type,
        prediction: row.prediction,
        duration: Number(row.duration),
        duration_unit: row.duration_unit,
        stake: Number(row.stake),
        currency: row.currency,
        evidence: safeJson(row.evidence_json, {}),
        estimated_probability: row.estimated_probability === null ? null : Number(row.estimated_probability),
        confidence: row.confidence === null ? null : Number(row.confidence),
        risk_assessment: safeJson(row.risk_json, {}),
        expires_at: Number(row.expires_at),
        status: row.status,
        created_at: Number(row.created_at),
    };
};

const startOfUtcDay = () => {
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    return date.getTime();
};

async function todayPnl(db, loginid) {
    if (!db) return { pnl: 0, trades: 0 };
    const row = await db
        .prepare("SELECT COALESCE(SUM(profit), 0) AS pnl, COUNT(*) AS trades FROM astra_trades WHERE loginid = ? AND status = 'settled' AND settled_at >= ?")
        .bind(loginid, startOfUtcDay())
        .first();
    return { pnl: Number(row?.pnl) || 0, trades: Number(row?.trades) || 0 };
}

async function logAudit(db, loginid, action, detail = {}) {
    if (!db) return;
    try {
        await db
            .prepare('INSERT INTO astra_audit_logs (id, loginid, action, detail_json, created_at) VALUES (?, ?, ?, ?, ?)')
            .bind(makeId('aud'), loginid, action, JSON.stringify(detail), now())
            .run();
    } catch {
        // The audit log must not break the trade itself.
    }
}

async function logRiskEvent(db, loginid, kind, detail = {}) {
    if (!db) return;
    try {
        await db
            .prepare('INSERT INTO astra_risk_events (id, loginid, kind, detail_json, created_at) VALUES (?, ?, ?, ?, ?)')
            .bind(makeId('risk'), loginid, kind, JSON.stringify(detail), now())
            .run();
    } catch {
        // Never hide the original risk result.
    }
}

const getTicksForSymbol = async (context, symbol, count) => {
    const info = await findSymbolCached(context, symbol);
    if (!info) throw new Error(`Deriv does not list the symbol ${symbol}.`);
    if (!info.exchange_is_open || info.is_trading_suspended) throw new Error(`${symbol} is closed or suspended on Deriv right now.`);
    const ticks = await fetchTicksHistory({ symbol, count, options: derivOptions(context) });
    if (!ticks.length) throw new Error(`Deriv returned no historical ticks for ${symbol}.`);
    return { info, ticks, pip_size: info.pip || 0.01 };
};

/** Persist a backtest and update the strategy's validation state. */
async function performBacktest(context, contextData, input = {}) {
    const { env } = context;
    const db = getAstraDb(env);
    const { user } = contextData;
    let strategy = null;
    if (input.strategy_id) {
        const row = await db.prepare('SELECT * FROM astra_strategies WHERE id = ? AND loginid = ?').bind(input.strategy_id, user.loginid).first();
        if (!row) throw new Error('Strategy not found.');
        strategy = shapeStrategy(row);
    } else {
        const checked = validateStrategy({
            name: input.name || `${input.symbol || input.market || 'Market'} ${input.contract_type || ''} study`.trim(),
            description: input.description || 'Inline strategy tested from the Astra research request with a defined entry rule, stake and risk limits.',
            market: input.market || input.symbol,
            contract_type: input.contract_type,
            barrier: input.barrier,
            entry_conditions: input.entry_conditions,
            exit_conditions: { duration_ticks: input.duration_ticks ?? input.exit_conditions?.duration_ticks ?? 1 },
            stake_config: input.stake_config,
            recovery_rules: input.recovery_rules,
            risk_limits: input.risk_limits,
        });
        if (checked.errors.length) throw new Error(checked.errors.join(' '));
        strategy = checked.strategy;
    }
    const symbol = strategy.market;
    const tick_count = Math.min(MAX_TICK_COUNT, Math.max(MIN_TICK_COUNT, Math.round(Number(input.tick_count) || 2000)));
    const { info, ticks, pip_size } = await getTicksForSymbol(context, symbol, tick_count);

    const contracts = await fetchContractsFor(symbol, derivOptions(context));
    if (contracts.length && !contracts.some(item => item.contract_type === strategy.contract_type)) {
        throw new Error(`Deriv does not offer ${strategy.contract_type} on ${symbol}.`);
    }

    let payout = null;
    let payout_source = 'provided';
    const supplied = Number(input.payout_multiplier);
    if (Number.isFinite(supplied) && supplied > 1) {
        payout = { multiplier: supplied, ask_price: 1, payout: round(supplied, 4), proposal_id: null };
        payout_source = 'supplied_multiplier';
    } else {
        const account_currency = String(user?.account?.currency || 'USD').toUpperCase();
        payout = await fetchPayoutMultiplier({
            symbol,
            contract_type: strategy.contract_type,
            barrier: strategy.barrier,
            duration: strategy.exit_conditions?.duration_ticks || 1,
            currency: account_currency,
            options: derivOptions(context),
        });
        payout_source = 'deriv_proposal';
    }

    const result = runBacktest({
        ticks,
        strategy,
        pip_size,
        payout_multiplier: payout.multiplier,
    });
    const id = makeId('bt');
    const created_at = now();
    const { epochs } = extractDigitsAndPrices(ticks, pip_size);
    const data_source = {
        provider: 'Deriv',
        symbol,
        display_name: info.display_name,
        pip_size,
        tick_count: ticks.length,
        first_epoch: epochs.find(value => value !== null) ?? null,
        last_epoch: [...epochs].reverse().find(value => value !== null) ?? null,
        payout_source,
        payout_currency: String(user?.account?.currency || 'USD').toUpperCase(),
        payout_request: payout,
        contracts_verified: contracts.length > 0,
    };
    const metrics = {
        sample_size: result.sample_size,
        payout_multiplier: result.payout_multiplier,
        baseline_win_probability: result.baseline_win_probability,
        breakeven_probability: result.breakeven_probability,
        baseline_ev_per_trade: result.baseline_ev_per_trade,
        validation: result.validation,
        train: result.train,
    };
    const params = {
        strategy_id: input.strategy_id || null,
        strategy_snapshot: strategy,
        tick_count,
        payout_multiplier: payout.multiplier,
    };
    await db
        .prepare(
            `INSERT INTO astra_backtests (id, loginid, strategy_id, symbol, contract_type, params_json, data_source_json, train_json, validation_json, metrics_json, verdict, verdict_reason, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
            id,
            user.loginid,
            input.strategy_id || null,
            symbol,
            strategy.contract_type,
            JSON.stringify(params),
            JSON.stringify(data_source),
            JSON.stringify(result.train),
            JSON.stringify(result.validation),
            JSON.stringify(metrics),
            result.verdict,
            result.verdict_reason,
            created_at
        )
        .run();

    if (input.strategy_id) {
        const existing = await db.prepare('SELECT * FROM astra_strategies WHERE id = ? AND loginid = ?').bind(input.strategy_id, user.loginid).first();
        const next_status = result.verdict === 'approved_candidate' ? 'approved' : result.verdict === 'rejected' ? 'rejected' : existing?.status === 'approved' ? 'candidate' : existing?.status || 'candidate';
        const validation = {
            backtest_id: id,
            verdict: result.verdict,
            verdict_reason: result.verdict_reason,
            tested_at: created_at,
            payout_multiplier: result.payout_multiplier,
            validation: result.validation,
            train: result.train,
        };
        await db
            .prepare('UPDATE astra_strategies SET status = ?, validation_json = ?, updated_at = ? WHERE id = ? AND loginid = ?')
            .bind(next_status, JSON.stringify(validation), now(), input.strategy_id, user.loginid)
            .run();
    }
    await logAudit(db, user.loginid, 'backtest_run', { backtest_id: id, strategy_id: input.strategy_id || null, symbol, verdict: result.verdict });
    return shapeBacktest(await db.prepare('SELECT * FROM astra_backtests WHERE id = ?').bind(id).first());
}

const accountSummary = async (db, user) => {
    const pnl = await todayPnl(db, user.loginid);
    return {
        loginid: user.loginid,
        is_demo: user.is_demo,
        account_type: user.account.account_type || (user.is_demo ? 'demo' : 'real'),
        currency: String(user.account.currency || '').toUpperCase(),
        balance: Number(user.account.balance) || 0,
        today_realized_pnl: round(pnl.pnl, 2),
        today_settled_trades: pnl.trades,
        other_accounts: (user.accounts || []).map(account => ({
            loginid: account.account_id,
            currency: account.currency,
            is_demo: isDemoDerivAccount(account),
            account_type: account.account_type,
        })),
    };
};

const performanceHistory = async (db, loginid) => {
    const strategies_result = await db.prepare('SELECT * FROM astra_strategies WHERE loginid = ? ORDER BY updated_at DESC LIMIT 30').bind(loginid).all();
    const backtests_result = await db.prepare('SELECT * FROM astra_backtests WHERE loginid = ? ORDER BY created_at DESC LIMIT 20').bind(loginid).all();
    const trades_result = await db.prepare('SELECT * FROM astra_trades WHERE loginid = ? ORDER BY created_at DESC LIMIT 30').bind(loginid).all();
    const risk_result = await db.prepare('SELECT * FROM astra_risk_events WHERE loginid = ? ORDER BY created_at DESC LIMIT 20').bind(loginid).all();
    const settled = (trades_result.results || []).map(shapeTrade).filter(trade => trade.status === 'settled');
    const wins = settled.filter(trade => (trade.profit ?? 0) > 0).length;
    const summary = {
        settled_trades: settled.length,
        wins,
        losses: settled.filter(trade => (trade.profit ?? 0) < 0).length,
        win_rate: settled.length ? round(wins / settled.length, 4) : null,
        realized_pnl: round(settled.reduce((sum, trade) => sum + (trade.profit ?? 0), 0), 2),
        today: await todayPnl(db, loginid),
    };
    return {
        strategies: (strategies_result.results || []).map(shapeStrategy),
        backtests: (backtests_result.results || []).map(shapeBacktest),
        recent_trades: (trades_result.results || []).map(shapeTrade),
        trade_summary: summary,
        recent_risk_events: (risk_result.results || []).map(row => ({
            id: row.id,
            kind: row.kind,
            detail: safeJson(row.detail_json, {}),
            created_at: Number(row.created_at),
        })),
    };
};

const bumpVersion = version => {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version || '1.0.0'));
    if (!match) return '1.0.1';
    return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
};

async function saveStrategy(db, loginid, input) {
    const checked = validateStrategy(input);
    if (checked.errors.length) return { ok: false, errors: checked.errors };
    const strategy = checked.strategy;
    const timestamp = now();
    let existing = null;
    if (strategy.strategy_id) {
        existing = await db.prepare('SELECT * FROM astra_strategies WHERE id = ? AND loginid = ?').bind(strategy.strategy_id, loginid).first();
        if (!existing) return { ok: false, errors: ['The strategy was not found for this account.'] };
    } else {
        existing = await db.prepare('SELECT * FROM astra_strategies WHERE loginid = ? AND lower(name) = lower(?) ORDER BY updated_at DESC LIMIT 1').bind(loginid, strategy.name).first();
    }
    if (existing) {
        const version = bumpVersion(existing.version);
        await db
            .prepare(
                `UPDATE astra_strategies SET name = ?, description = ?, market = ?, contract_type = ?, entry_conditions_json = ?, exit_conditions_json = ?,
                    barrier = ?, stake_config_json = ?, recovery_rules_json = ?, risk_limits_json = ?, evidence_json = ?,
                    status = 'candidate', version = ?, validation_json = NULL, updated_at = ? WHERE id = ? AND loginid = ?`
            )
            .bind(
                strategy.name,
                strategy.description,
                strategy.market,
                strategy.contract_type,
                JSON.stringify(strategy.entry_conditions),
                JSON.stringify(strategy.exit_conditions),
                strategy.barrier === null ? null : String(strategy.barrier),
                JSON.stringify(strategy.stake_config),
                JSON.stringify(strategy.recovery_rules),
                JSON.stringify(strategy.risk_limits),
                JSON.stringify(strategy.evidence),
                version,
                timestamp,
                existing.id,
                loginid
            )
            .run();
        const row = await db.prepare('SELECT * FROM astra_strategies WHERE id = ?').bind(existing.id).first();
        await db
            .prepare('INSERT INTO astra_strategy_versions (id, strategy_id, loginid, version, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .bind(makeId('ver'), existing.id, loginid, version, JSON.stringify(shapeStrategy(row)), timestamp)
            .run();
        await logAudit(db, loginid, 'strategy_updated', { strategy_id: existing.id, version });
        return { ok: true, strategy: shapeStrategy(row) };
    }
    const id = makeId('str');
    await db
        .prepare(
            `INSERT INTO astra_strategies (id, loginid, name, description, market, contract_type, entry_conditions_json, exit_conditions_json, barrier,
                stake_config_json, recovery_rules_json, risk_limits_json, status, version, validation_json, evidence_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', ?, NULL, ?, ?, ?)`
        )
        .bind(
            id,
            loginid,
            strategy.name,
            strategy.description,
            strategy.market,
            strategy.contract_type,
            JSON.stringify(strategy.entry_conditions),
            JSON.stringify(strategy.exit_conditions),
            strategy.barrier === null ? null : String(strategy.barrier),
            JSON.stringify(strategy.stake_config),
            JSON.stringify(strategy.recovery_rules),
            JSON.stringify(strategy.risk_limits),
            strategy.version,
            JSON.stringify(strategy.evidence),
            timestamp,
            timestamp
        )
        .run();
    const row = await db.prepare('SELECT * FROM astra_strategies WHERE id = ?').bind(id).first();
    await db
        .prepare('INSERT INTO astra_strategy_versions (id, strategy_id, loginid, version, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(makeId('ver'), id, loginid, strategy.version, JSON.stringify(shapeStrategy(row)), timestamp)
        .run();
    await logAudit(db, loginid, 'strategy_created', { strategy_id: id, version: strategy.version });
    return { ok: true, strategy: shapeStrategy(row) };
}

/** Execute one AI tool call. Every result is real data or a real database row. */
async function executeTool(name, raw_args, context, user) {
    const db = getAstraDb(context.env);
    let args = {};
    try {
        args = typeof raw_args === 'string' ? JSON.parse(raw_args || '{}') : raw_args || {};
    } catch {
        return { ok: false, error: 'The tool arguments were not valid JSON.' };
    }
    try {
        switch (name) {
            case 'get_deriv_symbols': {
                const symbols = await fetchSymbolsCached(context);
                const query = cleanText(args.query, 60).toLowerCase();
                const limit = Math.min(200, Math.max(1, Math.round(Number(args.limit) || 80)));
                const filtered = query
                    ? symbols.filter(item => `${item.symbol} ${item.display_name} ${item.market} ${item.submarket}`.toLowerCase().includes(query))
                    : symbols;
                return { ok: true, total: symbols.length, symbols: filtered.slice(0, limit).map(item => ({ ...item })) };
            }
            case 'get_contracts_for': {
                const symbol = cleanText(args.symbol, 24).toUpperCase();
                if (!symbol) return { ok: false, error: 'A symbol is required.' };
                const info = await findSymbolCached(context, symbol);
                if (!info) return { ok: false, error: `Deriv does not list ${symbol}.` };
                const contracts = await fetchContractsFor(symbol, derivOptions(context));
                return { ok: true, symbol, display_name: info.display_name, open: info.exchange_is_open, contracts };
            }
            case 'get_market_study': {
                const symbol = cleanText(args.symbol, 24).toUpperCase();
                if (!symbol) return { ok: false, error: 'A symbol is required.' };
                const count = Math.min(MAX_TICK_COUNT, Math.max(MIN_TICK_COUNT, Math.round(Number(args.count) || 1000)));
                const { info, ticks, pip_size } = await getTicksForSymbol(context, symbol, count);
                const contract_type = args.contract_type ? String(args.contract_type).toUpperCase() : undefined;
                if (contract_type && !CONTRACT_TYPES.includes(contract_type)) return { ok: false, error: `Unsupported contract type ${contract_type}.` };
                const study = marketStudy({ ticks, pip_size: args.pip_size || pip_size, contract_type, barrier: args.barrier });
                return { ok: true, symbol, display_name: info.display_name, pip_size, data_source: 'Deriv ticks_history', ...study };
            }
            case 'get_account_summary': {
                return { ok: true, account: await accountSummary(db, user) };
            }
            case 'get_performance_history': {
                return { ok: true, ...(await performanceHistory(db, user.loginid)) };
            }
            case 'save_strategy': {
                const saved = await saveStrategy(db, user.loginid, args);
                if (!saved.ok) return { ok: false, errors: saved.errors, error: saved.errors[0] };
                return { ok: true, strategy: saved.strategy, note: 'Saved as candidate until a backtest approves it.' };
            }
            case 'run_backtest': {
                const backtest = await performBacktest(context, { user }, args);
                return {
                    ok: true,
                    backtest,
                    note: 'Verdict comes from the unseen validation window. Historical results do not guarantee future results.',
                };
            }
            case 'compare_strategies': {
                const ids = Array.isArray(args.strategy_ids) ? args.strategy_ids.map(id => cleanText(String(id), 80)).filter(Boolean).slice(0, 10) : [];
                if (!ids.length) return { ok: false, error: 'Provide at least one strategy id.' };
                const comparison = [];
                for (const id of ids) {
                    const row = await db.prepare('SELECT * FROM astra_strategies WHERE id = ? AND loginid = ?').bind(id, user.loginid).first();
                    if (!row) {
                        comparison.push({ strategy_id: id, error: 'Not found for this account.' });
                        continue;
                    }
                    const latest = await db.prepare('SELECT * FROM astra_backtests WHERE strategy_id = ? AND loginid = ? ORDER BY created_at DESC LIMIT 1').bind(id, user.loginid).first();
                    comparison.push({ strategy: shapeStrategy(row), latest_backtest: shapeBacktest(latest) });
                }
                return { ok: true, comparison };
            }
            case 'propose_signal': {
                const strategy_id = cleanText(args.strategy_id, 80);
                if (!strategy_id) return { ok: false, error: 'strategy_id is required.' };
                const strategy_row = await db.prepare('SELECT * FROM astra_strategies WHERE id = ? AND loginid = ?').bind(strategy_id, user.loginid).first();
                if (!strategy_row) return { ok: false, error: 'Strategy not found for this account.' };
                const strategy = shapeStrategy(strategy_row);
                if (strategy.status !== 'approved') {
                    return { ok: false, error: 'Only a strategy approved by a backtest can produce a trading signal. Run run_backtest first.' };
                }
                const symbol = cleanText(args.symbol || strategy.market, 24).toUpperCase();
                const contract_type = cleanText(args.contract_type || strategy.contract_type, 24).toUpperCase();
                if (!CONTRACT_TYPES.includes(contract_type)) return { ok: false, error: 'Unsupported contract type.' };
                if (symbol !== strategy.market || contract_type !== strategy.contract_type) {
                    return { ok: false, error: 'The signal must use the same market and contract type as the approved strategy.' };
                }
                if (BARRIER_CONTRACTS.includes(contract_type)) {
                    const barrier = Number(args.prediction ?? strategy.barrier);
                    if (!Number.isInteger(barrier) || barrier < 0 || barrier > 9) return { ok: false, error: 'A whole-number prediction from 0 to 9 is required.' };
                }
                const stake = Number(args.stake ?? strategy.stake_config.initial_stake);
                const max_stake = Number(strategy.stake_config.max_stake);
                if (!(stake > 0) || stake > max_stake) return { ok: false, error: `Stake must be greater than 0 and no more than the strategy maximum (${max_stake}).` };
                const duration = Math.min(20, Math.max(1, Math.round(Number(args.duration ?? strategy.exit_conditions.duration_ticks ?? 1))));
                const expires_in_seconds = Math.min(60, Math.max(5, Math.round(Number(args.expires_in_seconds) || 30)));
                const id = makeId('sig');
                const created_at = now();
                const expires_at = created_at + expires_in_seconds * 1000;
                const account_currency = String(user.account.currency || '').toUpperCase();
                await db
                    .prepare(
                        `INSERT INTO astra_signals (id, loginid, strategy_id, symbol, contract_type, prediction, duration, duration_unit, stake, currency, evidence_json,
                            estimated_probability, confidence, risk_json, expires_at, status, created_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, 't', ?, ?, ?, ?, ?, ?, ?, 'pending_execution', ?)`
                    )
                    .bind(
                        id,
                        user.loginid,
                        strategy_id,
                        symbol,
                        contract_type,
                        args.prediction !== undefined && args.prediction !== null ? String(args.prediction) : strategy.barrier !== null ? String(strategy.barrier) : null,
                        duration,
                        stake,
                        account_currency,
                        JSON.stringify({
                            evidence: cleanText(args.evidence, 2000),
                            entry_conditions: args.entry_conditions || strategy.entry_conditions,
                        }),
                        Number.isFinite(Number(args.estimated_probability)) ? Number(args.estimated_probability) : null,
                        Number.isFinite(Number(args.confidence)) ? Number(args.confidence) : null,
                        JSON.stringify({ risk_assessment: cleanText(args.risk_assessment, 2000) }),
                        expires_at,
                        created_at
                    )
                    .run();
                const row = await db.prepare('SELECT * FROM astra_signals WHERE id = ?').bind(id).first();
                await logAudit(db, user.loginid, 'signal_generated', { signal_id: id, strategy_id });
                return { ok: true, signal: shapeSignal(row), note: 'This is a recommendation. No purchase was sent.' };
            }
            default:
                return { ok: false, error: `Unknown tool ${name}.` };
        }
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : 'The tool failed.' };
    }
}

async function handleChat(context, user) {
    const { env } = context;
    const db = getAstraDb(env);
    const { body, error } = await readJson(context.request);
    if (error) return fail(error);
    const message = cleanText(body.message, MAX_MESSAGE_CHARS);
    if (!message) return fail('Write a message for Astra first.');
    const provider_info = getProviderInfo(env);
    if (!hasAiProviderKey(env)) {
        return fail(`${provider_info.key_name} is not set on the server. ASTRA cannot call ${provider_info.provider} until the key is added.`, 503, {
            code: 'AUTHENTICATION_REQUIRED',
            model: provider_info.model,
            provider: provider_info.provider_id,
        });
    }
    let conversation = null;
    let conversation_id = cleanText(body.conversation_id, 80) || null;
    if (conversation_id) {
        conversation = await db.prepare('SELECT * FROM astra_conversations WHERE id = ? AND loginid = ?').bind(conversation_id, user.loginid).first();
        if (!conversation) return fail('Conversation not found.', 404);
    }
    const timestamp = now();
    if (!conversation) {
        conversation_id = makeId('conv');
        await db
            .prepare('INSERT INTO astra_conversations (id, loginid, title, previous_response_id, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)')
            .bind(conversation_id, user.loginid, message.slice(0, 80), timestamp, timestamp)
            .run();
        conversation = { id: conversation_id, loginid: user.loginid, title: message.slice(0, 80), previous_response_id: null };
    }

    let history = [];
    if (!conversation.previous_response_id) {
        const previous = await db
            .prepare('SELECT role, content FROM astra_messages WHERE conversation_id = ? AND loginid = ? ORDER BY created_at DESC LIMIT 20')
            .bind(conversation_id, user.loginid)
            .all();
        history = (previous.results || [])
            .reverse()
            .map(item => ({ role: item.role === 'assistant' ? 'assistant' : 'user', content: String(item.content || '') }))
            .filter(item => item.content);
    }
    await db
        .prepare('INSERT INTO astra_messages (id, conversation_id, loginid, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(makeId('msg'), conversation_id, user.loginid, 'user', message, timestamp)
        .run();

    let previous_response_id = conversation.previous_response_id || null;
    let input = previous_response_id ? [{ role: 'user', content: message }] : [...history, { role: 'user', content: message }];
    const tool_trace = [];
    let total_input = 0;
    let total_output = 0;
    let total_cached = 0;
    let total_cost = 0;
    let returned_model = null;
    let final_text = '';
    let response_id = null;
    let requested_model = getAstraModel(env);

    try {
        if (provider_info.provider_id !== 'openai') {
            // OpenAI-compatible providers (OpenRouter, Google Gemini AI Studio).
            // The reply is stored with the real provider and model id.
            const result = await runCompatibleChat(
                env,
                {
                    instructions: SYSTEM_PROMPT,
                    history: previous_response_id ? [] : history,
                    message,
                    tools: TOOLS,
                    max_rounds: MAX_CHAT_ROUNDS,
                    execute_tool: (name, args) => executeTool(name, args, context, user),
                },
                { fetchImpl: openaiFetch(context) }
            );
            requested_model = result.requested_model;
            returned_model = result.returned_model;
            response_id = result.response_id;
            previous_response_id = null;
            total_input = result.usage.input_tokens;
            total_output = result.usage.output_tokens;
            total_cached = result.usage.cached_tokens;
            total_cost = result.cost_usd;
            final_text = result.text;
            tool_trace.push(...result.tool_trace);
            await db
                .prepare(
                    `INSERT INTO astra_ai_usage (id, loginid, model, endpoint, input_tokens, output_tokens, cached_tokens, cost_usd, response_id, conversation_id, created_at)
                     VALUES (?, ?, ?, 'chat_completions', ?, ?, ?, ?, ?, ?, ?)`
                )
                .bind(
                    makeId('use'),
                    user.loginid,
                    returned_model,
                    result.usage.input_tokens,
                    result.usage.output_tokens,
                    result.usage.cached_tokens,
                    result.cost_usd,
                    response_id,
                    conversation_id,
                    now()
                )
                .run();
        } else {
        for (let round = 0; round < MAX_CHAT_ROUNDS; round += 1) {
            const response = await createResponse(
                env,
                {
                    instructions: SYSTEM_PROMPT,
                    input,
                    tools: TOOLS,
                    tool_choice: 'auto',
                    store: true,
                    max_output_tokens: 6000,
                    ...(previous_response_id ? { previous_response_id } : {}),
                },
                { fetchImpl: openaiFetch(context) }
            );
            requested_model = getAstraModel(env);
            returned_model = response.returned_model;
            response_id = response.response_id;
            total_input += response.usage.input_tokens;
            total_output += response.usage.output_tokens;
            total_cached += response.usage.cached_tokens;
            total_cost += response.cost_usd;
            await db
                .prepare(
                    `INSERT INTO astra_ai_usage (id, loginid, model, endpoint, input_tokens, output_tokens, cached_tokens, cost_usd, response_id, conversation_id, created_at)
                     VALUES (?, ?, ?, 'responses', ?, ?, ?, ?, ?, ?, ?)`
                )
                .bind(
                    makeId('use'),
                    user.loginid,
                    returned_model,
                    response.usage.input_tokens,
                    response.usage.output_tokens,
                    response.usage.cached_tokens,
                    response.cost_usd,
                    response.response_id,
                    conversation_id,
                    now()
                )
                .run();
            previous_response_id = response.response_id;
            const calls = extractFunctionCalls(response.data);
            const text = extractOutputText(response.data);
            if (!calls.length) {
                final_text = text;
                break;
            }
            const outputs = [];
            for (const call of calls) {
                const result = await executeTool(call.name, call.arguments, context, user);
                let parsed_args = {};
                try {
                    parsed_args = JSON.parse(call.arguments || '{}');
                } catch {
                    parsed_args = {};
                }
                tool_trace.push({ name: call.name, arguments: parsed_args, ok: Boolean(result?.ok), result_summary: result?.ok ? result : { ok: false, error: result?.error || 'Tool failed.' } });
                outputs.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(result) });
            }
            input = outputs;
            final_text = text || 'Astra used its tools and completed the analysis.';
        }
        }
        if (!final_text) final_text = 'Astra reached the tool-call limit for this message. Ask a narrower follow-up question.';
    } catch (error) {
        const status = error instanceof OpenAIError
            ? error.code === 'AUTHENTICATION_REQUIRED'
                ? 503
                : error.code === 'MODEL_UNAVAILABLE'
                  ? 404
                  : error.status === 401 || error.status === 403
                    ? 401
                    : 502
            : 502;
        const code = error instanceof OpenAIError ? error.code : 'OPENAI_ERROR';
        return fail(error instanceof Error ? error.message : `${provider_info.provider} request failed.`, status, {
            code,
            model: requested_model,
            returned_model,
            provider: provider_info.provider_id,
            provider_label: provider_info.provider,
            conversation_id,
            tool_trace,
        });
    }

    const usage = { input_tokens: total_input, output_tokens: total_output, cached_tokens: total_cached };
    const assistant_id = makeId('msg');
    const assistant_at = now();
    await db
        .prepare(
            `INSERT INTO astra_messages (id, conversation_id, loginid, role, content, model, tokens_in, tokens_out, cost_usd, tool_trace_json, created_at)
             VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(assistant_id, conversation_id, user.loginid, final_text, returned_model, total_input, total_output, total_cost, JSON.stringify(tool_trace.map(item => ({ name: item.name, arguments: item.arguments, ok: item.ok }))), assistant_at)
        .run();
    await db
        .prepare('UPDATE astra_conversations SET previous_response_id = ?, updated_at = ? WHERE id = ? AND loginid = ?')
        .bind(previous_response_id, assistant_at, conversation_id, user.loginid)
        .run();
    await logAudit(db, user.loginid, 'ai_chat', {
        conversation_id,
        model: returned_model,
        provider: provider_info.provider_id,
        tool_calls: tool_trace.length,
    });
    return json({
        conversation_id,
        provider: provider_info.provider_id,
        provider_label: provider_info.provider,
        api: provider_info.api,
        message: {
            id: assistant_id,
            role: 'assistant',
            content: final_text,
            model: returned_model,
            provider: provider_info.provider_id,
            provider_label: provider_info.provider,
            model_name: provider_info.provider_id === 'openai' ? modelDisplayName(returned_model || '') : `${provider_info.provider} · ${returned_model}`,
            usage,
            cost_usd: Math.round(total_cost * 1_000_000) / 1_000_000,
            tool_trace,
            created_at: assistant_at,
        },
        response_id,
    });
}

async function handleStatus(context) {
    const { env } = context;
    const model_check = await checkAiProvider(env, { fetchImpl: openaiFetch(context) });
    const provider_info = getProviderInfo(env);
    let deriv = { status: 'AUTHENTICATION_REQUIRED', error: 'Sign in with Deriv to connect the account.', account: null };
    let user = null;
    const auth = await authenticate(context, false);
    if (auth.error && auth.error instanceof Response) {
        deriv = { status: auth.error.status === 503 ? 'ERROR' : 'AUTHENTICATION_REQUIRED', error: auth.error ? 'Deriv authentication is required.' : '', account: null };
    } else if (auth.error) {
        deriv = { status: 'AUTHENTICATION_REQUIRED', error: auth.error, account: null };
    } else if (auth.user) {
        user = auth.user;
        deriv = {
            status: 'CONNECTED',
            error: null,
            account: {
                loginid: user.loginid,
                currency: String(user.account.currency || '').toUpperCase(),
                balance: Number(user.account.balance) || 0,
                is_demo: user.is_demo,
                account_type: user.account.account_type || (user.is_demo ? 'demo' : 'real'),
                accounts: user.accounts.map(account => ({
                    loginid: account.account_id,
                    currency: String(account.currency || '').toUpperCase(),
                    balance: Number(account.balance) || 0,
                    is_demo: isDemoDerivAccount(account),
                    account_type: account.account_type || (isDemoDerivAccount(account) ? 'demo' : 'real'),
                })),
            },
        };
    }

    let market_data = { status: 'UNKNOWN', error: null, symbol_count: 0 };
    try {
        const symbols = await fetchSymbolsCached(context);
        market_data = { status: symbols.length ? 'CONNECTED' : 'ERROR', error: symbols.length ? null : 'Deriv returned no active symbols.', symbol_count: symbols.length };
    } catch (error) {
        market_data = { status: 'ERROR', error: error instanceof Error ? error.message : 'Market data is unavailable.', symbol_count: 0 };
    }

    let database = { status: 'DISCONNECTED', error: null };
    let usage = null;
    let last_successful = null;
    const db = getAstraDb(env);
    if (db) await ensureAstraSchema(db);

    // Optional real Responses API probe (?probe=1). The result is cached in D1
    // so repeated status checks do not spend credits. No auth is required for
    // the probe, so it is opt-in and rate limited by the cache.
    let ai_probe = null;
    const params = new URL(context.request.url).searchParams;
    const probe_requested = params.get('probe') === '1';
    const PROBE_CACHE_MS = 10 * 60 * 1000;
    if (db) {
        const cached_probe = await readCacheRow(db, 'ai_probe');
        if (cached_probe) {
            try {
                const parsed_probe = JSON.parse(cached_probe.value || 'null');
                if (parsed_probe && Date.now() - Number(parsed_probe.probed_at || 0) < PROBE_CACHE_MS) ai_probe = parsed_probe;
            } catch {
                // Ignore a corrupted cache row.
            }
        }
    }
    if (probe_requested && (!ai_probe || params.get('fresh') === '1')) {
        try {
            ai_probe = await probeAstraModel(env, { fetchImpl: openaiFetch(context) });
            if (db) {
                try {
                    await db
                        .prepare("INSERT INTO astra_cache (key, value, updated_at) VALUES ('ai_probe', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
                        .bind(JSON.stringify(ai_probe), Date.now())
                        .run();
                } catch {
                    // A cache write failure must not hide the probe result.
                }
            }
        } catch (probe_error) {
            ai_probe = {
                status: 'FAILED',
                model: { configured_id: model_check.configured_model_id, returned_ids: [] },
                checks: {},
                errors: [{ error: probe_error instanceof Error ? probe_error.message : 'The AI probe failed.', error_code: 'PROBE_FAILED', http_status: null }],
                credits_error: false,
                cost_usd: 0,
                duration_ms: 0,
                probed_at: Date.now(),
            };
        }
    }
    if (!db) {
        database = { status: 'DISCONNECTED', error: 'Bind a D1 database as ASTRA_DB (or MARKETPLACE_DB) and apply migrations/0002_astra.sql.' };
    } else if (!user) {
        database = { status: 'CONNECTED', error: null };
    } else {
        try {
            const totals = await db
                .prepare('SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens, COALESCE(SUM(cached_tokens), 0) AS cached_tokens, COALESCE(SUM(cost_usd), 0) AS cost_usd FROM astra_ai_usage WHERE loginid = ?')
                .bind(user.loginid)
                .first();
            const last = await db
                .prepare('SELECT model, created_at FROM astra_ai_usage WHERE loginid = ? ORDER BY created_at DESC LIMIT 1')
                .bind(user.loginid)
                .first();
            database = { status: 'CONNECTED', error: null };
            usage = {
                requests: Number(totals?.requests) || 0,
                input_tokens: Number(totals?.input_tokens) || 0,
                output_tokens: Number(totals?.output_tokens) || 0,
                cached_tokens: Number(totals?.cached_tokens) || 0,
                estimated_cost_usd: round(Number(totals?.cost_usd) || 0, 6) || 0,
                pricing_note: 'Estimated at $8/M input, $0.40/M cached input and $40/M output tokens for gpt-6.3-astra.',
            };
            last_successful = last ? { model: last.model, at: Number(last.created_at) } : null;
        } catch (error) {
            const message = error instanceof Error ? error.message : '';
            database = {
                status: 'ERROR',
                error: /no such table/i.test(message) ? 'Apply migrations/0002_astra.sql to ASTRA_DB.' : message || 'The Astra database query failed.',
            };
        }
    }

    const execution_ready = deriv.status === 'CONNECTED' && market_data.status === 'CONNECTED' && database.status === 'CONNECTED' && model_check.status === 'CONNECTED';
    return json({
        provider: provider_info.provider,
        provider_id: provider_info.provider_id,
        api: provider_info.api,
        provider_model: provider_info.model,
        model: {
            configured_id: model_check.configured_model_id,
            name: model_check.model_name,
            returned_id: model_check.returned_model_id,
            status: model_check.status,
            http_status: model_check.http_status ?? null,
            error: model_check.error || null,
            error_code: model_check.error_code || null,
        },
        openai: {
            status: model_check.status,
            error: model_check.error || null,
        },
        deriv,
        market_data,
        database,
        execution: {
            status: execution_ready ? 'READY' : 'NOT_READY',
            engine: 'Browser real-time execution engine (shared Deriv WebSocket)',
            note: execution_ready ? null : 'ASTRA needs OpenAI, Deriv, market data and the Astra database to be connected before automated trading.',
        },
        ai_probe,
        last_successful_ai_request: last_successful,
        usage,
        server_time: now(),
    });
}

async function handleAuthorize(context, user) {
    const { body, error } = await readJson(context.request);
    if (error) return fail(error);
    const db = getAstraDb(context.env);
    const checks = [];
    const deny = async (code, message, extra = {}) => {
        checks.push({ code, ok: false, message });
        if (db) await logRiskEvent(db, user.loginid, 'purchase_blocked', { code, message, ...extra });
        return fail(message, 422, { code, authorized: false, checks });
    };
    checks.push({ code: 'DERIV_AUTH', ok: true, message: `Verified Deriv account ${user.loginid}.` });

    const account_id = cleanText(body.account_id, 40) || user.loginid;
    const account = (user.accounts || []).find(item => String(item.account_id) === account_id);
    if (!account) return deny('ACCOUNT_MISMATCH', 'The selected account is not part of this verified Deriv session.');
    checks.push({ code: 'ACCOUNT_MATCH', ok: true, message: 'Selected account matches the verified Deriv session.' });

    const requested_currency = cleanText(body.currency, 10).toUpperCase();
    const account_currency = cleanText(account.currency, 10).toUpperCase();
    if (!requested_currency || requested_currency !== account_currency) {
        return deny('CURRENCY_MISMATCH', `Stake currency ${requested_currency || '(empty)'} does not match the Deriv account currency ${account_currency}.`);
    }
    checks.push({ code: 'CURRENCY', ok: true, message: `Stake currency matches the account currency ${account_currency}.` });

    const is_demo = isDemoDerivAccount(account);
    if (!is_demo && body.real_authorized !== true) {
        return deny('REAL_AUTHORIZATION_REQUIRED', 'Real-account trading needs explicit real-account authorization. Use demo trading or confirm real trading first.');
    }
    checks.push({ code: 'ACCOUNT_MODE', ok: true, message: is_demo ? 'Demo account.' : 'Real account with explicit authorization.' });

    const symbol = cleanText(body.symbol, 24).toUpperCase();
    const contract_type = cleanText(body.contract_type, 24).toUpperCase();
    if (!CONTRACT_TYPES.includes(contract_type)) return deny('CONTRACT_TYPE', `The contract type ${contract_type || '(empty)'} is not supported by ASTRA.`);
    if (!symbol) return deny('MARKET', 'A market symbol is required.');

    let symbol_info;
    try {
        symbol_info = await findSymbolCached(context, symbol);
    } catch (symbol_error) {
        return deny('MARKET_DATA', symbol_error instanceof Error ? symbol_error.message : 'Deriv market data is unavailable.');
    }
    if (!symbol_info) return deny('MARKET', `Deriv does not list the market ${symbol}.`);
    if (!symbol_info.exchange_is_open || symbol_info.is_trading_suspended) return deny('MARKET_CLOSED', `${symbol} is not open for trading.`);
    checks.push({ code: 'MARKET', ok: true, message: `${symbol_info.display_name || symbol} is open on Deriv.` });

    try {
        const contracts = await fetchContractsFor(symbol, derivOptions(context));
        if (contracts.length && !contracts.some(item => item.contract_type === contract_type)) {
            return deny('CONTRACT_UNAVAILABLE', `Deriv does not offer ${contract_type} on ${symbol} right now.`);
        }
        checks.push({ code: 'CONTRACT', ok: true, message: `${contract_type} is offered on ${symbol}.` });
    } catch (contract_error) {
        return deny('CONTRACT_CHECK_FAILED', contract_error instanceof Error ? contract_error.message : 'Contract availability could not be checked.');
    }
    if (BARRIER_CONTRACTS.includes(contract_type)) {
        const barrier = Number(body.barrier ?? body.prediction);
        if (!Number.isInteger(barrier) || barrier < 0 || barrier > 9) return deny('BARRIER', 'A whole-number barrier or prediction from 0 to 9 is required.');
    }

    const stake = Number(body.stake);
    const max_stake = Number(body.max_stake);
    const hard_max = Number(context.env.ASTRA_HARD_MAX_STAKE) > 0 ? Number(context.env.ASTRA_HARD_MAX_STAKE) : HARD_MAX_STAKE_DEFAULT;
    if (!(stake > 0) || !Number.isFinite(stake)) return deny('STAKE', 'The stake must be a positive number.');
    if (!(max_stake > 0) || stake > max_stake) return deny('MAX_STAKE', 'The stake is above the configured maximum stake.');
    if (stake > hard_max) return deny('HARD_STAKE_LIMIT', `The stake is above the server safety limit of ${hard_max} ${account_currency}.`);
    checks.push({ code: 'STAKE', ok: true, message: `Stake ${stake} ${account_currency} is within the configured and server limits.` });

    const expires_at = Number(body.expires_at);
    const time_now = now();
    if (!Number.isFinite(expires_at) || expires_at <= time_now) return deny('STALE_SIGNAL', 'The trading signal expired before the purchase. A fresh signal is required.');
    if (expires_at - time_now > 15000) return deny('SIGNAL_EXPIRY', 'The signal expiry is too far in the future.');
    checks.push({ code: 'SIGNAL_FRESHNESS', ok: true, message: 'The signal is fresh.' });

    const balance = Number(account.balance) || 0;
    if (balance < stake) return deny('INSUFFICIENT_BALANCE', `Available balance ${balance} ${account_currency} is less than the stake ${stake} ${account_currency}.`);
    const open_positions = Math.max(0, Math.round(Number(body.open_positions) || 0));
    const max_open = Math.max(1, Math.min(10, Math.round(Number(body.max_open_contracts) || 1)));
    if (open_positions >= max_open) return deny('MAX_OPEN_CONTRACTS', `The maximum of ${max_open} open contracts is already reached.`);
    const open_exposure = Math.max(0, Number(body.open_exposure) || 0);
    if (open_exposure + stake > balance) return deny('MAX_EXPOSURE', 'Open exposure plus this stake is above the available balance.');
    checks.push({ code: 'BALANCE_AND_EXPOSURE', ok: true, message: 'Balance and exposure allow this trade.' });

    const daily_loss_limit = Math.max(0, Number(body.daily_loss_limit) || 0);
    let daily_pnl = Number(body.daily_pnl) || 0;
    try {
        daily_pnl = await todayPnl(db, user.loginid).then(result => result.pnl);
    } catch {
        // The client supplied value is still checked if the database is unavailable.
    }
    if (daily_loss_limit > 0 && daily_pnl <= -daily_loss_limit) {
        return deny('MAX_DAILY_LOSS', `Today's realised loss (${daily_pnl} ${account_currency}) reached the maximum daily loss.`);
    }
    const session_pnl = Number(body.session_pnl) || 0;
    const stop_loss = Math.max(0, Number(body.stop_loss) || 0);
    const take_profit = Math.max(0, Number(body.take_profit) || 0);
    if (stop_loss > 0 && session_pnl <= -stop_loss) return deny('STOP_LOSS', 'The session stop loss was reached.');
    if (take_profit > 0 && session_pnl >= take_profit) return deny('TAKE_PROFIT', 'The session take profit was reached.');
    checks.push({ code: 'RISK_LIMITS', ok: true, message: 'Daily, stop-loss and take-profit limits allow this trade.' });

    const mode = ['standard', 'fast', 'super'].includes(body.execution_mode) ? body.execution_mode : 'standard';
    if (db) {
        await logAudit(db, user.loginid, 'purchase_authorized', {
            symbol,
            contract_type,
            stake,
            currency: account_currency,
            execution_mode: mode,
            strategy_id: body.strategy_id || null,
            is_demo,
        });
    }
    return json({
        authorized: true,
        checks,
        account: { loginid: user.loginid, currency: account_currency, balance, is_demo },
        signal_id: body.signal_id || null,
        checked_at: time_now,
        execution_mode: mode,
    });
}

async function handleTrades(context, user, method) {
    const db = getAstraDb(context.env);
    if (method === 'GET') {
        const limit = Math.min(200, Math.max(1, Math.round(Number(new URL(context.request.url).searchParams.get('limit')) || 50)));
        const result = await db.prepare('SELECT * FROM astra_trades WHERE loginid = ? ORDER BY created_at DESC LIMIT ?').bind(user.loginid, limit).all();
        const trades = (result.results || []).map(shapeTrade);
        const today = await todayPnl(db, user.loginid);
        const summary = {
            total: trades.length,
            settled: trades.filter(trade => trade.status === 'settled').length,
            open: trades.filter(trade => trade.status === 'open').length,
            wins: trades.filter(trade => trade.status === 'settled' && (trade.profit ?? 0) > 0).length,
            losses: trades.filter(trade => trade.status === 'settled' && (trade.profit ?? 0) < 0).length,
            realized_pnl: round(trades.filter(trade => trade.status === 'settled').reduce((sum, trade) => sum + (trade.profit ?? 0), 0), 2),
            today_realized_pnl: round(today.pnl, 2),
            today_settled_trades: today.trades,
            currency: String(user.account.currency || '').toUpperCase(),
        };
        return json({ trades, summary, account_currency: summary.currency });
    }
    if (method !== 'POST') return fail('Method not allowed.', 405);
    const { body, error } = await readJson(context.request);
    if (error) return fail(error);
    const contract_id = cleanText(String(body.contract_id ?? ''), 40);
    if (!contract_id || !/^[0-9]+$/.test(contract_id)) return fail('A numeric Deriv contract_id is required.');
    const status = body.status === 'settled' ? 'settled' : body.status === 'open' ? 'open' : null;
    if (!status) return fail('status must be open or settled.');
    const existing = await db.prepare('SELECT * FROM astra_trades WHERE loginid = ? AND contract_id = ?').bind(user.loginid, contract_id).first();
    if (existing) {
        if (existing.status === 'settled') {
            return fail('This trade is already settled. Recorded results cannot be changed.', 409, { code: 'SETTLED_TRADE_IMMUTABLE', trade: shapeTrade(existing) });
        }
        const immutable_fields = ['symbol', 'contract_type', 'stake', 'currency'];
        for (const field of immutable_fields) {
            if (body[field] !== undefined && String(body[field]) !== String(existing[field])) {
                return fail(`The ${field} of an open trade cannot be changed.`, 409, { code: 'TRADE_FIELD_IMMUTABLE' });
            }
        }
        const timestamp = now();
        if (status === 'open') {
            const latency_json = body.latency && typeof body.latency === 'object' ? JSON.stringify(body.latency) : existing.latency_json;
            const telemetry_json = body.telemetry && typeof body.telemetry === 'object' ? JSON.stringify(body.telemetry) : existing.telemetry_json;
            await db
                .prepare('UPDATE astra_trades SET latency_json = ?, telemetry_json = ?, error = ?, updated_at = ? WHERE id = ? AND loginid = ?')
                .bind(latency_json, telemetry_json, cleanText(body.error, 500) || existing.error, timestamp, existing.id, user.loginid)
                .run();
        } else {
            const profit = Number(body.profit);
            const payout = Number(body.payout);
            if (!Number.isFinite(profit)) return fail('A numeric profit or loss is required to settle a trade.');
            if (!Number.isFinite(payout) || payout < 0) return fail('A numeric payout is required to settle a trade.');
            const latency_json = body.latency && typeof body.latency === 'object' ? JSON.stringify(body.latency) : existing.latency_json;
            const telemetry_json = body.telemetry && typeof body.telemetry === 'object' ? JSON.stringify(body.telemetry) : existing.telemetry_json;
            await db
                .prepare("UPDATE astra_trades SET status = 'settled', profit = ?, payout = ?, latency_json = ?, telemetry_json = ?, settled_at = ?, updated_at = ? WHERE id = ? AND loginid = ? AND status = 'open'")
                .bind(profit, payout, latency_json, telemetry_json, timestamp, timestamp, existing.id, user.loginid)
                .run();
            await logAudit(db, user.loginid, 'trade_settled', { contract_id, profit, payout });
        }
        return json({ trade: shapeTrade(await db.prepare('SELECT * FROM astra_trades WHERE id = ?').bind(existing.id).first()), idempotent: false });
    }
    const stake = Number(body.stake);
    const symbol = cleanText(body.symbol, 24).toUpperCase();
    const contract_type = cleanText(body.contract_type, 24).toUpperCase();
    const currency = cleanText(body.currency, 10).toUpperCase();
    if (!(stake > 0)) return fail('A positive stake is required.');
    if (!symbol) return fail('symbol is required.');
    if (!CONTRACT_TYPES.includes(contract_type)) return fail('A supported contract_type is required.');
    if (currency !== String(user.account.currency || '').toUpperCase()) {
        return fail(`Trade currency ${currency || '(empty)'} does not match the Deriv account currency.`, 422, { code: 'CURRENCY_MISMATCH' });
    }
    let profit = null;
    let payout = null;
    let settled_at = null;
    if (status === 'settled') {
        profit = Number(body.profit);
        payout = Number(body.payout);
        if (!Number.isFinite(profit) || !Number.isFinite(payout) || payout < 0) return fail('Settled trades need numeric profit and payout.');
        settled_at = Number(body.settled_at) || now();
    }
    const timestamp = now();
    const id = makeId('trd');
    const opened_at = Number(body.opened_at) || timestamp;
    await db
        .prepare(
            `INSERT INTO astra_trades (id, loginid, contract_id, signal_id, strategy_id, symbol, contract_type, stake, currency, status, payout, profit,
                execution_mode, latency_json, telemetry_json, error, opened_at, settled_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
            id,
            user.loginid,
            contract_id,
            cleanText(body.signal_id, 80) || null,
            cleanText(body.strategy_id, 80) || null,
            symbol,
            contract_type,
            stake,
            currency,
            status,
            payout,
            profit,
            ['standard', 'fast', 'super'].includes(body.execution_mode) ? body.execution_mode : 'standard',
            JSON.stringify(body.latency && typeof body.latency === 'object' ? body.latency : {}),
            JSON.stringify(body.telemetry && typeof body.telemetry === 'object' ? body.telemetry : {}),
            cleanText(body.error, 500) || null,
            opened_at,
            settled_at,
            timestamp,
            timestamp
        )
        .run();
    await logAudit(db, user.loginid, status === 'settled' ? 'trade_recorded_settled' : 'trade_recorded_open', { contract_id, symbol, stake, currency, status });
    const row = await db.prepare('SELECT * FROM astra_trades WHERE id = ?').bind(id).first();
    return json({ trade: shapeTrade(row), idempotent: false }, 201);
}

async function handle(context, path, method) {
    const { request, env } = context;
    const segments = path.split('/').filter(Boolean).map(segment => decodeURIComponent(segment));
    const db = getAstraDb(env);
    if (db) await ensureAstraSchema(db);

    if (segments[0] === 'meta' && method === 'GET') {
        return json({
            provider: 'OpenAI',
            model_id: getAstraModel(env),
            contract_types: CONTRACT_TYPES,
            entry_condition_kinds: ENTRY_CONDITION_KINDS,
        });
    }

    if (segments[0] === 'status' && segments.length === 1 && method === 'GET') {
        return handleStatus(context);
    }

    const auth = await authenticate(context, true);
    if (auth.error) return auth.error;
    const { user } = auth;

    if (segments[0] === 'symbols' && segments.length === 1 && method === 'GET') {
        try {
            const symbols = await fetchSymbolsCached(context);
            const query = String(new URL(request.url).searchParams.get('query') || '').trim().toLowerCase();
            const filtered = query
                ? symbols.filter(item => `${item.symbol} ${item.display_name} ${item.market} ${item.submarket}`.toLowerCase().includes(query))
                : symbols;
            return json({ total: symbols.length, symbols: filtered.slice(0, 400) });
        } catch (symbols_error) {
            return fail(symbols_error instanceof Error ? symbols_error.message : 'Deriv market data is unavailable.', 502, { code: 'MARKET_DATA' });
        }
    }

    if (segments[0] === 'chat' && segments.length === 1 && method === 'POST') {
        const missing = requireDb(env);
        if (missing) return missing;
        return handleChat(context, user);
    }

    if (segments[0] === 'conversations') {
        const missing = requireDb(env);
        if (missing) return missing;
        if (segments.length === 1 && method === 'GET') {
            const result = await db
                .prepare('SELECT id, title, created_at, updated_at FROM astra_conversations WHERE loginid = ? ORDER BY updated_at DESC LIMIT 50')
                .bind(user.loginid)
                .all();
            return json({ conversations: result.results || [] });
        }
        if (segments[1] && segments.length === 2 && method === 'GET') {
            const conversation = await db.prepare('SELECT id, title, created_at, updated_at FROM astra_conversations WHERE id = ? AND loginid = ?').bind(segments[1], user.loginid).first();
            if (!conversation) return fail('Conversation not found.', 404);
            const messages = await db
                .prepare('SELECT id, role, content, model, tokens_in, tokens_out, cost_usd, tool_trace_json, created_at FROM astra_messages WHERE conversation_id = ? AND loginid = ? ORDER BY created_at ASC LIMIT 200')
                .bind(segments[1], user.loginid)
                .all();
            return json({
                conversation,
                messages: (messages.results || []).map(row => ({
                    id: row.id,
                    role: row.role,
                    content: row.content,
                    model: row.model,
                    tokens_in: Number(row.tokens_in) || 0,
                    tokens_out: Number(row.tokens_out) || 0,
                    cost_usd: Number(row.cost_usd) || 0,
                    tool_trace: safeJson(row.tool_trace_json, []),
                    created_at: Number(row.created_at),
                })),
            });
        }
        if (segments[1] && segments.length === 2 && method === 'DELETE') {
            await db.batch([
                db.prepare('DELETE FROM astra_messages WHERE conversation_id = ? AND loginid = ?').bind(segments[1], user.loginid),
                db.prepare('DELETE FROM astra_conversations WHERE id = ? AND loginid = ?').bind(segments[1], user.loginid),
            ]);
            return json({ message: 'Conversation deleted.' });
        }
    }

    if (segments[0] === 'strategies') {
        const missing = requireDb(env);
        if (missing) return missing;
        if (segments.length === 1 && method === 'GET') {
            const result = await db.prepare('SELECT * FROM astra_strategies WHERE loginid = ? ORDER BY updated_at DESC LIMIT 100').bind(user.loginid).all();
            return json({ strategies: (result.results || []).map(shapeStrategy) });
        }
        if (segments[1] && segments.length === 2 && method === 'GET') {
            const row = await db.prepare('SELECT * FROM astra_strategies WHERE id = ? AND loginid = ?').bind(segments[1], user.loginid).first();
            if (!row) return fail('Strategy not found.', 404);
            const versions = await db.prepare('SELECT id, version, snapshot_json, created_at FROM astra_strategy_versions WHERE strategy_id = ? AND loginid = ? ORDER BY created_at DESC LIMIT 30').bind(segments[1], user.loginid).all();
            const backtests = await db.prepare('SELECT * FROM astra_backtests WHERE strategy_id = ? AND loginid = ? ORDER BY created_at DESC LIMIT 20').bind(segments[1], user.loginid).all();
            return json({
                strategy: shapeStrategy(row),
                versions: (versions.results || []).map(item => ({ id: item.id, version: item.version, snapshot: safeJson(item.snapshot_json, {}), created_at: Number(item.created_at) })),
                backtests: (backtests.results || []).map(shapeBacktest),
            });
        }
    }

    if (segments[0] === 'backtests') {
        const missing = requireDb(env);
        if (missing) return missing;
        if (segments.length === 1 && method === 'GET') {
            const result = await db.prepare('SELECT * FROM astra_backtests WHERE loginid = ? ORDER BY created_at DESC LIMIT 100').bind(user.loginid).all();
            return json({ backtests: (result.results || []).map(shapeBacktest) });
        }
        if (segments.length === 1 && method === 'POST') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            if (!body.strategy_id) return fail('strategy_id is required.');
            try {
                const backtest = await performBacktest(context, { user }, body);
                return json({ backtest }, 201);
            } catch (backtest_error) {
                return fail(backtest_error instanceof Error ? backtest_error.message : 'The backtest could not run.', 422, { code: 'BACKTEST_FAILED' });
            }
        }
    }

    if (segments[0] === 'signals' && segments.length === 1 && method === 'GET') {
        const missing = requireDb(env);
        if (missing) return missing;
        const result = await db.prepare('SELECT * FROM astra_signals WHERE loginid = ? ORDER BY created_at DESC LIMIT 50').bind(user.loginid).all();
        return json({ signals: (result.results || []).map(shapeSignal) });
    }

    if (segments[0] === 'trades') {
        const missing = requireDb(env);
        if (missing) return missing;
        return handleTrades(context, user, method);
    }

    if (segments[0] === 'usage' && segments.length === 1 && method === 'GET') {
        const missing = requireDb(env);
        if (missing) return missing;
        const totals = await db
            .prepare('SELECT COUNT(*) AS requests, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens, COALESCE(SUM(cached_tokens), 0) AS cached_tokens, COALESCE(SUM(cost_usd), 0) AS cost_usd FROM astra_ai_usage WHERE loginid = ?')
            .bind(user.loginid)
            .first();
        const recent = await db
            .prepare('SELECT model, endpoint, input_tokens, output_tokens, cached_tokens, cost_usd, response_id, created_at FROM astra_ai_usage WHERE loginid = ? ORDER BY created_at DESC LIMIT 50')
            .bind(user.loginid)
            .all();
        return json({
            totals: {
                requests: Number(totals?.requests) || 0,
                input_tokens: Number(totals?.input_tokens) || 0,
                output_tokens: Number(totals?.output_tokens) || 0,
                cached_tokens: Number(totals?.cached_tokens) || 0,
                estimated_cost_usd: round(Number(totals?.cost_usd) || 0, 6) || 0,
            },
            recent: recent.results || [],
            pricing_note: 'Estimated at $8/M input, $0.40/M cached input and $40/M output tokens for gpt-6.3-astra.',
        });
    }

    if (segments[0] === 'trade' && segments[1] === 'authorize' && method === 'POST') {
        return handleAuthorize(context, user);
    }

    if (segments[0] === 'risk-events') {
        if (method === 'POST') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            if (db) await logRiskEvent(db, user.loginid, cleanText(body.kind, 80) || 'risk_event', body.detail && typeof body.detail === 'object' ? body.detail : {});
            return json({ recorded: true });
        }
        if (method === 'GET') {
            const missing = requireDb(env);
            if (missing) return missing;
            const result = await db.prepare('SELECT * FROM astra_risk_events WHERE loginid = ? ORDER BY created_at DESC LIMIT 100').bind(user.loginid).all();
            return json({ events: (result.results || []).map(row => ({ id: row.id, kind: row.kind, detail: safeJson(row.detail_json, {}), created_at: Number(row.created_at) })) });
        }
    }

    if (segments[0] === 'trading-config' && segments[1] === 'validate' && method === 'POST') {
        const { body, error } = await readJson(request);
        if (error) return fail(error);
        const checked = validateTradingConfig(body);
        if (checked.errors.length) return json({ valid: false, errors: checked.errors }, 422);
        return json({ valid: true, config: checked.config });
    }

    return fail('Not found.', 404);
}

export async function onRequest(context) {
    const { request, params } = context;
    const raw = Array.isArray(params?.path) ? params.path.join('/') : params?.path || '';
    const path = raw.replace(/^\/+|\/+$/g, '');
    const method = request.method.toUpperCase();
    if (method === 'OPTIONS') {
        return new Response(null, {
            status: 204,
            headers: {
                'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
                'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Astra-Account',
                'Access-Control-Max-Age': '86400',
            },
        });
    }
    try {
        return await handle(context, path, method);
    } catch (error) {
        console.error(`[astra] ${method} ${path} failed:`, error?.message || error);
        const reason = String(error?.message || '');
        const code = /no such table/i.test(reason)
            ? 'DB_SCHEMA_MISSING'
            : /too many|wrong number|bind|parameter/i.test(reason)
              ? 'DB_QUERY_MISMATCH'
              : 'UNEXPECTED_ERROR';
        return json(
            {
                error:
                    code === 'DB_SCHEMA_MISSING'
                        ? 'The Astra database is missing a table. Apply migrations/0002_astra.sql to ASTRA_DB.'
                        : code === 'DB_QUERY_MISMATCH'
                          ? 'A database query did not match its parameters. This is a server bug, not your data.'
                          : 'ASTRA had an unexpected server error. The real cause was written to the server log.',
                code,
            },
            500
        );
    }
}

export { checkOpenAIModel, executeTool, handleStatus };
