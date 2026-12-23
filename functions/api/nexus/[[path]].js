/**
 * NEXUS AI — Autonomous Trading Intelligence backend (Cloudflare Pages Functions).
 *
 * No external AI provider, no API key and no third-party model is used.
 * The command centre, market intelligence, strategy laboratory and risk
 * checks run in this backend with deterministic statistical code.
 *
 * Security model:
 *  - Every account, strategy, backtest, signal and trade row is scoped to the
 *    Deriv loginid verified from the OAuth token in the Authorization header.
 *  - Settled trade results are immutable.
 *  - Every purchase is re-checked here before it is authorised. The browser
 *    execution engine cannot bypass these checks.
 *  - A natural-language instruction can prepare a real-money session, but it
 *    never starts one. Real trading needs explicit confirmation on the client
 *    and the real_authorized flag on every authorisation request.
 */
import { extractDigitsAndPrices, marketStudy, runBacktest } from './backtest.js';
import { ensureNexusSchema, getNexusDb } from './db.js';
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
import {
    analyseTicks,
    describeContractStudy,
    ENGINE_INFO,
    findStrongestContract,
    generateStrategy as generateStrategyFromRules,
    interpretCommand,
    rankAnalyses,
    SUPPORTED_COMMANDS,
    validateContract,
} from './nexus-engine.js';
import {
    BARRIER_CONTRACTS,
    CONTRACT_TYPES,
    ENTRY_CONDITION_KINDS,
    defaultEntryCondition,
    validateStrategy,
    validateTradingConfig,
} from './strategy.js';

const MAX_BODY_BYTES = 512 * 1024;
const MAX_MESSAGE_CHARS = 4000;
const MIN_TICK_COUNT = 100;
const MAX_TICK_COUNT = 5000;
const DEFAULT_TICK_COUNT = 1000;
const MAX_ANALYSIS_MARKETS = 10;
const HARD_MAX_STAKE_DEFAULT = 500;

const DEFAULT_SYNTHETIC = ['R_100', 'R_75', 'R_50', 'R_25', 'R_10', '1HZ100V', '1HZ75V', '1HZ50V', '1HZ25V', '1HZ10V'];
const WIDE_SYNTHETIC = ['R_100', 'R_75', 'R_50', 'R_25', 'R_10', '1HZ100V', '1HZ75V', 'JD100', 'JD75', 'JD50'];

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
        return await db.prepare('SELECT value, updated_at FROM nexus_cache WHERE key = ?').bind(key).first();
    } catch {
        return null;
    }
};

