/** @jest-environment node */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { onRequest } from '../[[path]].js';

class FakeD1 {
    constructor() {
        this.db = new DatabaseSync(':memory:');
        this.db.exec(fs.readFileSync(path.resolve(process.cwd(), 'migrations/0003_nexus.sql'), 'utf8'));
    }

    prepare(sql) {
        const db = this.db;
        let params = [];
        return {
            bind(...args) {
                params = args.map(value => (value === undefined ? null : typeof value === 'boolean' ? (value ? 1 : 0) : value));
                return this;
            },
            async first() {
                return db.prepare(sql).get(...params);
            },
            async all() {
                return { results: db.prepare(sql).all(...params) };
            },
            async run() {
                db.prepare(sql).run(...params);
                return { success: true };
            },
        };
    }

    async batch(statements) {
        for (const statement of statements) await statement.run();
    }
}

const BIASED_CYCLE = [7, 8, 9, 7, 8, 9, 7, 8, 9, 3];

const makeSocketFactory = () => {
    let proposal_seq = 0;
    return () => {
        const listeners = {};
        return {
            readyState: 1,
            addEventListener(type, fn) {
                listeners[type] = listeners[type] || [];
                listeners[type].push(fn);
            },
            send(data) {
                const request = JSON.parse(data);
                setTimeout(() => {
                    let reply;
                    if (request.active_symbols) {
                        reply = {
                            active_symbols: [
                                { symbol: 'R_100', display_name: 'Volatility 100 Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.01, exchange_is_open: 1 },
                                { symbol: 'R_75', display_name: 'Volatility 75 Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.0001, exchange_is_open: 1 },
                                { symbol: 'JD100', display_name: 'Jump 100 Index', market: 'synthetic_index', submarket: 'jump_index', pip: 0.01, exchange_is_open: 0 },
                            ],
                        };
                    } else if (request.contracts_for) {
                        reply = {
                            contracts_for: {
                                available:
                                    request.contracts_for === 'R_75'
                                        ? [{ contract_type: 'CALL' }, { contract_type: 'PUT' }]
                                        : [{ contract_type: 'DIGITOVER' }, { contract_type: 'DIGITUNDER' }, { contract_type: 'DIGITEVEN' }, { contract_type: 'DIGITMATCH' }],
                            },
                        };
                    } else if (request.ticks_history) {
                        const count = Math.max(400, Math.min(5000, Number(request.count) || 600));
                        const prices = [];
                        const times = [];
                        for (let index = 0; index < count; index += 1) {
                            const digit = BIASED_CYCLE[index % BIASED_CYCLE.length];
                            prices.push(Number((100 + digit * 0.01).toFixed(2)));
                            times.push(1700000000 + index);
                        }
                        reply = { history: { prices, times } };
                    } else if (request.proposal) {
                        proposal_seq += 1;
                        reply = { proposal: { id: `pub-${proposal_seq}`, ask_price: 1, payout: 1.9 } };
                    } else {
                        reply = {};
                    }
                    reply.req_id = request.req_id;
                    (listeners.message || []).forEach(fn => fn({ data: JSON.stringify(reply) }));
                    (listeners.close || []).forEach(fn => fn({}));
                }, 0);
            },
            close() {},
        };
    };
};

const derivFetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
        data: [
            { account_id: 'VRTC1', currency: 'USD', balance: 1000, account_type: 'demo', group: 'row', status: 'active' },
            { account_id: 'CR100', currency: 'USD', balance: 50, account_type: 'real', group: 'row', status: 'active' },
        ],
    }),
}));