/** Cache the real Deriv symbols list in D1 so status checks do not hit rate limits. */
async function fetchSymbolsCached(context, options) {
    const db = getNexusDb(context.env);
    const current = Date.now();
    let stale = null;
    if (db) {
        await ensureNexusSchema(db);
        const row = await readCacheRow(db, 'active_symbols');
        if (row) {
            try {
                const cached = JSON.parse(row.value || '[]');
                if (Array.isArray(cached) && cached.length) {
                    if (current - Number(row.updated_at) < SYMBOLS_CACHE_MS) return cached;
                    stale = cached;
                }
            } catch {
                // Ignore a corrupted cache row and fetch fresh symbols.
            }
        }
        const backoff = await readCacheRow(db, 'active_symbols_backoff');
        const backoff_until = Math.max(symbols_backoff_until, Number(backoff?.value) || 0);
        if (current < backoff_until) {
            if (stale) return stale;
            throw new DerivApiError(`Deriv is rate limiting market data (HTTP 429). Retry in about ${Math.max(1, Math.ceil((backoff_until - current) / 1000))} seconds.`, 'DERIV_RATE_LIMITED');
        }
    }
    if (symbols_inflight) return symbols_inflight;
    const request = (async () => {
        try {
            const symbols = await fetchActiveSymbols({ ...derivOptions(context), ...(options || {}) });
            if (db && symbols.length) {
                try {
                    await db
                        .prepare("INSERT INTO nexus_cache (key, value, updated_at) VALUES ('active_symbols', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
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
                            .prepare("INSERT INTO nexus_cache (key, value, updated_at) VALUES ('active_symbols_backoff', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
                            .bind(String(Date.now() + delay), Date.now())
                            .run();
                    } catch {
                        // The in-memory cooldown still applies.
                    }
                }
            }
            if (stale) return stale;
            throw error;
        } finally {
            if (symbols_inflight === request) symbols_inflight = null;
        }
    })();
    symbols_inflight = request;
    return request;
}

/* ------------------------------------------------------------------ */
/* Browser-supplied Deriv market data (optional)                       */
/* ------------------------------------------------------------------ */
// Deriv rate-limits the shared Cloudflare egress on its public WebSocket
// gateway (HTTP 429). The browser already holds a signed-in Deriv WebSocket,
// so when the server cannot reach Deriv it can receive the same real ticks,
// contract lists and payout quotes from the browser and analyse them here.
// NEXUS still does every statistic, ranking, verdict and backtest on the
// server. No value is invented: the pack is only accepted with known shapes
// and bounded sizes.

const SUPPLIED_MAX_SYMBOLS = 16;
const SUPPLIED_MAX_TICKS = 5000;

// The browser may report the pip size (0.01) or the decimal count (2).
const normaliseSuppliedPip = raw => {
    const value = Number(raw);
    if (Number.isFinite(value) && value > 0 && value < 1) return value;
    if (Number.isFinite(value) && value >= 1 && value <= 8) return Number((10 ** -Math.round(value)).toFixed(8));
    return 0.01;
};

const payoutKey = (symbol, contract_type, barrier) => `${String(symbol).toUpperCase()}|${String(contract_type).toUpperCase()}|${barrier === null || barrier === undefined ? '' : barrier}`;

const shapeMarketDataPack = pack => {
    const out = { symbols: [], ticks: {}, contracts: {}, payouts: {} };
    if (!pack || typeof pack !== 'object') return out;
    if (Array.isArray(pack.symbols)) {
        out.symbols = pack.symbols
            .slice(0, 100)
            .map(item => ({
                symbol: cleanText(String(item?.symbol ?? ''), 24).toUpperCase(),
                display_name: cleanText(String(item?.display_name ?? ''), 80),
                market: cleanText(String(item?.market ?? ''), 40),
                submarket: cleanText(String(item?.submarket ?? ''), 40),
                pip: normaliseSuppliedPip(item?.pip),
                exchange_is_open: item?.exchange_is_open !== false,
                is_trading_suspended: Boolean(item?.is_trading_suspended),
            }))
            .filter(item => item.symbol);
    }
    const tick_entries = Object.entries(pack.ticks && typeof pack.ticks === 'object' ? pack.ticks : {}).slice(0, SUPPLIED_MAX_SYMBOLS);
    for (const [raw_symbol, list] of tick_entries) {
        const symbol = cleanText(raw_symbol, 24).toUpperCase();
        if (!symbol || !Array.isArray(list)) continue;
        const ticks = list
            .slice(-SUPPLIED_MAX_TICKS)
            .map(tick =>
                Array.isArray(tick) ? { epoch: Number(tick[0]), quote: Number(tick[1]) } : { epoch: Number(tick?.epoch ?? tick?.t), quote: Number(tick?.quote ?? tick?.q) }
            )
            .filter(tick => Number.isFinite(tick.epoch) && Number.isFinite(tick.quote) && tick.quote > 0 && tick.epoch > 0);
        if (ticks.length) out.ticks[symbol] = ticks;
    }
    const contract_entries = Object.entries(pack.contracts && typeof pack.contracts === 'object' ? pack.contracts : {}).slice(0, SUPPLIED_MAX_SYMBOLS);
    for (const [raw_symbol, list] of contract_entries) {
        const symbol = cleanText(raw_symbol, 24).toUpperCase();
        if (!symbol || !Array.isArray(list)) continue;
        const contracts = list
            .slice(0, 100)
            .map(item => ({
                contract_type: String(item?.contract_type ?? '').toUpperCase(),
                contract_category: String(item?.contract_category ?? ''),
                contract_display: String(item?.contract_display ?? ''),
            }))
            .filter(item => item.contract_type);
        if (contracts.length) out.contracts[symbol] = contracts;
    }
    const payout_entries = Object.entries(pack.payouts && typeof pack.payouts === 'object' ? pack.payouts : {}).slice(0, 400);
    for (const [key, value] of payout_entries) {
        const multiplier = Number(typeof value === 'object' && value !== null ? value.multiplier : value);
        if (!(multiplier > 1) || !Number.isFinite(multiplier)) continue;
        out.payouts[key] = {
            multiplier: Math.round(multiplier * 10000) / 10000,
            ask_price: Number(value?.ask_price) > 0 ? Number(value.ask_price) : 1,
            payout: Number(value?.payout) > 0 ? Number(value.payout) : multiplier,
        };
    }
    return out;
};

const suppliedTicks = (context, symbol) => {
    const list = context.market_data?.ticks?.[symbol];
    return Array.isArray(list) && list.length ? list : null;
};
const suppliedContracts = (context, symbol) => {
    const list = context.market_data?.contracts?.[symbol];
    return Array.isArray(list) && list.length ? list : null;
};
const suppliedPayout = (context, { symbol, contract_type, barrier }) => {
    const quote = context.market_data?.payouts?.[payoutKey(symbol, contract_type, barrier)];
    const multiplier = Number(quote?.multiplier);
    if (!(multiplier > 1)) return null;
    return { ask_price: Number(quote?.ask_price) || 1, payout: Number(quote?.payout) || multiplier, multiplier, proposal_id: null, supplied_by_browser: true };
};
const notePayoutPending = (context, { symbol, contract_type, barrier }) => {
    if (!context || !Array.isArray(context.payout_pending)) return;
    const key = payoutKey(symbol, contract_type, barrier);
    if (!context.payout_pending.some(item => item.key === key)) {
        context.payout_pending.push({ key, symbol, contract_type, barrier: barrier === null || barrier === undefined ? null : barrier });
    }
};
const suppliedInfo = (context, symbol) => {
    const list = context.market_data?.symbols;
    if (Array.isArray(list)) {
        const found = list.find(item => String(item?.symbol || '').toUpperCase() === symbol);
        if (found) {
            return {
                symbol,
                display_name: found.display_name || symbol,
                market: found.market || 'synthetic_index',
                submarket: found.submarket || 'random_index',
                pip: normaliseSuppliedPip(found.pip),
                exchange_is_open: found.exchange_is_open !== false,
                is_trading_suspended: Boolean(found.is_trading_suspended),
            };
        }
    }
    return null;
};
const suppliedSymbolList = context => {
    const ticks = context.market_data?.ticks || {};
    const keys = Object.keys(ticks);
    if (!keys.length) return null;
    return keys.map(symbol => suppliedInfo(context, symbol) || { symbol, display_name: symbol, market: 'synthetic_index', submarket: 'random_index', pip: 0.01, exchange_is_open: true, is_trading_suspended: false });
};

const findSymbolCached = async (context, symbol) => {
    const supplied = suppliedInfo(context, symbol);
    if (supplied) return supplied;
    if (suppliedTicks(context, symbol)) {
        return { symbol, display_name: symbol, market: 'synthetic_index', submarket: 'random_index', pip: 0.01, exchange_is_open: true, is_trading_suspended: false };
    }
    return (await fetchSymbolsCached(context)).find(item => item.symbol === symbol) || null;
};

const derivOptions = context => ({
    socket_factory: context.deriv_socket_factory,
    app_id: context.env?.DERIV_WS_APP_ID || DERIV_PUBLIC_APP_ID,
});

const derivFetch = context => context.deriv_fetch || fetch;

async function authenticate(context, required = true) {
    const header = context.request.headers.get('Authorization') || '';
    const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    if (!token) return required ? { error: fail('Sign in with Deriv to use NEXUS AI.', 401, { code: 'AUTHENTICATION_REQUIRED' }) } : { user: null };
    const verified = await verifyDerivToken(token, derivFetch(context));
    if (!verified.ok) {
        return required ? { error: fail(verified.error, verified.status || 401, { code: 'AUTHENTICATION_REQUIRED' }) } : { user: null, error: verified.error };
    }
    const wanted = context.request.headers.get('X-Nexus-Account') || context.request.headers.get('X-Astra-Account') || '';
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
    if (!getNexusDb(env)) {
        return fail('The NEXUS database is not connected. Bind a Cloudflare D1 database as NEXUS_DB (or ASTRA_DB / MARKETPLACE_DB) and apply migrations/0003_nexus.sql.', 503, {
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
        .prepare("SELECT COALESCE(SUM(profit), 0) AS pnl, COUNT(*) AS trades FROM nexus_trades WHERE loginid = ? AND status = 'settled' AND settled_at >= ?")
        .bind(loginid, startOfUtcDay())
        .first();
    return { pnl: Number(row?.pnl) || 0, trades: Number(row?.trades) || 0 };
}

async function logAudit(db, loginid, action, detail = {}) {
    if (!db) return;
    try {
        await db
            .prepare('INSERT INTO nexus_audit_logs (id, loginid, action, detail_json, created_at) VALUES (?, ?, ?, ?, ?)')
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
            .prepare('INSERT INTO nexus_risk_events (id, loginid, kind, detail_json, created_at) VALUES (?, ?, ?, ?, ?)')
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
    const supplied = suppliedTicks(context, symbol);
    const ticks = supplied ? supplied.slice(-count) : await fetchTicksHistory({ symbol, count, options: derivOptions(context) });
    if (!ticks.length) throw new Error(`Deriv returned no historical ticks for ${symbol}.`);
    return { info, ticks, pip_size: info.pip || 0.01 };
};

/** Persist a backtest and update the strategy's validation state. */
async function performBacktest(context, contextData, input = {}) {
    const { env } = context;
    const db = getNexusDb(env);
    const { user } = contextData;
    let strategy = null;
    if (input.strategy_id) {
        const row = await db.prepare('SELECT * FROM nexus_strategies WHERE id = ? AND loginid = ?').bind(input.strategy_id, user.loginid).first();
        if (!row) throw new Error('Strategy not found.');
        strategy = shapeStrategy(row);
    } else {
        const checked = validateStrategy({
            name: input.name || `${input.symbol || input.market || 'Market'} ${input.contract_type || ''} study`.trim(),
            description: input.description || 'Inline strategy tested from a NEXUS research request with a defined entry rule, stake and risk limits.',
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

    const contracts = suppliedContracts(context, symbol) || (await fetchContractsFor(symbol, derivOptions(context)));
    if (contracts.length && !contracts.some(item => item.contract_type === strategy.contract_type)) {
        throw new Error(`Deriv does not offer ${strategy.contract_type} on ${symbol}.`);
    }

    let payout = null;
    let payout_source = 'provided';
    const supplied = Number(input.payout_multiplier);
    const browser_quote = suppliedPayout(context, { symbol, contract_type: strategy.contract_type, barrier: strategy.barrier });
    if (Number.isFinite(supplied) && supplied > 1) {
        payout = { multiplier: supplied, ask_price: 1, payout: round(supplied, 4), proposal_id: null };
        payout_source = 'supplied_multiplier';
    } else if (browser_quote) {
        payout = browser_quote;
        payout_source = 'deriv_proposal_browser';
    } else if (context.market_data) {
        // The browser supplies real Deriv data when the server cannot reach Deriv.
        notePayoutPending(context, { symbol, contract_type: strategy.contract_type, barrier: strategy.barrier });
        throw new Error(`The real payout quote for ${symbol} ${strategy.contract_type}${strategy.barrier !== null && strategy.barrier !== undefined ? ` ${strategy.barrier}` : ''} is needed from Deriv.`);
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
            `INSERT INTO nexus_backtests (id, loginid, strategy_id, symbol, contract_type, params_json, data_source_json, train_json, validation_json, metrics_json, verdict, verdict_reason, created_at)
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
        const existing = await db.prepare('SELECT * FROM nexus_strategies WHERE id = ? AND loginid = ?').bind(input.strategy_id, user.loginid).first();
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
            .prepare('UPDATE nexus_strategies SET status = ?, validation_json = ?, updated_at = ? WHERE id = ? AND loginid = ?')
            .bind(next_status, JSON.stringify(validation), now(), input.strategy_id, user.loginid)
            .run();
    }
    await logAudit(db, user.loginid, 'backtest_run', { backtest_id: id, strategy_id: input.strategy_id || null, symbol, verdict: result.verdict });
    return shapeBacktest(await db.prepare('SELECT * FROM nexus_backtests WHERE id = ?').bind(id).first());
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
    const strategies_result = await db.prepare('SELECT * FROM nexus_strategies WHERE loginid = ? ORDER BY updated_at DESC LIMIT 30').bind(loginid).all();
    const backtests_result = await db.prepare('SELECT * FROM nexus_backtests WHERE loginid = ? ORDER BY created_at DESC LIMIT 20').bind(loginid).all();
    const trades_result = await db.prepare('SELECT * FROM nexus_trades WHERE loginid = ? ORDER BY created_at DESC LIMIT 30').bind(loginid).all();
    const risk_result = await db.prepare('SELECT * FROM nexus_risk_events WHERE loginid = ? ORDER BY created_at DESC LIMIT 20').bind(loginid).all();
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
        existing = await db.prepare('SELECT * FROM nexus_strategies WHERE id = ? AND loginid = ?').bind(strategy.strategy_id, loginid).first();
        if (!existing) return { ok: false, errors: ['The strategy was not found for this account.'] };
    } else {
        existing = await db.prepare('SELECT * FROM nexus_strategies WHERE loginid = ? AND lower(name) = lower(?) ORDER BY updated_at DESC LIMIT 1').bind(loginid, strategy.name).first();
    }
    if (existing) {
        const version = bumpVersion(existing.version);
        await db
            .prepare(
                `UPDATE nexus_strategies SET name = ?, description = ?, market = ?, contract_type = ?, entry_conditions_json = ?, exit_conditions_json = ?,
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
        const row = await db.prepare('SELECT * FROM nexus_strategies WHERE id = ?').bind(existing.id).first();
        await db
            .prepare('INSERT INTO nexus_strategy_versions (id, strategy_id, loginid, version, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .bind(makeId('ver'), existing.id, loginid, version, JSON.stringify(shapeStrategy(row)), timestamp)
            .run();
        await logAudit(db, loginid, 'strategy_updated', { strategy_id: existing.id, version });
        return { ok: true, strategy: shapeStrategy(row) };
    }
    const id = makeId('str');
    await db
        .prepare(
            `INSERT INTO nexus_strategies (id, loginid, name, description, market, contract_type, entry_conditions_json, exit_conditions_json, barrier,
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
    const row = await db.prepare('SELECT * FROM nexus_strategies WHERE id = ?').bind(id).first();
    await db
        .prepare('INSERT INTO nexus_strategy_versions (id, strategy_id, loginid, version, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(makeId('ver'), id, loginid, strategy.version, JSON.stringify(shapeStrategy(row)), timestamp)
        .run();
    await logAudit(db, loginid, 'strategy_created', { strategy_id: id, version: strategy.version });
    return { ok: true, strategy: shapeStrategy(row) };
}

/* ------------------------------------------------------------------ */
/* Market intelligence                                                 */
/* ------------------------------------------------------------------ */

const parseContractInput = (body, { allow_open_barrier = false } = {}) => {
    if (!body) return null;
    const raw_type = cleanText(body.contract_type, 24).toUpperCase();
    if (!raw_type) return null;
    if (!CONTRACT_TYPES.includes(raw_type)) return { error: `Unsupported contract type ${raw_type}.` };
    let barrier = null;
    if (BARRIER_CONTRACTS.includes(raw_type)) {
        const provided = body.barrier ?? body.prediction;
        if ((provided === undefined || provided === null || provided === '') && allow_open_barrier) {
            barrier = null;
        } else {
            const number = Number(provided);
            if (!Number.isInteger(number) || number < 0 || number > 9) return { error: `${raw_type} needs a whole-number barrier or prediction from 0 to 9.` };
            barrier = number;
        }
    }
    return { contract: { contract_type: raw_type, barrier } };
};

const symbolToMarket = (info, fallback_symbol = '') => ({
    symbol: info?.symbol || fallback_symbol,
    display_name: info?.display_name || fallback_symbol,
    market: info?.market || 'synthetic_index',
    submarket: info?.submarket || 'random_index',
    pip: Number(info?.pip) || 0.01,
});

/** Analyse one real Deriv market. Returns real data or an honest error entry. */
async function analyseOneMarket(context, user, { symbol, info, contract, tick_count }) {
    const base = {
        symbol,
        display_name: info?.display_name || symbol,
        market: info?.market || 'synthetic_index',
        submarket: info?.submarket || 'random_index',
        pip_size: Number(info?.pip) || 0.01,
        analysed_at: now(),
    };
    try {
        if (!info) return { ...base, skipped: true, reason: `Deriv does not list ${symbol}.` };
        if (!info.exchange_is_open || info.is_trading_suspended) return { ...base, skipped: true, reason: `${symbol} is closed or suspended right now.` };
        const supplied_ticks = suppliedTicks(context, symbol);
        const ticks = supplied_ticks ? supplied_ticks.slice(-tick_count) : await fetchTicksHistory({ symbol, count: tick_count, options: derivOptions(context) });
        if (!ticks.length) return { ...base, skipped: true, reason: `Deriv returned no historical ticks for ${symbol}.` };
        const contracts = suppliedContracts(context, symbol) || (await fetchContractsFor(symbol, derivOptions(context)));
        const offered = contracts.length ? contracts.map(item => item.contract_type) : [];
        let chosen = contract;
        let screening = null;
        if (chosen) {
            if (offered.length && !offered.includes(chosen.contract_type)) {
                return { ...base, skipped: true, reason: `Deriv does not offer ${chosen.contract_type} on ${symbol}.` };
            }
            if (BARRIER_CONTRACTS.includes(chosen.contract_type) && (chosen.barrier === null || chosen.barrier === undefined)) {
                // A bare family request such as "strongest Over strategy" is
                // screened across every supported barrier for that family.
                screening = findStrongestContract({ ticks, pip_size: base.pip_size, supported: offered.length ? offered : null, family: chosen.contract_type });
                if (!screening) return { ...base, skipped: true, reason: `No supported ${chosen.contract_type} barrier could be screened on ${symbol}.` };
                chosen = screening.contract;
            }
        } else {
            screening = findStrongestContract({ ticks, pip_size: base.pip_size, supported: offered.length ? offered : null });
            if (!screening) return { ...base, skipped: true, reason: `No supported digit contract could be screened on ${symbol}.` };
            chosen = screening.contract;
        }
        let payout = null;
        let payout_error = null;
        const browser_quote = suppliedPayout(context, { symbol, contract_type: chosen.contract_type, barrier: chosen.barrier });
        if (browser_quote) {
            payout = browser_quote;
        } else if (context.market_data) {
            payout_error = 'The real payout quote for this contract is being fetched from Deriv by the browser.';
            notePayoutPending(context, { symbol, contract_type: chosen.contract_type, barrier: chosen.barrier });
        } else {
            try {
                payout = await fetchPayoutMultiplier({
                    symbol,
                    contract_type: chosen.contract_type,
                    barrier: chosen.barrier,
                    duration: 1,
                    currency: String(user.account.currency || 'USD').toUpperCase(),
                    options: derivOptions(context),
                });
            } catch (payout_problem) {
                payout_error = payout_problem instanceof Error ? payout_problem.message : 'The real payout could not be fetched.';
            }
        }
        const analysis = analyseTicks({
            ticks,
            pip_size: base.pip_size,
            contract_type: chosen.contract_type,
            barrier: chosen.barrier,
            payout_multiplier: payout?.multiplier ?? null,
        });
        return {
            ...base,
            skipped: false,
            display_name: info.display_name,
            tick_count: ticks.length,
            contract: chosen,
            contract_label: analysis.contract_study?.label || '',
            offered_contracts: offered,
            screening,
            payout: payout ? { multiplier: payout.multiplier, ask_price: payout.ask_price, payout: payout.payout } : null,
            payout_error,
            analysis,
        };
    } catch (error) {
        return { ...base, error: error instanceof Error ? error.message : 'The market analysis failed.' };
    }
}

const pickMarkets = (symbols, preferred) => {
    if (Array.isArray(symbols) && symbols.length) {
        const clean = [...new Set(symbols.map(symbol => cleanText(String(symbol), 24).toUpperCase()).filter(Boolean))];
        return { list: clean.slice(0, MAX_ANALYSIS_MARKETS), capped: clean.length > MAX_ANALYSIS_MARKETS };
    }
    const list = (preferred && preferred.length ? preferred : DEFAULT_SYNTHETIC).slice(0, MAX_ANALYSIS_MARKETS);
    return { list, capped: false };
};

/** Analyse several real markets and rank them by measurable evidence. */
async function runMarketAnalysis(context, user, options = {}) {
    const tick_count = Math.min(MAX_TICK_COUNT, Math.max(200, Math.round(Number(options.tick_count) || DEFAULT_TICK_COUNT)));
    const parsed = options.contract ? { contract: options.contract } : {};
    if (parsed.error) throw new Error(parsed.error);
    const contract = parsed.contract || null;
    const all_symbols = suppliedSymbolList(context) || (await fetchSymbolsCached(context));
    const by_symbol = new Map(all_symbols.map(item => [item.symbol, item]));
    const preferred = options.symbols && options.symbols.length ? null : contract ? WIDE_SYNTHETIC : DEFAULT_SYNTHETIC;
    const picked = pickMarkets(options.symbols, preferred);
    const examined = [];
    const skipped = [];
    const failed = [];
    // Small batches keep the Deriv websocket load low.
    for (let index = 0; index < picked.list.length; index += 3) {
        const batch = picked.list.slice(index, index + 3);
        const results = await Promise.all(
            batch.map(symbol => analyseOneMarket(context, user, { symbol, info: by_symbol.get(symbol) || null, contract, tick_count }))
        );
        for (const result of results) {
            if (result.skipped) skipped.push({ symbol: result.symbol, reason: result.reason });
            else if (result.error) failed.push({ symbol: result.symbol, error: result.error });
            else examined.push(result);
        }
    }
    const ranked = rankAnalyses(examined.map(item => ({ ...item })));
    return {
        tick_count,
        requested_contract: contract,
        markets_requested: picked.list,
        capped: picked.capped,
        markets_examined: examined.length,
        examined,
        skipped,
        failed,
        ranking: ranked.ranked,
        has_justified_opportunity: ranked.has_justified_opportunity,
        analysed_at: now(),
        note: 'All values are statistical estimates from real Deriv historical ticks and real payouts. They are not predictions or guarantees. NEXUS concludes that no trade is justified when no market shows measurable evidence above its random baseline.',
    };
}

/* ------------------------------------------------------------------ */
/* Strategy validation and autonomous planning                         */
/* ------------------------------------------------------------------ */

async function verifyMarketSupport(context, symbol, contract_type) {
    const info = await findSymbolCached(context, symbol);
    if (!info) throw new Error(`Deriv does not list ${symbol}.`);
    if (!info.exchange_is_open || info.is_trading_suspended) throw new Error(`${symbol} is closed or suspended on Deriv right now.`);
    const contracts = suppliedContracts(context, symbol) || (await fetchContractsFor(symbol, derivOptions(context)));
    if (contracts.length && !contracts.some(item => item.contract_type === contract_type)) {
        throw new Error(`Deriv does not offer ${contract_type} on ${symbol}.`);
    }
    return { info, contracts };
}

async function createAndBacktest(context, user, { market, contract, recovery, tick_count, initial_stake, max_stake, risk_limits, name }) {
    if (!validateContract(contract)) throw new Error('A supported contract with a whole-number barrier from 0 to 9 is required.');
    if (recovery && !validateContract(recovery)) throw new Error('The recovery contract is not valid.');
    await verifyMarketSupport(context, market, contract.contract_type);
    const generated = generateStrategyFromRules({
        market,
        contract,
        recovery,
        tick_count,
        initial_stake: Number.isFinite(Number(initial_stake)) && Number(initial_stake) > 0 ? Number(initial_stake) : 1,
        max_stake: Number.isFinite(Number(max_stake)) && Number(max_stake) > 0 ? Number(max_stake) : 5,
        risk_limits: risk_limits || {},
    });
    if (name) generated.name = name;
    const db = getNexusDb(context.env);
    const saved = await saveStrategy(db, user.loginid, generated);
    if (!saved.ok) throw new Error(saved.errors.join(' '));
    const backtest = await performBacktest(context, { user }, { strategy_id: saved.strategy.id, tick_count });
    const latest_row = await db.prepare('SELECT * FROM nexus_strategies WHERE id = ? AND loginid = ?').bind(saved.strategy.id, user.loginid).first();
    return { strategy: shapeStrategy(latest_row) || saved.strategy, backtest };
}

/**
 * NEXUS autonomous plan: analyse real markets, shortlist the ones with
 * measurable evidence, generate a strategy, backtest it on an unseen window, and
 * only return a plan when a strategy passes. Otherwise it reports honestly that
 * no trade is justified.
 */
async function buildAutonomousPlan(context, user, body = {}) {
    const analysis = await runMarketAnalysis(context, user, {
        symbols: body.symbols,
        contract: body.contract || null,
        tick_count: Math.min(MAX_TICK_COUNT, Math.max(500, Math.round(Number(body.tick_count) || 1500))),
    });
    const pending_reply = () => ({
        plan: null,
        pending_payouts: true,
        attempts: [],
        ranking: analysis.ranking,
        markets_examined: analysis.markets_examined,
        skipped: analysis.skipped,
        failed: analysis.failed,
        reason: 'NEXUS examined the markets and now needs the real payout quotes for the selected contracts. The browser fetches them from Deriv and asks again.',
        analysed_at: analysis.analysed_at,
    });
    if (context.payout_pending?.length) return pending_reply();
    const attempts = [];
    const candidates = analysis.ranking.filter(item => item.analysis?.contract_study?.evidence === 'supported');
    for (const candidate of candidates.slice(0, 4)) {
        if (context.payout_pending?.length) return pending_reply();
        try {
            const { strategy, backtest } = await createAndBacktest(context, user, {
                market: candidate.symbol,
                contract: candidate.contract,
                recovery: null,
                tick_count: body.backtest_tick_count || 2000,
                initial_stake: body.initial_stake,
                max_stake: body.max_stake,
                risk_limits: body.risk_limits,
                name: `NEXUS autonomous ${candidate.symbol} ${candidate.contract_label}`,
            });
            attempts.push({
                symbol: candidate.symbol,
                contract: candidate.contract_label,
                verdict: backtest.verdict,
                reason: backtest.verdict_reason,
                strategy_id: strategy.id,
            });
            if (backtest.verdict === 'approved_candidate' && strategy.status === 'approved') {
                return {
                    plan: {
                        market: candidate.symbol,
                        display_name: candidate.display_name,
                        pip_size: candidate.pip_size,
                        contract: candidate.contract,
                        contract_label: candidate.contract_label,
                        analysis: candidate.analysis,
                        strategy,
                        backtest,
                        risk: candidate.analysis.risk,
                    },
                    attempts,
                    ranking: analysis.ranking,
                    markets_examined: analysis.markets_examined,
                    skipped: analysis.skipped,
                    failed: analysis.failed,
                    reason: `${candidate.symbol} ${candidate.contract_label} passed the unseen validation window with the real payout. This is historical evidence only, not a guarantee.`,
                    analysed_at: analysis.analysed_at,
                };
            }
        } catch (error) {
            attempts.push({ symbol: candidate.symbol, contract: candidate.contract_label, verdict: 'error', reason: error instanceof Error ? error.message : 'The candidate failed.' });
        }
    }
    if (context.payout_pending?.length) return pending_reply();
    return {
        plan: null,
        attempts,
        ranking: analysis.ranking,
        markets_examined: analysis.markets_examined,
        skipped: analysis.skipped,
        failed: analysis.failed,
        reason:
            candidates.length === 0
                ? 'No examined market showed measurable statistical evidence above its random baseline with the real payout. NEXUS concludes that no trade is justified now.'
                : 'Markets with a historical signal did not pass the unseen validation window. NEXUS concludes that no trade is justified now. A strategy is never approved without validation evidence.',
        analysed_at: analysis.analysed_at,
    };
}

/* ------------------------------------------------------------------ */
/* Command centre                                                      */
/* ------------------------------------------------------------------ */

const summariseAnalysis = (result, limit = 5) =>
    result.ranking.slice(0, limit).map(item => ({
        symbol: item.symbol,
        display_name: item.display_name,
        contract: item.contract,
        contract_label: item.contract_label,
        tick_count: item.tick_count,
        payout_multiplier: item.analysis?.contract_study?.payout_multiplier ?? null,
        entries: item.analysis?.contract_study?.entries ?? null,
        historical_win_probability: item.analysis?.contract_study?.empirical_win_probability ?? null,
        baseline_win_probability: item.analysis?.contract_study?.random_baseline_win_probability ?? null,
        ci_lower: item.analysis?.contract_study?.ci_lower ?? null,
        confidence_range: [item.analysis?.contract_study?.ci_lower ?? null, item.analysis?.contract_study?.ci_upper ?? null],
        edge_vs_baseline: item.analysis?.contract_study?.edge_vs_baseline ?? null,
        expected_value_per_trade: item.analysis?.contract_study?.expected_value_per_trade ?? null,
        evidence: item.analysis?.contract_study?.evidence ?? 'insufficient_data',
        risk: item.analysis?.risk ?? null,
        change_detected: item.analysis?.change_detection?.detected ?? null,
        uniformity_chi_square: item.analysis?.uniformity?.chi_square ?? null,
        sample_size: item.analysis?.sample_size ?? null,
        score: item.score ?? null,
    }));

async function handleChat(context, user) {
    const { env } = context;
    const db = getNexusDb(env);
    const { body, error } = await readJson(context.request);
    if (error) return fail(error);
    const message = cleanText(body.message, MAX_MESSAGE_CHARS);
    if (!message) return fail('Write an instruction for NEXUS AI first.');

    let conversation_id = cleanText(body.conversation_id, 80) || null;
    let conversation = null;
    if (conversation_id) {
        conversation = await db.prepare('SELECT * FROM nexus_conversations WHERE id = ? AND loginid = ?').bind(conversation_id, user.loginid).first();
        if (!conversation) return fail('Conversation not found.', 404);
    }
    const timestamp = now();
    const created_conversation = !conversation;
    if (!conversation) {
        conversation_id = makeId('conv');
        await db
            .prepare('INSERT INTO nexus_conversations (id, loginid, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
            .bind(conversation_id, user.loginid, message.slice(0, 80), timestamp, timestamp)
            .run();
    }
    const user_message_id = makeId('msg');
    await db
        .prepare("INSERT INTO nexus_messages (id, conversation_id, loginid, role, content, engine, task_json, created_at) VALUES (?, ?, ?, 'user', ?, ?, '{}', ?)")
        .bind(user_message_id, conversation_id, user.loginid, message, ENGINE_INFO.engine, timestamp)
        .run();

    let interpretation = interpretCommand(message, { default_market: cleanText(body.default_market, 24).toUpperCase() || null });
    const progress = [];
    const addProgress = (step, status, detail) => progress.push({ step, status, detail: detail || null });
    addProgress('Instruction received', 'done', `Task: ${interpretation.label}`);

    let response_text = '';
    let result = null;
    let action = null;

    try {
        if (!interpretation.supported) {
            addProgress('Interpret instruction', 'failed', interpretation.missing.join(', ') || 'Not a supported instruction.');
            response_text = interpretation.explanation;
        } else {
            const task = interpretation.task;
            switch (interpretation.intent) {
                case 'stop_session':
                case 'pause_session':
                case 'resume_session': {
                    action = { type: interpretation.intent === 'stop_session' ? 'stop' : interpretation.intent === 'pause_session' ? 'pause' : 'resume' };
                    addProgress('Safety action', 'done', interpretation.explanation);
                    response_text = interpretation.explanation;
                    if (interpretation.intent === 'stop_session') await logAudit(db, user.loginid, 'command_stop', { instruction: message });
                    break;
                }
                case 'performance': {
                    addProgress('Read account records', 'done', 'Reading today’s realised result and recorded trades.');
                    const account = await accountSummary(db, user);
                    const history = await performanceHistory(db, user.loginid);
                    result = { account, trade_summary: history.trade_summary, recent_trades: history.recent_trades.slice(0, 10), recent_risk_events: history.recent_risk_events.slice(0, 5) };
                    addProgress('Summarise performance', 'done', `Today: ${account.today_realized_pnl} ${account.currency} in ${account.today_settled_trades} settled trades.`);
                    const s = history.trade_summary;
                    response_text = [
                        `Account ${account.loginid} (${account.is_demo ? 'demo' : 'real'}, ${account.currency}).`,
                        `Today: realised ${account.today_realized_pnl} ${account.currency} from ${account.today_settled_trades} settled trade${account.today_settled_trades === 1 ? '' : 's'}.`,
                        `Recorded recent trades: ${s.settled_trades} settled, ${s.wins} wins, ${s.losses} losses${s.win_rate === null ? '' : `, win rate ${(s.win_rate * 100).toFixed(1)}%`}, realised ${s.realized_pnl} ${account.currency}.`,
                        'These are recorded Deriv contract results. Past results do not guarantee future results.',
                    ].join(' ');
                    break;
                }
                case 'explain_selection': {
                    addProgress('Read latest evidence', 'done', 'Reading the latest strategy, backtest verdict and risk events.');
                    const latest_strategy_row = await db.prepare('SELECT * FROM nexus_strategies WHERE loginid = ? ORDER BY updated_at DESC LIMIT 1').bind(user.loginid).first();
                    const latest_backtest_row = await db.prepare('SELECT * FROM nexus_backtests WHERE loginid = ? ORDER BY created_at DESC LIMIT 1').bind(user.loginid).first();
                    result = { strategy: shapeStrategy(latest_strategy_row), backtest: shapeBacktest(latest_backtest_row) };
                    if (!result.strategy) {
                        response_text = 'No strategy has been created for this account yet, so there is nothing to explain. Ask NEXUS to create or analyse a strategy first.';
                        addProgress('Explain selection', 'failed', 'No strategy exists yet.');
                    } else if (!result.backtest) {
                        response_text = `Strategy "${result.strategy.name}" exists (${result.strategy.market} ${result.strategy.contract_type}) but has not been backtested. NEXUS cannot explain a selection without evidence. Run a backtest first.`;
                        addProgress('Explain selection', 'failed', 'No backtest exists yet.');
                    } else {
                        const bt = result.backtest;
                        const v = bt.validation;
                        response_text = [
                            `Latest strategy: "${result.strategy.name}" (${result.strategy.market} ${result.strategy.contract_type}${result.strategy.barrier !== null ? ` barrier ${result.strategy.barrier}` : ''}), version ${result.strategy.version}, status ${result.strategy.status}.`,
                            `Latest backtest verdict: ${bt.verdict}. ${bt.verdict_reason}`,
                            v
                                ? `Unseen validation: ${v.trades} trades, win rate ${(v.win_rate * 100).toFixed(1)}% (95% range ${(v.win_rate_ci_lower * 100).toFixed(1)}% to ${(v.win_rate_ci_upper * 100).toFixed(1)}%), net ${v.net_profit}, max drawdown ${v.max_drawdown}, max losing streak ${v.max_losing_streak}.`
                                : '',
                            'The verdict uses real Deriv ticks and the real payout. Historical evidence does not guarantee future results.',
                        ]
                            .filter(Boolean)
                            .join(' ');
                        addProgress('Explain selection', 'done', `Verdict: ${bt.verdict}.`);
                    }
                    break;
                }
                case 'start_session': {
                    const requested_account = task.account_mode === 'real' ? 'real' : 'demo';
                    action = {
                        type: 'prepare_session',
                        account_mode: requested_account,
                        initial_stake: task.initial_stake ?? null,
                        max_stake: task.max_stake ?? null,
                        stop_loss: task.stop_loss ?? null,
                        take_profit: task.take_profit ?? null,
                        max_trades: task.max_trades ?? null,
                        market: task.market || null,
                        contract: task.contract || null,
                    };
                    result = { prepared: action };
                    addProgress('Prepare session settings', 'done', 'Settings only. No trade was placed.');
                    response_text = [
                        requested_account === 'real'
                            ? 'I prepared a REAL-account session request, but I cannot start real-money trading from a sentence. Review the settings in the Autonomous Trading panel and confirm real trading explicitly.'
                            : 'I prepared the demo session settings. No purchase was sent.',
                        task.initial_stake !== null ? `Initial stake: ${task.initial_stake}.` : '',
                        task.max_stake !== null ? `Maximum stake: ${task.max_stake}.` : '',
                        task.stop_loss !== null ? `Session loss limit: ${task.stop_loss}.` : '',
                        task.take_profit !== null ? `Take profit: ${task.take_profit}.` : '',
                        task.max_trades !== null ? `Maximum trades: ${task.max_trades}.` : '',
                        task.contract ? `Requested contract: ${task.contract.contract_type}${task.contract.barrier !== null ? ` ${task.contract.barrier}` : ''}.` : '',
                        'If no approved strategy exists for the selected market, press "Plan with NEXUS" to analyse markets and backtest a candidate first. Trading starts only after you review the full configuration and press Authorise.',
                    ]
                        .filter(Boolean)
                        .join(' ');
                    await logAudit(db, user.loginid, 'command_prepare_session', action);
                    break;
                }
                case 'analyse_markets': {
                    const requested = task.contract || null;
                    addProgress('Fetch real Deriv market data', 'running', task.market ? `Examining ${task.market}.` : `Examining up to ${MAX_ANALYSIS_MARKETS} liquid synthetic markets.`);
                    const analysis = await runMarketAnalysis(context, user, {
                        symbols: task.market ? [task.market] : null,
                        contract: requested,
                        tick_count: task.tick_count || DEFAULT_TICK_COUNT,
                    });
                    const summary = summariseAnalysis(analysis, 5);
                    result = {
                        examined: summary,
                        markets_examined: analysis.markets_examined,
                        skipped: analysis.skipped,
                        failed: analysis.failed,
                        has_justified_opportunity: analysis.has_justified_opportunity,
                        requested_contract: analysis.requested_contract,
                        tick_count: analysis.tick_count,
                        note: analysis.note,
                    };
                    addProgress('Analyse distributions and contract statistics', 'done', `${analysis.markets_examined} markets analysed, ${analysis.skipped.length} skipped, ${analysis.failed.length} failed.`);
                    if (!summary.length) {
                        response_text = `No market could be analysed. ${analysis.skipped.map(item => `${item.symbol}: ${item.reason}`).join(' ')} ${analysis.failed.map(item => `${item.symbol}: ${item.error}`).join(' ')}`.trim();
                        addProgress('Rank opportunities', 'failed', 'No usable market data.');
                        break;
                    }
                    const top = summary[0];
                    const lines = summary.map((item, index) => {
                        const study = item;
                        return `${index + 1}. ${item.symbol} ${item.contract_label}: ${describeContractStudy({
                            sample_size: item.sample_size,
                            entries: item.entries,
                            empirical_win_probability: item.historical_win_probability,
                            random_baseline_win_probability: item.baseline_win_probability,
                            ci_lower: item.ci_lower,
                            ci_upper: item.confidence_range?.[1] ?? null,
                            payout_multiplier: item.payout_multiplier,
                            breakeven_probability: item.payout_multiplier ? 1 / item.payout_multiplier : null,
                            expected_value_per_trade: item.expected_value_per_trade,
                            evidence: item.evidence,
                        })}`;
                    });
                    addProgress('Rank opportunities', 'done', `${analysis.markets_examined} candidates ranked by evidence above the random baseline.`);
                    response_text = [
                        `NEXUS examined ${analysis.markets_examined} real Deriv market${analysis.markets_examined === 1 ? '' : 's'} using ${analysis.tick_count} ticks each and the real payout from a Deriv proposal.`,
                        ...lines,
                        analysis.skipped.length ? `Skipped: ${analysis.skipped.map(item => `${item.symbol} (${item.reason})`).join('; ')}.` : '',
                        top.evidence === 'supported' && analysis.has_justified_opportunity
                            ? `Strongest measured candidate: ${top.symbol} ${top.contract_label}. This is historical evidence in this sample only, not a prediction. To trade it, create a strategy, run the unseen-data backtest, then authorise an autonomous session.`
                            : 'No examined market showed measurable evidence above its random baseline with the real payout. NEXUS concludes that no trade is justified now.',
                        'Statistical probabilities here are estimates from real historical samples. They do not guarantee any result.',
                    ]
                        .filter(Boolean)
                        .join(' ');
                    await logAudit(db, user.loginid, 'command_analysis', { markets: analysis.markets_examined, justified: analysis.has_justified_opportunity });
                    break;
                }
                case 'backtest': {
                    const contract = task.contract;
                    if (!validateContract(contract)) {
                        interpretation = { ...interpretation, supported: false, missing: ['a contract rule, for example Over 2, Under 7, Even, Odd, Matches 5 or Differs 5'] };
                        response_text = 'I cannot run this backtest yet. It needs a contract rule, for example Over 2, Under 7, Even or Odd.';
                        addProgress('Fetch real Deriv data', 'failed', 'No valid contract rule.');
                        break;
                    }
                    const requested_ticks = Number(task.tick_count) || 2000;
                    const tick_count = Math.min(MAX_TICK_COUNT, Math.max(200, requested_ticks));
                    const cap_note = requested_ticks > MAX_TICK_COUNT ? ` Deriv returns at most ${MAX_TICK_COUNT} ticks per history request, so NEXUS used ${MAX_TICK_COUNT} instead of ${requested_ticks}.` : '';
                    addProgress('Fetch real Deriv ticks and payout', 'running', `${task.market}, up to ${tick_count} ticks.`);
                    const { strategy, backtest } = await createAndBacktest(context, user, {
                        market: task.market,
                        contract,
                        recovery: null,
                        tick_count,
                    });
                    addProgress('Backtest on train and unseen validation windows', 'done', `Verdict: ${backtest.verdict}.`);
                    addProgress('Save strategy and backtest', 'done', `Strategy ${strategy.id} saved as ${strategy.status}.`);
                    result = { strategy, backtest };
                    const v = backtest.validation;
                    response_text = [
                        `NEXUS backtested a ${task.market} ${backtest.contract_type}${backtest.params?.strategy_snapshot?.barrier !== null ? ` barrier ${backtest.params.strategy_snapshot.barrier}` : ''} strategy on ${backtest.data_source.tick_count} real Deriv ticks with a payout of x${backtest.metrics.payout_multiplier} from a Deriv proposal.${cap_note}`,
                        v
                            ? `Unseen validation window: ${v.trades} trades, win rate ${(v.win_rate * 100).toFixed(1)}% (95% range ${(v.win_rate_ci_lower * 100).toFixed(1)}% to ${(v.win_rate_ci_upper * 100).toFixed(1)}%), net profit ${v.net_profit}, expected value per trade ${v.expected_value_per_trade}, max drawdown ${v.max_drawdown}, max losing streak ${v.max_losing_streak}.`
                            : '',
                        `Verdict: ${backtest.verdict}. ${backtest.verdict_reason}`,
                        'This is historical evidence from real data, not a guarantee of future results.',
                    ]
                        .filter(Boolean)
                        .join(' ');
                    await logAudit(db, user.loginid, 'command_backtest', { strategy_id: strategy.id, verdict: backtest.verdict });
                    break;
                }
                case 'create_strategy': {
                    const contract = task.contract;
                    if (!validateContract(contract)) {
                        interpretation = { ...interpretation, supported: false, missing: ['a contract rule, for example Over 2, Under 7, Even or Odd'] };
                        response_text = 'I cannot create this strategy yet. It needs a contract rule, for example Over 2, Under 7, Even or Odd.';
                        addProgress('Build strategy', 'failed', 'No valid contract rule.');
                        break;
                    }
                    const requested_ticks = Number(task.tick_count) || 2000;
                    const tick_count = Math.min(MAX_TICK_COUNT, Math.max(200, requested_ticks));
                    addProgress('Build structured strategy', 'done', `Primary: ${contract.contract_type}${contract.barrier !== null ? ` ${contract.barrier}` : ''}${task.recovery ? `; recovery: ${task.recovery.contract_type} ${task.recovery.barrier ?? ''}` : ''}.`);
                    addProgress('Fetch real Deriv ticks and payout', 'running', `${task.market}, up to ${tick_count} ticks.`);
                    const { strategy, backtest } = await createAndBacktest(context, user, {
                        market: task.market,
                        contract,
                        recovery: task.recovery || null,
                        tick_count,
                    });
                    addProgress('Backtest on train and unseen validation windows', 'done', `Verdict: ${backtest.verdict}.`);
                    result = { strategy, backtest };
                    const v = backtest.validation;
                    response_text = [
                        `NEXUS created "${strategy.name}" (${strategy.market}, ${strategy.contract_type}${strategy.barrier !== null ? ` barrier ${strategy.barrier}` : ''}${strategy.recovery_rules?.contract_type ? `, recovery ${strategy.recovery_rules.contract_type} ${strategy.recovery_rules.barrier ?? ''}` : ''}), version ${strategy.version}.`,
                        'Recovery and recovery staking are optional and capped. They can increase losses quickly. Keep them off unless you accept that risk.',
                        v
                            ? `Backtest on ${backtest.data_source.tick_count} real Deriv ticks with payout x${backtest.metrics.payout_multiplier}: unseen validation ${v.trades} trades, win rate ${(v.win_rate * 100).toFixed(1)}%, net ${v.net_profit}, expected value per trade ${v.expected_value_per_trade}, max drawdown ${v.max_drawdown}.`
                            : `Backtest: ${backtest.verdict_reason}`,
                        `Verdict: ${backtest.verdict}. ${backtest.verdict_reason}`,
                        'The strategy is editable and exportable in the Strategy Lab. A generated strategy is a candidate only and is never a promise of profit.',
                    ]
                        .filter(Boolean)
                        .join(' ');
                    await logAudit(db, user.loginid, 'command_create_strategy', { strategy_id: strategy.id, verdict: backtest.verdict });
                    break;
                }
                default:
                    interpretation = { ...interpretation, supported: false };
                    response_text = 'NEXUS does not support this instruction. ' + SUPPORTED_COMMANDS.join(' ');
                    addProgress('Interpret instruction', 'failed', 'Unsupported task.');
            }
        }
    } catch (task_error) {
        addProgress('Task failed', 'failed', task_error instanceof Error ? task_error.message : 'The task failed.');
        response_text = `NEXUS could not complete this task: ${task_error instanceof Error ? task_error.message : 'unknown error'}. No trade was placed.`;
        await logRiskEvent(db, user.loginid, 'command_failed', { instruction: message.slice(0, 200), error: task_error instanceof Error ? task_error.message : 'unknown' });
    }

    if (context.payout_pending?.length) {
        // Do not save a half-finished reply. The browser fetches the real payout
        // quotes from Deriv and sends the instruction again with them.
        await db.prepare('DELETE FROM nexus_messages WHERE id = ?').bind(user_message_id).run();
        if (created_conversation) await db.prepare('DELETE FROM nexus_conversations WHERE id = ?').bind(conversation_id).run();
        return json({ pending_payouts: true, conversation_id: created_conversation ? null : conversation_id, engine: ENGINE_INFO, interpretation, progress, result: null, action: null });
    }

    const assistant_id = makeId('msg');
    const assistant_at = now();
    const task_payload = { interpretation, progress, result, action };
    const task_json = JSON.stringify(task_payload);
    await db
        .prepare("INSERT INTO nexus_messages (id, conversation_id, loginid, role, content, engine, task_json, created_at) VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?)")
        .bind(assistant_id, conversation_id, user.loginid, response_text, ENGINE_INFO.engine, task_json, assistant_at)
        .run();
    await db.prepare('UPDATE nexus_conversations SET updated_at = ? WHERE id = ? AND loginid = ?').bind(assistant_at, conversation_id, user.loginid).run();
    await logAudit(db, user.loginid, 'command', { conversation_id, intent: interpretation.intent, supported: interpretation.supported });

    return json({
        conversation_id,
        engine: ENGINE_INFO,
        interpretation,
        progress,
        result,
        action,
        message: {
            id: assistant_id,
            role: 'assistant',
            content: response_text,
            model: ENGINE_INFO.provider_id,
            model_name: ENGINE_INFO.provider,
            engine: ENGINE_INFO.engine,
            task: task_payload,
            created_at: assistant_at,
        },
    });
}

async function handleStatus(context) {
    const { env } = context;
    let deriv = { status: 'AUTHENTICATION_REQUIRED', error: 'Sign in with Deriv to connect the account.', account: null };
    const auth = await authenticate(context, false);
    if (auth.error && auth.error instanceof Response) {
        deriv = { status: 'ERROR', error: 'Deriv authentication is required.', account: null };
    } else if (auth.error) {
        deriv = { status: 'AUTHENTICATION_REQUIRED', error: auth.error, account: null };
    } else if (auth.user) {
        const user = auth.user;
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
    const db = getNexusDb(env);
    if (db) {
        await ensureNexusSchema(db);
        try {
            await db.prepare('SELECT COUNT(*) AS total FROM nexus_strategies WHERE loginid = ?').bind(auth.user?.loginid || '__none__').first();
            database = { status: 'CONNECTED', error: null };
        } catch (error) {
            const text = error instanceof Error ? error.message : '';
            database = { status: 'ERROR', error: /no such table/i.test(text) ? 'Apply migrations/0003_nexus.sql to the NEXUS database.' : text || 'The NEXUS database query failed.' };
        }
    } else {
        database = { status: 'DISCONNECTED', error: 'Bind a D1 database as NEXUS_DB (or ASTRA_DB / MARKETPLACE_DB) and apply migrations/0003_nexus.sql.' };
    }

    const engine_ready = deriv.status === 'CONNECTED' && market_data.status === 'CONNECTED' && database.status === 'CONNECTED';
    return json({
        provider: ENGINE_INFO.provider,
        provider_id: ENGINE_INFO.provider_id,
        api: ENGINE_INFO.api,
        engine: ENGINE_INFO,
        external_ai: false,
        ai_provider_required: false,
        ai_api_key_required: false,
        model: {
            configured_id: ENGINE_INFO.engine,
            name: 'NEXUS AI — Autonomous Trading Intelligence',
            returned_id: null,
            status: 'CONNECTED',
            http_status: null,
            error: null,
            error_code: null,
        },
        deriv,
        market_data,
        database,
        execution: {
            status: engine_ready ? 'READY' : 'NOT_READY',
            engine: 'Browser real-time execution engine (shared Deriv WebSocket)',
            note: engine_ready ? null : 'NEXUS needs the Deriv account, market data and the NEXUS database to be connected before autonomous trading.',
        },
        last_successful_ai_request: null,
        usage: null,
        server_time: now(),
    });
}

async function handleAuthorize(context, user) {
    const { body, error } = await readJson(context.request);
    if (error) return fail(error);
    const db = getNexusDb(context.env);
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
    if (!CONTRACT_TYPES.includes(contract_type)) return deny('CONTRACT_TYPE', `The contract type ${contract_type || '(empty)'} is not supported by NEXUS.`);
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
    const hard_max = Number(context.env.NEXUS_HARD_MAX_STAKE || context.env.ASTRA_HARD_MAX_STAKE) > 0 ? Number(context.env.NEXUS_HARD_MAX_STAKE || context.env.ASTRA_HARD_MAX_STAKE) : HARD_MAX_STAKE_DEFAULT;
    if (!(stake > 0) || !Number.isFinite(stake)) return deny('STAKE', 'The stake must be a positive number.');
    if (!(max_stake > 0) || stake > max_stake) return deny('MAX_STAKE', 'The stake is above the configured maximum stake.');
    if (stake > hard_max) return deny('HARD_STAKE_LIMIT', `The stake is above the server safety limit of ${hard_max} ${account_currency}.`);
    checks.push({ code: 'STAKE', ok: true, message: `Stake ${stake} ${account_currency} is within the configured and server limits.` });

    const balance = Number(account.balance) || 0;
    const max_balance_percent = Number(body.max_balance_percent);
    if (Number.isFinite(max_balance_percent) && max_balance_percent > 0 && stake > (balance * max_balance_percent) / 100) {
        return deny('MAX_BALANCE_PERCENT', `The stake is above ${max_balance_percent}% of the available balance.`);
    }
    if (balance < stake) return deny('INSUFFICIENT_BALANCE', `Available balance ${balance} ${account_currency} is less than the stake ${stake} ${account_currency}.`);
    const open_positions = Math.max(0, Math.round(Number(body.open_positions) || 0));
    const max_open = Math.max(1, Math.min(10, Math.round(Number(body.max_open_contracts) || 1)));
    if (open_positions >= max_open) return deny('MAX_OPEN_CONTRACTS', `The maximum of ${max_open} open contracts is already reached.`);
    const open_exposure = Math.max(0, Number(body.open_exposure) || 0);
    const max_exposure = Number(body.max_exposure);
    if (Number.isFinite(max_exposure) && max_exposure > 0 && open_exposure + stake > max_exposure) {
        return deny('MAX_SESSION_EXPOSURE', `Open exposure plus this stake is above the session exposure limit (${max_exposure} ${account_currency}).`);
    }
    if (open_exposure + stake > balance) return deny('MAX_EXPOSURE', 'Open exposure plus this stake is above the available balance.');
    checks.push({ code: 'BALANCE_AND_EXPOSURE', ok: true, message: 'Balance and exposure allow this trade.' });

    const expires_at = Number(body.expires_at);
    const time_now = now();
    if (!Number.isFinite(expires_at) || expires_at <= time_now) return deny('STALE_SIGNAL', 'The trading signal expired before the purchase. A fresh signal is required.');
    if (expires_at - time_now > 15000) return deny('SIGNAL_EXPIRY', 'The signal expiry is too far in the future.');
    checks.push({ code: 'SIGNAL_FRESHNESS', ok: true, message: 'The signal is fresh.' });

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
    const max_consecutive_losses = Math.max(0, Math.round(Number(body.max_consecutive_losses) || 0));
    const consecutive_losses = Math.max(0, Math.round(Number(body.consecutive_losses) || 0));
    if (max_consecutive_losses > 0 && consecutive_losses >= max_consecutive_losses) {
        return deny('MAX_CONSECUTIVE_LOSSES', `${max_consecutive_losses} consecutive losses reached.`);
    }
    const max_trades = Math.max(0, Math.round(Number(body.max_trades) || 0));
    const trades_done = Math.max(0, Math.round(Number(body.trades_done) || 0));
    if (max_trades > 0 && trades_done >= max_trades) return deny('MAX_TRADES', `The session trade limit (${max_trades}) was reached.`);
    checks.push({ code: 'RISK_LIMITS', ok: true, message: 'Daily, session, streak, trade-count, stop-loss and take-profit limits allow this trade.' });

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
            autonomous: body.autonomous === true,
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
    const db = getNexusDb(context.env);
    if (method === 'GET') {
        const limit = Math.min(200, Math.max(1, Math.round(Number(new URL(context.request.url).searchParams.get('limit')) || 50)));
        const result = await db.prepare('SELECT * FROM nexus_trades WHERE loginid = ? ORDER BY created_at DESC LIMIT ?').bind(user.loginid, limit).all();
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
    const existing = await db.prepare('SELECT * FROM nexus_trades WHERE loginid = ? AND contract_id = ?').bind(user.loginid, contract_id).first();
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
                .prepare('UPDATE nexus_trades SET latency_json = ?, telemetry_json = ?, error = ?, updated_at = ? WHERE id = ? AND loginid = ?')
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
                .prepare("UPDATE nexus_trades SET status = 'settled', profit = ?, payout = ?, latency_json = ?, telemetry_json = ?, settled_at = ?, updated_at = ? WHERE id = ? AND loginid = ? AND status = 'open'")
                .bind(profit, payout, latency_json, telemetry_json, timestamp, timestamp, existing.id, user.loginid)
                .run();
            await logAudit(db, user.loginid, 'trade_settled', { contract_id, profit, payout });
        }
        return json({ trade: shapeTrade(await db.prepare('SELECT * FROM nexus_trades WHERE id = ?').bind(existing.id).first()), idempotent: false });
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
            `INSERT INTO nexus_trades (id, loginid, contract_id, signal_id, strategy_id, symbol, contract_type, stake, currency, status, payout, profit,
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
    const row = await db.prepare('SELECT * FROM nexus_trades WHERE id = ?').bind(id).first();
    return json({ trade: shapeTrade(row), idempotent: false }, 201);
}

const shapeSession = row =>
    row
        ? {
              id: row.id,
              loginid: row.loginid,
              strategy_id: row.strategy_id,
              symbol: row.symbol,
              contract_type: row.contract_type,
              mode: row.mode,
              account_type: row.account_type,
              is_demo: Boolean(row.is_demo),
              status: row.status,
              reason: row.reason,
              config: safeJson(row.config_json, {}),
              started_at: Number(row.started_at),
              ended_at: row.ended_at === null || row.ended_at === undefined ? null : Number(row.ended_at),
              updated_at: Number(row.updated_at),
          }
        : null;

async function handle(context, path, method) {
    const { request, env } = context;
    const segments = path.split('/').filter(Boolean).map(segment => decodeURIComponent(segment));
    const db = getNexusDb(env);
    if (db) await ensureNexusSchema(db);

    if (segments[0] === 'meta' && method === 'GET') {
        return json({
            ...ENGINE_INFO,
            contract_types: CONTRACT_TYPES,
            entry_condition_kinds: ENTRY_CONDITION_KINDS,
            supported_commands: SUPPORTED_COMMANDS,
            ai_api_key_required: false,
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
            const filtered = query ? symbols.filter(item => `${item.symbol} ${item.display_name} ${item.market} ${item.submarket}`.toLowerCase().includes(query)) : symbols;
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

    if (segments[0] === 'markets' && segments[1] === 'analyse' && method === 'POST') {
        const { body, error } = await readJson(request);
        if (error) return fail(error);
        const parsed_contract = body.contract_type ? parseContractInput(body, { allow_open_barrier: true }) : {};
        if (parsed_contract.error) return fail(parsed_contract.error, 422, { code: 'CONTRACT_INVALID' });
        try {
            const analysis = await runMarketAnalysis(context, user, {
                symbols: Array.isArray(body.symbols) ? body.symbols : null,
                contract: parsed_contract.contract || null,
                tick_count: body.tick_count,
            });
            await logAudit(db, user.loginid, 'market_analysis', { markets: analysis.markets_examined, contract: parsed_contract.contract || null });
            return json({ analysis, summary: summariseAnalysis(analysis, 20) });
        } catch (analysis_error) {
            return fail(analysis_error instanceof Error ? analysis_error.message : 'The market analysis failed.', 422, { code: 'ANALYSIS_FAILED' });
        }
    }

    if (segments[0] === 'autonomous' && segments[1] === 'plan' && method === 'POST') {
        const { body, error } = await readJson(request);
        if (error) return fail(error);
        const parsed_contract = body.contract_type ? parseContractInput(body, { allow_open_barrier: true }) : {};
        if (parsed_contract.error) return fail(parsed_contract.error, 422, { code: 'CONTRACT_INVALID' });
        const missing = requireDb(env);
        if (missing) return missing;
        try {
            const plan = await buildAutonomousPlan(context, user, { ...body, contract: parsed_contract.contract || null });
            await logAudit(db, user.loginid, 'autonomous_plan', {
                plan: plan.plan ? { strategy_id: plan.plan.strategy.id, symbol: plan.plan.market, contract: plan.plan.contract } : null,
                reason: plan.reason,
            });
            return json(plan);
        } catch (plan_error) {
            return fail(plan_error instanceof Error ? plan_error.message : 'The autonomous plan could not be built.', 422, { code: 'PLAN_FAILED' });
        }
    }

    if (segments[0] === 'conversations') {
        const missing = requireDb(env);
        if (missing) return missing;
        if (segments.length === 1 && method === 'GET') {
            const result = await db.prepare('SELECT id, title, created_at, updated_at FROM nexus_conversations WHERE loginid = ? ORDER BY updated_at DESC LIMIT 50').bind(user.loginid).all();
            return json({ conversations: result.results || [] });
        }
        if (segments[1] && segments.length === 2 && method === 'GET') {
            const conversation = await db.prepare('SELECT id, title, created_at, updated_at FROM nexus_conversations WHERE id = ? AND loginid = ?').bind(segments[1], user.loginid).first();
            if (!conversation) return fail('Conversation not found.', 404);
            const messages = await db
                .prepare('SELECT id, role, content, engine, task_json, created_at FROM nexus_messages WHERE conversation_id = ? AND loginid = ? ORDER BY created_at ASC LIMIT 200')
                .bind(segments[1], user.loginid)
                .all();
            return json({
                conversation,
                messages: (messages.results || []).map(row => ({
                    id: row.id,
                    role: row.role,
                    content: row.content,
                    engine: row.engine,
                    model: row.engine,
                    task: safeJson(row.task_json, {}),
                    created_at: Number(row.created_at),
                })),
            });
        }
        if (segments[1] && segments.length === 2 && method === 'DELETE') {
            await db.batch([
                db.prepare('DELETE FROM nexus_messages WHERE conversation_id = ? AND loginid = ?').bind(segments[1], user.loginid),
                db.prepare('DELETE FROM nexus_conversations WHERE id = ? AND loginid = ?').bind(segments[1], user.loginid),
            ]);
            return json({ message: 'Conversation deleted.' });
        }
    }

    if (segments[0] === 'strategies') {
        const missing = requireDb(env);
        if (missing) return missing;
        if (segments.length === 1 && method === 'GET') {
            const result = await db.prepare('SELECT * FROM nexus_strategies WHERE loginid = ? ORDER BY updated_at DESC LIMIT 100').bind(user.loginid).all();
            return json({ strategies: (result.results || []).map(shapeStrategy) });
        }
        if (segments.length === 1 && method === 'POST') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const saved = await saveStrategy(db, user.loginid, body);
            if (!saved.ok) return fail(saved.errors.join(' '), 422, { code: 'STRATEGY_INVALID', errors: saved.errors });
            return json({ strategy: saved.strategy }, saved.strategy.version === '1.0.0' ? 201 : 200);
        }
        if (segments[1] === 'generate' && segments.length === 2 && method === 'POST') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const parsed_contract = parseContractInput(body);
            if (parsed_contract.error) return fail(parsed_contract.error, 422, { code: 'CONTRACT_INVALID' });
            if (!parsed_contract.contract) return fail('A contract_type is required to generate a candidate strategy.', 422, { code: 'CONTRACT_REQUIRED' });
            const symbol = cleanText(body.market || body.symbol, 24).toUpperCase();
            if (!symbol) return fail('A market symbol is required.', 422, { code: 'MARKET_REQUIRED' });
            let recovery = null;
            if (body.recovery_contract_type) {
                const parsed_recovery = parseContractInput({ contract_type: body.recovery_contract_type, barrier: body.recovery_barrier });
                if (parsed_recovery.error) return fail(parsed_recovery.error, 422, { code: 'RECOVERY_INVALID' });
                recovery = parsed_recovery.contract;
            }
            try {
                await verifyMarketSupport(context, symbol, parsed_contract.contract.contract_type);
            } catch (market_error) {
                return fail(market_error instanceof Error ? market_error.message : 'The market or contract is not available.', 422, { code: 'MARKET_UNAVAILABLE' });
            }
            const generated = generateStrategyFromRules({
                market: symbol,
                contract: parsed_contract.contract,
                recovery,
                tick_count: Number(body.tick_count) || 2000,
                initial_stake: body.initial_stake,
                max_stake: body.max_stake,
                risk_limits: body.risk_limits || {},
                ...(cleanText(body.name, 80) ? { name: cleanText(body.name, 80) } : {}),
            });
            const saved = await saveStrategy(db, user.loginid, generated);
            if (!saved.ok) return fail(saved.errors.join(' '), 422, { code: 'STRATEGY_INVALID', errors: saved.errors });
            return json({ strategy: saved.strategy, generated: true }, 201);
        }
        if (segments[1] && segments.length === 2 && method === 'GET') {
            const row = await db.prepare('SELECT * FROM nexus_strategies WHERE id = ? AND loginid = ?').bind(segments[1], user.loginid).first();
            if (!row) return fail('Strategy not found.', 404);
            const versions = await db.prepare('SELECT id, version, snapshot_json, created_at FROM nexus_strategy_versions WHERE strategy_id = ? AND loginid = ? ORDER BY created_at DESC LIMIT 30').bind(segments[1], user.loginid).all();
            const backtests = await db.prepare('SELECT * FROM nexus_backtests WHERE strategy_id = ? AND loginid = ? ORDER BY created_at DESC LIMIT 20').bind(segments[1], user.loginid).all();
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
            const result = await db.prepare('SELECT * FROM nexus_backtests WHERE loginid = ? ORDER BY created_at DESC LIMIT 100').bind(user.loginid).all();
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

    if (segments[0] === 'signals') {
        const missing = requireDb(env);
        if (missing) return missing;
        if (segments.length === 1 && method === 'GET') {
            const result = await db.prepare('SELECT * FROM nexus_signals WHERE loginid = ? ORDER BY created_at DESC LIMIT 50').bind(user.loginid).all();
            return json({ signals: (result.results || []).map(shapeSignal) });
        }
        if (segments.length === 1 && method === 'POST') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const strategy_id = cleanText(body.strategy_id, 80);
            if (!strategy_id) return fail('strategy_id is required.');
            const strategy_row = await db.prepare('SELECT * FROM nexus_strategies WHERE id = ? AND loginid = ?').bind(strategy_id, user.loginid).first();
            if (!strategy_row) return fail('Strategy not found for this account.', 404);
            const strategy = shapeStrategy(strategy_row);
            if (strategy.status !== 'approved') return fail('Only a strategy approved by an unseen-data backtest can produce a trading signal.', 422, { code: 'STRATEGY_NOT_APPROVED' });
            const account_currency = String(user.account.currency || '').toUpperCase();
            const prediction = strategy.barrier === null ? null : String(strategy.barrier);
            const id = makeId('sig');
            const created_at = now();
            const stake = Number(body.stake ?? strategy.stake_config.initial_stake);
            if (!(stake > 0) || stake > Number(strategy.stake_config.max_stake)) {
                return fail(`Stake must be greater than 0 and no more than the strategy maximum (${strategy.stake_config.max_stake}).`, 422);
            }
            await db
                .prepare(
                    `INSERT INTO nexus_signals (id, loginid, strategy_id, symbol, contract_type, prediction, duration, duration_unit, stake, currency, evidence_json,
                        estimated_probability, confidence, risk_json, expires_at, status, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 't', ?, ?, ?, NULL, NULL, ?, ?, 'pending_execution', ?)`
                )
                .bind(
                    id,
                    user.loginid,
                    strategy_id,
                    strategy.market,
                    strategy.contract_type,
                    prediction,
                    Math.max(1, Math.round(Number(strategy.exit_conditions?.duration_ticks) || 1)),
                    stake,
                    account_currency,
                    JSON.stringify({ evidence: strategy.validation_results || {}, entry_conditions: strategy.entry_conditions }),
                    JSON.stringify({ risk_assessment: 'NEXUS checks every risk limit independently before each purchase.' }),
                    created_at + 30000,
                    created_at
                )
                .run();
            const row = await db.prepare('SELECT * FROM nexus_signals WHERE id = ?').bind(id).first();
            await logAudit(db, user.loginid, 'signal_generated', { signal_id: id, strategy_id });
            return json({ signal: shapeSignal(row), note: 'This is a recommendation. No purchase was sent.' }, 201);
        }
    }

    if (segments[0] === 'trades') {
        const missing = requireDb(env);
        if (missing) return missing;
        return handleTrades(context, user, method);
    }

    if (segments[0] === 'sessions') {
        const missing = requireDb(env);
        if (missing) return missing;
        if (segments.length === 1 && method === 'GET') {
            const result = await db.prepare('SELECT * FROM nexus_sessions WHERE loginid = ? ORDER BY started_at DESC LIMIT 50').bind(user.loginid).all();
            return json({ sessions: (result.results || []).map(shapeSession) });
        }
        if (segments.length === 1 && method === 'POST') {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const timestamp = now();
            const id = makeId('ses');
            const is_demo = Boolean(body.is_demo);
            if (!is_demo && body.real_authorized !== true) {
                return fail('A real-account session needs explicit real-account authorization.', 422, { code: 'REAL_AUTHORIZATION_REQUIRED' });
            }
            await db
                .prepare(
                    `INSERT INTO nexus_sessions (id, loginid, strategy_id, symbol, contract_type, mode, account_type, is_demo, status, reason, config_json, started_at, ended_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'started', NULL, ?, ?, NULL, ?)`
                )
                .bind(
                    id,
                    user.loginid,
                    cleanText(body.strategy_id, 80) || null,
                    cleanText(body.symbol, 24).toUpperCase() || null,
                    cleanText(body.contract_type, 24).toUpperCase() || null,
                    ['autonomous', 'manual'].includes(body.mode) ? body.mode : 'autonomous',
                    is_demo ? 'demo' : 'real',
                    is_demo ? 1 : 0,
                    JSON.stringify(body.config && typeof body.config === 'object' ? body.config : {}),
                    timestamp,
                    timestamp
                )
                .run();
            await logAudit(db, user.loginid, 'session_started', { session_id: id, symbol: body.symbol || null, is_demo });
            return json({ session: shapeSession(await db.prepare('SELECT * FROM nexus_sessions WHERE id = ?').bind(id).first()) }, 201);
        }
        if (segments[1] && segments.length === 2 && (method === 'PATCH' || method === 'PUT' || method === 'POST')) {
            const { body, error } = await readJson(request);
            if (error) return fail(error);
            const existing = await db.prepare('SELECT * FROM nexus_sessions WHERE id = ? AND loginid = ?').bind(segments[1], user.loginid).first();
            if (!existing) return fail('Session not found.', 404);
            const status = ['stopped', 'paused', 'running', 'completed', 'error'].includes(body.status) ? body.status : existing.status;
            const reason = cleanText(body.reason, 300) || existing.reason;
            const timestamp = now();
            const ended_at = status === 'stopped' || status === 'completed' || status === 'error' ? timestamp : null;
            await db
                .prepare('UPDATE nexus_sessions SET status = ?, reason = ?, ended_at = COALESCE(?, ended_at), updated_at = ? WHERE id = ? AND loginid = ?')
                .bind(status, reason, ended_at, timestamp, segments[1], user.loginid)
                .run();
            await logAudit(db, user.loginid, 'session_updated', { session_id: segments[1], status, reason });
            return json({ session: shapeSession(await db.prepare('SELECT * FROM nexus_sessions WHERE id = ?').bind(segments[1]).first()) });
        }
    }

    if (segments[0] === 'audit-logs' && segments.length === 1 && method === 'GET') {
        const missing = requireDb(env);
        if (missing) return missing;
        const limit = Math.min(200, Math.max(1, Math.round(Number(new URL(request.url).searchParams.get('limit')) || 100)));
        const result = await db.prepare('SELECT * FROM nexus_audit_logs WHERE loginid = ? ORDER BY created_at DESC LIMIT ?').bind(user.loginid, limit).all();
        return json({
            logs: (result.results || []).map(row => ({ id: row.id, action: row.action, detail: safeJson(row.detail_json, {}), created_at: Number(row.created_at) })),
        });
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
            const result = await db.prepare('SELECT * FROM nexus_risk_events WHERE loginid = ? ORDER BY created_at DESC LIMIT 100').bind(user.loginid).all();
            return json({ events: (result.results || []).map(row => ({ id: row.id, kind: row.kind, detail: safeJson(row.detail_json, {}), created_at: Number(row.created_at) })) });
        }
    }

    if (segments[0] === 'usage' && segments.length === 1 && method === 'GET') {
        const missing = requireDb(env);
        if (missing) return missing;
        return json({
            totals: { requests: 0, input_tokens: 0, output_tokens: 0, cached_tokens: 0, estimated_cost_usd: 0 },
            recent: [],
            pricing_note: 'NEXUS AI runs in this application. It uses no external AI provider, API key or paid model, so external AI usage and cost are zero.',
        });
    }

    if (segments[0] === 'trade' && segments[1] === 'authorize' && method === 'POST') {
        return handleAuthorize(context, user);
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
                'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
                'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Nexus-Account,X-Astra-Account',
                'Access-Control-Max-Age': '86400',
            },
        });
    }
    // Optional real Deriv market data supplied by the browser (see the helper
    // notes above). Bounded and validated; never required.
    context.payout_pending = [];
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
        try {
            const raw_body = await request.clone().text();
            if (raw_body && raw_body.length <= 3000000) {
                const parsed = JSON.parse(raw_body);
                if (parsed && typeof parsed === 'object' && parsed.market_data && typeof parsed.market_data === 'object') {
                    context.market_data = shapeMarketDataPack(parsed.market_data);
                }
            }
        } catch {
            // No body, or JSON that readJson will report. No supplied data.
        }
    }
    try {
        const response = await handle(context, path, method);
        if (context.payout_pending.length && response && (response.headers.get('content-type') || '').includes('application/json')) {
            try {
                const data = await response.clone().json();
                if (data && typeof data === 'object' && !Array.isArray(data)) {
                    data.payout_pending = context.payout_pending;
                    return json(data, response.status);
                }
            } catch {
                // Keep the original response when it is not plain JSON.
            }
        }
        return response;
    } catch (error) {
        console.error(`[nexus] ${method} ${path} failed:`, error?.message || error);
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
                        ? 'The NEXUS database is missing a table. Apply migrations/0003_nexus.sql.'
                        : code === 'DB_QUERY_MISMATCH'
                          ? 'A database query did not match its parameters. This is a server bug, not your data.'
                          : 'NEXUS had an unexpected server error. The real cause was written to the server log.',
                code,
            },
            500
        );
    }
}

export { handleStatus, interpretCommand, analyseTicks, marketStudy, defaultEntryCondition };