const makeContext = ({ path = '', method = 'GET', body, env, token = 'token-123', account = 'VRTC1', socket_factory = makeSocketFactory(), deriv_fetch = derivFetch }) => ({
    deriv_socket_factory: socket_factory,
    request: new Request(`https://example.test/api/nexus/${path}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(account ? { 'X-Nexus-Account': account } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params: { path: path.split('/').filter(Boolean) },
    env,
    deriv_fetch,
});

const call = async options => {
    const response = await onRequest(makeContext(options));
    const payload = await response.json();
    return { status: response.status, payload };
};

describe('NEXUS backend API with real SQLite schema', () => {
    let db;
    let env;

    beforeEach(() => {
        db = new FakeD1();
        env = {
            NEXUS_DB: db,
            DERIV_WS_APP_ID: '1089',
        };
        jest.clearAllMocks();
    });

    it('reports an inbuilt engine with no external AI provider and no API key requirement', async () => {
        const status = await call({ path: 'status', env, token: '', account: '' });
        expect(status.status).toBe(200);
        expect(status.payload).toMatchObject({
            provider: 'NEXUS AI',
            provider_id: 'nexus-inbuilt',
            external_ai: false,
            ai_provider_required: false,
            ai_api_key_required: false,
        });
        expect(status.payload.model.status).toBe('CONNECTED');
        expect(status.payload.deriv.status).toBe('AUTHENTICATION_REQUIRED');
        expect(status.payload.execution.status).toBe('NOT_READY');
        expect(status.payload.usage).toBeNull();

        const ready = await call({ path: 'status', env });
        expect(ready.payload.deriv.status).toBe('CONNECTED');
        expect(ready.payload.market_data.status).toBe('CONNECTED');
        expect(ready.payload.database.status).toBe('CONNECTED');
        expect(ready.payload.execution.status).toBe('READY');

        const meta = await call({ path: 'meta', env, token: '', account: '' });
        expect(meta.payload).toMatchObject({ provider: 'NEXUS AI', external_ai: false, ai_api_key_required: false });
        expect(meta.payload.supported_commands.length).toBeGreaterThan(5);
    });

    it('requires authentication and a bound database for chat', async () => {
        expect((await call({ path: 'chat', method: 'POST', env, token: '', body: { message: 'hi' } })).status).toBe(401);
        const no_db = await call({ path: 'chat', method: 'POST', env: { ...env, NEXUS_DB: undefined, ASTRA_DB: undefined, MARKETPLACE_DB: undefined }, body: { message: 'hi' } });
        expect(no_db.status).toBe(503);
        expect(no_db.payload.code).toBe('DB_NOT_CONFIGURED');
    });

    it('interpreted a natural-language analysis command with real Deriv data and returns structured findings', async () => {
        const result = await call({ path: 'chat', method: 'POST', env, body: { message: 'Find the best market for Under 7.', tick_count: 600 } });
        expect(result.status).toBe(200);
        expect(result.payload.engine.provider_id).toBe('nexus-inbuilt');
        expect(result.payload.interpretation).toMatchObject({ supported: true, intent: 'analyse_markets' });
        expect(result.payload.interpretation.task.contract).toEqual({ contract_type: 'DIGITUNDER', barrier: 7 });
        expect(result.payload.progress.map(step => step.status)).toContain('done');
        expect(result.payload.message.content).toMatch(/NEXUS examined/i);
        expect(result.payload.message.content).toMatch(/not a prediction|not guarantee/i);
        // R_75 does not offer digit contracts in the fixture and must be skipped, not invented.
        expect(result.payload.result.skipped.map(item => item.symbol)).toContain('R_75');
        const examined = result.payload.result.examined;
        expect(examined.length).toBeGreaterThan(0);
        expect(examined[0]).toHaveProperty('contract_label');
        expect(examined[0]).toHaveProperty('sample_size');
        expect(examined[0]).toHaveProperty('payout_multiplier', 1.9);
        expect(examined[0].evidence).toBeDefined();
    });

    it('runs a backtest command end to end: generate strategy, save candidate, fetch real payout, validate and report', async () => {
        const result = await call({ path: 'chat', method: 'POST', env, body: { message: 'Backtest an Over 2 strategy using 10,000 ticks on R_100.' } });
        expect(result.status).toBe(200);
        expect(result.payload.interpretation.intent).toBe('backtest');
        expect(result.payload.interpretation.task.tick_count).toBe(10000);
        expect(result.payload.message.content).toMatch(/used 5000 instead of 10000/);
        expect(result.payload.message.content).toMatch(/Verdict: approved_candidate/);
        expect(result.payload.result.backtest.data_source.payout_source).toBe('deriv_proposal');
        expect(result.payload.result.backtest.data_source.payout_request.multiplier).toBe(1.9);
        expect(result.payload.result.backtest.data_source.tick_count).toBe(5000);
        expect(result.payload.result.backtest.validation.win_rate).toBe(1);
        expect(result.payload.result.strategy.status).toBe('approved');

        const strategies = await call({ path: 'strategies', env });
        expect(strategies.payload.strategies).toHaveLength(1);
        expect(strategies.payload.strategies[0]).toMatchObject({ status: 'approved', version: '1.0.0', market: 'R_100', contract_type: 'DIGITOVER' });
        const backtests = await call({ path: 'backtests', env });
        expect(backtests.payload.backtests).toHaveLength(1);
        expect(backtests.payload.backtests[0]).toMatchObject({ verdict: 'approved_candidate', symbol: 'R_100' });

        const conversation = await call({ path: `conversations/${result.payload.conversation_id}`, env });
        expect(conversation.payload.messages.map(item => item.role)).toEqual(['user', 'assistant']);
        expect(conversation.payload.messages[1].engine).toBe('nexus-statistical-v1');
        expect(conversation.payload.messages[1].task.interpretation.intent).toBe('backtest');

        const usage = await call({ path: 'usage', env });
        expect(usage.payload.totals).toMatchObject({ requests: 0, input_tokens: 0, estimated_cost_usd: 0 });
        expect(usage.payload.pricing_note).toMatch(/no external AI provider/i);
        const audit = db.db.prepare('SELECT action FROM nexus_audit_logs ORDER BY created_at').all().map(row => row.action);
        expect(audit).toEqual(expect.arrayContaining(['command', 'strategy_created', 'backtest_run']));
    });

    it('creates a strategy with a recovery contract and refuses unsupported instructions honestly', async () => {
        const created = await call({ path: 'chat', method: 'POST', env, body: { message: 'Create a strategy that trades Over 2 and recovers with Under 7 after a loss on R_100.' } });
        expect(created.status).toBe(200);
        expect(created.payload.interpretation.intent).toBe('create_strategy');
        expect(created.payload.result.strategy.recovery_rules).toMatchObject({ enabled: true, contract_type: 'DIGITUNDER', barrier: 7, max_steps: 3 });
        expect(created.payload.result.strategy.status).toBe('approved');

        const unsupported = await call({ path: 'chat', method: 'POST', env, body: { message: 'Tell me a joke about trading.' } });
        expect(unsupported.payload.interpretation.supported).toBe(false);
        expect(unsupported.payload.message.content).toMatch(/not a general chatbot/i);
        expect(unsupported.payload.result).toBeNull();

        const missing = await call({ path: 'chat', method: 'POST', env, body: { message: 'Backtest a strategy using 500 ticks.' } });
        expect(missing.payload.interpretation.supported).toBe(false);
        expect(missing.payload.interpretation.missing.join(' ')).toMatch(/contract/i);
    });

    it('prepares a session from a sentence without starting it and never starts real trading from text', async () => {
        const demo = await call({ path: 'chat', method: 'POST', env, body: { message: 'Start autonomous demo trading with a maximum stake of $1 and a session loss limit of $10.' } });
        expect(demo.payload.interpretation.intent).toBe('start_session');
        expect(demo.payload.action).toMatchObject({ type: 'prepare_session', account_mode: 'demo', max_stake: 1, stop_loss: 10 });
        expect(demo.payload.message.content).toMatch(/No purchase was sent/i);
        expect(db.db.prepare('SELECT COUNT(*) AS count FROM nexus_trades').get().count).toBe(0);

        const real = await call({ path: 'chat', method: 'POST', env, body: { message: 'Start real trading with a stake of 5.' } });
        expect(real.payload.action).toMatchObject({ type: 'prepare_session', account_mode: 'real' });
        expect(real.payload.message.content).toMatch(/cannot start real-money trading from a sentence/i);

        const stop = await call({ path: 'chat', method: 'POST', env, body: { message: 'Stop trading immediately.' } });
        expect(stop.payload.action).toEqual({ type: 'stop' });
    });

    it('answers performance and explain commands from recorded account rows only', async () => {
        const empty = await call({ path: 'chat', method: 'POST', env, body: { message: "Show me today's performance." } });
        expect(empty.payload.result.trade_summary.realized_pnl).toBe(0);
        expect(empty.payload.message.content).toMatch(/Today: realised 0 USD/);

        await call({ path: 'chat', method: 'POST', env, body: { message: 'Backtest an Over 2 strategy on R_100 using 600 ticks.' } });
        const explain = await call({ path: 'chat', method: 'POST', env, body: { message: 'Explain why you selected this strategy.' } });
        expect(explain.payload.interpretation.intent).toBe('explain_selection');
        expect(explain.payload.result.backtest.verdict).toBe('approved_candidate');
        expect(explain.payload.message.content).toMatch(/Unseen validation/);
        expect(explain.payload.message.content).toMatch(/does not guarantee/i);
    });

    it('analyses real markets on request and builds an autonomous plan only from validation evidence', async () => {
        const analysis = await call({ path: 'markets/analyse', method: 'POST', env, body: { symbols: ['R_100', 'R_75'], contract_type: 'DIGITOVER', barrier: 2, tick_count: 600 } });
        expect(analysis.status).toBe(200);
        expect(analysis.payload.analysis.markets_examined).toBe(1);
        expect(analysis.payload.analysis.skipped.map(item => item.symbol)).toEqual(['R_75']);
        expect(analysis.payload.summary[0]).toMatchObject({ symbol: 'R_100', contract_label: 'Over 2', payout_multiplier: 1.9 });
        expect(analysis.payload.summary[0].sample_size).toBe(600);

        const plan = await call({ path: 'autonomous/plan', method: 'POST', env, body: { symbols: ['R_100'], tick_count: 600, backtest_tick_count: 600 } });
        expect(plan.status).toBe(200);
        expect(plan.payload.plan).not.toBeNull();
        expect(plan.payload.plan.market).toBe('R_100');
        expect(plan.payload.plan.strategy.status).toBe('approved');
        expect(plan.payload.plan.backtest.verdict).toBe('approved_candidate');
        expect(plan.payload.plan.strategy.strategy_id).toBeTruthy();
        expect(plan.payload.reason).toMatch(/not a guarantee/i);
    });

    it('saves, edits, generates and versions strategies for the Strategy Lab', async () => {
        const generated = await call({
            path: 'strategies/generate',
            method: 'POST',
            env,
            body: { market: 'R_100', contract_type: 'DIGITOVER', barrier: 2, recovery_contract_type: 'DIGITUNDER', recovery_barrier: 7, initial_stake: 1, max_stake: 4 },
        });
        expect(generated.status).toBe(201);
        expect(generated.payload.strategy).toMatchObject({ market: 'R_100', contract_type: 'DIGITOVER', status: 'candidate', version: '1.0.0' });
        expect(generated.payload.strategy.recovery_rules.contract_type).toBe('DIGITUNDER');

        const id = generated.payload.strategy.id;
        const edited = await call({
            path: 'strategies',
            method: 'POST',
            env,
            body: { ...generated.payload.strategy, strategy_id: id, stake_config: { initial_stake: 2, max_stake: 6 }, recovery_rules: { enabled: false, multiplier: 2, max_steps: 0 } },
        });
        expect(edited.status).toBe(200);
        expect(edited.payload.strategy.version).toBe('1.0.1');
        expect(edited.payload.strategy.status).toBe('candidate');
        expect(edited.payload.strategy.stake_config).toMatchObject({ initial_stake: 2, max_stake: 6 });

        const detail = await call({ path: `strategies/${id}`, env });
        expect(detail.payload.versions.length).toBe(2);

        const unsupported = await call({ path: 'strategies/generate', method: 'POST', env, body: { market: 'R_75', contract_type: 'DIGITOVER', barrier: 2 } });
        expect(unsupported.status).toBe(422);
        expect(unsupported.payload.error).toMatch(/does not offer/);

        const bad = await call({ path: 'strategies', method: 'POST', env, body: { name: 'x' } });
        expect(bad.status).toBe(422);
        expect(bad.payload.code).toBe('STRATEGY_INVALID');
    });

    it('isolates every account and never exposes another account’s rows', async () => {
        await call({ path: 'chat', method: 'POST', env, body: { message: 'Backtest an Over 2 strategy on R_100.' } });
        const other = await call({ path: 'strategies', env, token: 'token-123', account: 'CR100' });
        expect(other.payload.strategies).toEqual([]);
        const other_trades = await call({ path: 'trades', env, token: 'token-123', account: 'CR100' });
        expect(other_trades.payload.trades).toEqual([]);
    });

    it('records trades, prevents currency mismatch and keeps settled results immutable', async () => {
        const base = {
            contract_id: '777001',
            symbol: 'R_100',
            contract_type: 'DIGITOVER',
            stake: 1,
            currency: 'USD',
            status: 'open',
            execution_mode: 'super',
            latency: { total_execution_ms: 42.5 },
        };
        const opened = await call({ path: 'trades', method: 'POST', env, body: base, account: 'VRTC1' });
        expect(opened.status).toBe(201);
        expect(opened.payload.trade).toMatchObject({ contract_id: '777001', status: 'open', stake: 1, currency: 'USD' });

        const mismatch = await call({ path: 'trades', method: 'POST', env, body: { ...base, contract_id: '777002', currency: 'KES' }, account: 'VRTC1' });
        expect(mismatch.status).toBe(422);
        expect(mismatch.payload.code).toBe('CURRENCY_MISMATCH');

        const settled = await call({ path: 'trades', method: 'POST', env, body: { contract_id: '777001', status: 'settled', profit: 0.9, payout: 1.9 }, account: 'VRTC1' });
        expect(settled.status).toBe(200);
        expect(settled.payload.trade).toMatchObject({ status: 'settled', profit: 0.9, payout: 1.9 });
        const tamper = await call({ path: 'trades', method: 'POST', env, body: { contract_id: '777001', status: 'settled', profit: 50, payout: 51 }, account: 'VRTC1' });
        expect(tamper.status).toBe(409);
        expect(tamper.payload.code).toBe('SETTLED_TRADE_IMMUTABLE');

        const list = await call({ path: 'trades', env, account: 'VRTC1' });
        expect(list.payload.trades).toHaveLength(1);
        expect(list.payload.summary).toMatchObject({ realized_pnl: 0.9, today_realized_pnl: 0.9, currency: 'USD' });
    });

    it('independently enforces every risk limit before a purchase', async () => {
        const valid = {
            account_id: 'VRTC1',
            currency: 'USD',
            symbol: 'R_100',
            contract_type: 'DIGITOVER',
            barrier: 2,
            stake: 1,
            max_stake: 5,
            open_positions: 0,
            open_exposure: 0,
            max_open_contracts: 3,
            session_pnl: 0,
            daily_pnl: 0,
            daily_loss_limit: 50,
            stop_loss: 20,
            take_profit: 20,
            max_consecutive_losses: 5,
            consecutive_losses: 0,
            max_trades: 20,
            trades_done: 0,
            expires_at: Date.now() + 5000,
            real_authorized: false,
            strategy_id: 'str_1',
            signal_id: 'sig_1',
            execution_mode: 'super',
            autonomous: true,
        };
        const ok = await call({ path: 'trade/authorize', method: 'POST', env, body: valid });
        expect(ok.status).toBe(200);
        expect(ok.payload.authorized).toBe(true);
        expect(ok.payload.checks.map(item => item.code)).toEqual(
            expect.arrayContaining(['DERIV_AUTH', 'ACCOUNT_MATCH', 'CURRENCY', 'ACCOUNT_MODE', 'MARKET', 'CONTRACT', 'STAKE', 'SIGNAL_FRESHNESS', 'BALANCE_AND_EXPOSURE', 'RISK_LIMITS'])
        );

        const cases = [
            [{ expires_at: Date.now() - 1 }, 'STALE_SIGNAL'],
            [{ currency: 'KES' }, 'CURRENCY_MISMATCH'],
            [{ symbol: 'R_75' }, 'CONTRACT_UNAVAILABLE'],
            [{ stake: 6 }, 'MAX_STAKE'],
            [{ stake: 1, max_stake: 5, open_positions: 3 }, 'MAX_OPEN_CONTRACTS'],
            [{ open_exposure: 50, max_exposure: 50 }, 'MAX_SESSION_EXPOSURE'],
            [{ session_pnl: -25, stop_loss: 20 }, 'STOP_LOSS'],
            [{ session_pnl: 25, take_profit: 20 }, 'TAKE_PROFIT'],
            [{ consecutive_losses: 5, max_consecutive_losses: 5 }, 'MAX_CONSECUTIVE_LOSSES'],
            [{ trades_done: 20, max_trades: 20 }, 'MAX_TRADES'],
            [{ max_balance_percent: 0.05 }, 'MAX_BALANCE_PERCENT'],
        ];
        for (const [patch, code] of cases) {
            const denied = await call({ path: 'trade/authorize', method: 'POST', env, body: { ...valid, ...patch } });
            expect(denied.status).toBe(422);
            expect(denied.payload.code).toBe(code);
            expect(denied.payload.authorized).toBe(false);
        }
        // The daily loss limit is checked against the database's settled trades for today.
        await call({
            path: 'trades',
            method: 'POST',
            env,
            body: { contract_id: '880001', symbol: 'R_100', contract_type: 'DIGITOVER', stake: 60, currency: 'USD', status: 'settled', profit: -60, payout: 0 },
        });
        const daily = await call({ path: 'trade/authorize', method: 'POST', env, body: { ...valid, daily_loss_limit: 50 } });
        expect(daily.status).toBe(422);
        expect(daily.payload.code).toBe('MAX_DAILY_LOSS');

        const real = await call({ path: 'trade/authorize', method: 'POST', env, account: 'CR100', body: { ...valid, account_id: 'CR100', real_authorized: false } });
        expect(real.payload.code).toBe('REAL_AUTHORIZATION_REQUIRED');
        const real_ok = await call({ path: 'trade/authorize', method: 'POST', env, account: 'CR100', body: { ...valid, account_id: 'CR100', real_authorized: true, stake: 1, max_balance_percent: 50, balance_check: 50 } });
        expect(real_ok.status).toBe(200);
        expect(real_ok.payload.account).toMatchObject({ loginid: 'CR100', is_demo: false });

        const events = db.db.prepare('SELECT kind FROM nexus_risk_events').all();
        expect(events.length).toBeGreaterThanOrEqual(cases.length);
    });

    it('lists real Deriv symbols, validates trading config, records sessions and audit logs', async () => {
        const symbols = await call({ path: 'symbols', env });
        expect(symbols.payload.symbols.map(item => item.symbol)).toEqual(expect.arrayContaining(['R_100', 'R_75']));
        const bad = await call({ path: 'trading-config/validate', method: 'POST', env, body: { initial_stake: 5, max_stake: 1 } });
        expect(bad.status).toBe(422);
        expect(bad.payload.valid).toBe(false);

        const real_without_auth = await call({ path: 'sessions', method: 'POST', env, body: { symbol: 'R_100', contract_type: 'DIGITOVER', is_demo: false } });
        expect(real_without_auth.status).toBe(422);
        expect(real_without_auth.payload.code).toBe('REAL_AUTHORIZATION_REQUIRED');

        const session = await call({ path: 'sessions', method: 'POST', env, body: { symbol: 'R_100', contract_type: 'DIGITOVER', is_demo: true, mode: 'autonomous', config: { initial_stake: 1 } } });
        expect(session.status).toBe(201);
        const session_id = session.payload.session.id;
        const updated = await call({ path: `sessions/${session_id}`, method: 'PATCH', env, body: { status: 'stopped', reason: 'Take profit reached.' } });
        expect(updated.payload.session).toMatchObject({ status: 'stopped', reason: 'Take profit reached.' });
        const sessions = await call({ path: 'sessions', env });
        expect(sessions.payload.sessions).toHaveLength(1);

        const logs = await call({ path: 'audit-logs', env });
        expect(logs.payload.logs.map(item => item.action)).toEqual(expect.arrayContaining(['session_started', 'session_updated']));
    });

    it('analyses real browser-supplied Deriv data when the server has no Deriv socket access and asks only for the payout quotes it needs', async () => {
        const db = new FakeD1();
        const env = { NEXUS_DB: db };
        let socket_calls = 0;
        const blocked_socket = () => {
            socket_calls += 1;
            return { readyState: 1, addEventListener() {}, send() {}, close() {} };
        };
        const ticks = Array.from({ length: 600 }, (_, index) => [
            1700000000 + index,
            Number((100 + BIASED_CYCLE[index % BIASED_CYCLE.length] * 0.01).toFixed(2)),
        ]);
        const market_data = {
            // The browser can report the decimal count (2) instead of the pip size (0.01).
            symbols: [{ symbol: 'R_100', display_name: 'Volatility 100 Index', market: 'synthetic_index', submarket: 'random_index', pip: 2, exchange_is_open: true, is_trading_suspended: false }],
            ticks: { R_100: ticks },
            contracts: { R_100: [{ contract_type: 'DIGITOVER' }, { contract_type: 'DIGITUNDER' }, { contract_type: 'DIGITEVEN' }, { contract_type: 'DIGITMATCH' }] },
            payouts: {},
        };

        const first = await call({ path: 'markets/analyse', method: 'POST', env, body: { symbols: ['R_100'], tick_count: 500, market_data }, socket_factory: blocked_socket });
        expect(first.status).toBe(200);
        expect(first.payload.analysis.markets_examined).toBe(1);
        expect(first.payload.analysis.examined[0].tick_count).toBe(500);
        // pip 2 is read as 0.01, so the last price 100.03 gives digit 3.
        expect(first.payload.analysis.examined[0].analysis.latest_digit).toBe(3);
        expect(first.payload.payout_pending.length).toBeGreaterThan(0);
        expect(socket_calls).toBe(0);

        const pending = first.payload.payout_pending[0];
        expect(pending.symbol).toBe('R_100');
        const payouts = { [pending.key]: { multiplier: 1.9, ask_price: 1, payout: 1.9 } };
        const second = await call({
            path: 'markets/analyse',
            method: 'POST',
            env,
            body: { symbols: ['R_100'], tick_count: 500, market_data: { ...market_data, payouts } },
            socket_factory: blocked_socket,
        });
        expect(second.status).toBe(200);
        expect(second.payload.payout_pending).toBeUndefined();
        expect(second.payload.summary[0].payout_multiplier).toBeCloseTo(1.9, 3);
        expect(socket_calls).toBe(0);
    });

    it('keeps a chat reply pending (not saved) until browser payout quotes arrive, then completes it once', async () => {
        const db = new FakeD1();
        const env = { NEXUS_DB: db };
        const blocked_socket = () => ({ readyState: 1, addEventListener() {}, send() {}, close() {} });
        const ticks = Array.from({ length: 600 }, (_, index) => [
            1700000000 + index,
            Number((100 + BIASED_CYCLE[index % BIASED_CYCLE.length] * 0.01).toFixed(2)),
        ]);
        const market_data = {
            symbols: [
                { symbol: 'R_100', display_name: 'Volatility 100 Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.01, exchange_is_open: true, is_trading_suspended: false },
                { symbol: 'R_75', display_name: 'Volatility 75 Index', market: 'synthetic_index', submarket: 'random_index', pip: 0.0001, exchange_is_open: true, is_trading_suspended: false },
            ],
            ticks: { R_100: ticks, R_75: ticks },
            contracts: {
                R_100: [{ contract_type: 'DIGITOVER' }, { contract_type: 'DIGITUNDER' }, { contract_type: 'DIGITEVEN' }, { contract_type: 'DIGITMATCH' }],
                R_75: [{ contract_type: 'CALL' }, { contract_type: 'PUT' }],
            },
            payouts: {},
        };
        const message = 'Find the best market for Under 7.';
        const first = await call({ path: 'chat', method: 'POST', env, body: { message, market_data }, socket_factory: blocked_socket });
        expect(first.status).toBe(200);
        expect(first.payload.pending_payouts).toBe(true);
        expect(first.payload.payout_pending.length).toBeGreaterThan(0);

        const saved_after_first = db.db.prepare('SELECT COUNT(*) AS count FROM nexus_messages').get().count;
        expect(saved_after_first).toBe(0);

        const pending = first.payload.payout_pending[0];
        const payouts = { [pending.key]: { multiplier: 1.9, ask_price: 1, payout: 1.9 } };
        const second = await call({ path: 'chat', method: 'POST', env, body: { message, market_data: { ...market_data, payouts } }, socket_factory: blocked_socket });
        expect(second.status).toBe(200);
        expect(second.payload.pending_payouts).toBeUndefined();
        expect(second.payload.message.content.length).toBeGreaterThan(20);
        expect(second.payload.payout_pending).toBeUndefined();
        const saved_after_second = db.db.prepare('SELECT COUNT(*) AS count FROM nexus_messages').get().count;
        expect(saved_after_second).toBe(2);
    });
});
