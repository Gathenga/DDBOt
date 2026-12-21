/** @jest-environment node */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { onRequest } from '../[[path]].js';

class FakeD1 {
    constructor() {
        this.db = new DatabaseSync(':memory:');
        this.db.exec(fs.readFileSync(path.resolve(process.cwd(), 'migrations/0002_astra.sql'), 'utf8'));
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
                            ],
                        };
                    } else if (request.contracts_for) {
                        reply = {
                            contracts_for: {
                                available:
                                    request.contracts_for === 'R_75'
                                        ? [{ contract_type: 'CALL' }, { contract_type: 'PUT' }]
                                        : [{ contract_type: 'DIGITOVER' }, { contract_type: 'DIGITEVEN' }, { contract_type: 'DIGITMATCH' }],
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

const modelFetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ id: 'gpt-6.3-astra', owned_by: 'openai' }),
}));

const chatFetch = jest.fn(async (url, init) => {
    const body = JSON.parse(init.body);
    const input = Array.isArray(body.input) ? body.input : [];
    const tool_output = input.find(item => item.type === 'function_call_output');
    let output;
    if (!tool_output) {
        output = [
            {
                type: 'function_call',
                name: 'save_strategy',
                call_id: 'call_save',
                arguments: JSON.stringify({
                    name: 'Astra Over 2 momentum',
                    description: 'Buys DIGITOVER 2 when the observed digit is above 2, tested on unseen ticks with the real payout.',
                    market: 'R_100',
                    contract_type: 'DIGITOVER',
                    barrier: 2,
                    entry_conditions: { kind: 'digit_over', barrier: 2 },
                    exit_conditions: { duration_ticks: 1 },
                    stake_config: { initial_stake: 1, max_stake: 5 },
                    recovery_rules: { enabled: false },
                    risk_limits: { max_consecutive_losses: 5, max_trades_per_session: 20, max_open_contracts: 2 },
                }),
            },
        ];
    } else {
        const parsed = JSON.parse(tool_output.output);
        if (parsed.strategy) {
            output = [
                {
                    type: 'function_call',
                    name: 'run_backtest',
                    call_id: 'call_backtest',
                    arguments: JSON.stringify({ strategy_id: parsed.strategy.id, tick_count: 600 }),
                },
            ];
        } else {
            output = [
                {
                    type: 'message',
                    role: 'assistant',
                    content: [
                        {
                            type: 'output_text',
                            text: `Saved and tested ${parsed.backtest?.params?.strategy_snapshot?.name || 'the strategy'}. Verdict: ${parsed.backtest?.verdict}. Validation win rate ${(parsed.backtest?.validation?.win_rate * 100).toFixed(1)}% over ${parsed.backtest?.validation?.trades} trades. This is historical evidence, not a guarantee.`,
                        },
                    ],
                },
            ];
        }
    }
    return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
            id: `resp_${Math.random().toString(36).slice(2)}`,
            model: 'gpt-6.3-astra',
            output,
            usage: { input_tokens: 100, output_tokens: 40, input_tokens_details: { cached_tokens: 0 } },
        }),
    };
});

const makeContext = ({
    path = '',
    method = 'GET',
    body,
    env,
    token = 'token-123',
    account = 'VRTC1',
    openai_fetch,
    socket_factory = makeSocketFactory(),
    deriv_fetch = derivFetch,
}) => ({
    deriv_socket_factory: socket_factory,
    request: new Request(`https://example.test/api/astra/${path}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(account ? { 'X-Astra-Account': account } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params: { path: path.split('/').filter(Boolean) },
    env,
    openai_fetch,
    socket_factory,
    deriv_fetch,
});

const call = async (options) => {
    const response = await onRequest(makeContext(options));
    const payload = await response.json();
    return { status: response.status, payload };
};

describe('ASTRA backend API with real SQLite schema', () => {
    let db;
    let env;

    beforeEach(() => {
        db = new FakeD1();
        env = {
            ASTRA_DB: db,
            OPENAI_API_KEY: 'sk-test',
            OPENAI_MODEL: 'gpt-6.3-astra',
            DERIV_WS_APP_ID: '1089',
        };
        jest.clearAllMocks();
    });

    it('reports AUTHENTICATION_REQUIRED without an OpenAI key and never fakes CONNECTED', async () => {
        const result = await call({ path: 'status', env: { ...env, OPENAI_API_KEY: '' }, token: '', account: '', openai_fetch: modelFetch });
        expect(result.status).toBe(200);
        expect(result.payload.model.status).toBe('AUTHENTICATION_REQUIRED');
        expect(result.payload.model.returned_id).toBeNull();
        expect(result.payload.openai.status).toBe('AUTHENTICATION_REQUIRED');
        expect(result.payload.deriv.status).toBe('AUTHENTICATION_REQUIRED');
        expect(result.payload.execution.status).toBe('NOT_READY');
        expect(modelFetch).not.toHaveBeenCalled();
    });

    it('surfaces the real OpenAI model error and stops activation when the model is unavailable', async () => {
        const unavailable = jest.fn(async () => ({
            ok: false,
            status: 404,
            headers: { get: () => null },
            json: async () => ({ error: { message: 'The model gpt-6.3-astra does not exist or you do not have access to it.', code: 'model_not_found' } }),
        }));
        const result = await call({ path: 'status', env, openai_fetch: unavailable });
        expect(result.payload.model.status).toBe('MODEL_UNAVAILABLE');
        expect(result.payload.model.configured_id).toBe('gpt-6.3-astra');
        expect(result.payload.model.returned_id).toBeNull();
        expect(result.payload.model.error).toMatch(/does not exist or you do not have access/);
        expect(result.payload.execution.status).toBe('NOT_READY');
        expect(result.payload.deriv.status).toBe('CONNECTED');
        expect(result.payload.deriv.account).toMatchObject({ loginid: 'VRTC1', currency: 'USD', is_demo: true });
    });

    it('shows CONNECTED only after real OpenAI, Deriv and market-data checks succeed', async () => {
        const result = await call({ path: 'status', env, openai_fetch: modelFetch });
        expect(result.payload.model.status).toBe('CONNECTED');
        expect(result.payload.model.returned_id).toBe('gpt-6.3-astra');
        expect(result.payload.model.name).toBe('GPT-6.3 Astra');
        expect(result.payload.deriv.status).toBe('CONNECTED');
        expect(result.payload.market_data.status).toBe('CONNECTED');
        expect(result.payload.market_data.symbol_count).toBeGreaterThan(0);
        expect(result.payload.database.status).toBe('CONNECTED');
        expect(result.payload.execution.status).toBe('READY');
    });

    it('requires authentication and a bound database for chat', async () => {
        expect((await call({ path: 'chat', method: 'POST', env, token: '', body: { message: 'hi' } })).status).toBe(401);
        const no_db = await call({ path: 'chat', method: 'POST', env: { ...env, ASTRA_DB: undefined }, body: { message: 'hi' } });
        expect(no_db.status).toBe(503);
        expect(no_db.payload.code).toBe('DB_NOT_CONFIGURED');
    });

    it('runs a real GPT tool loop: save_strategy -> run_backtest on Deriv data -> approved strategy, usage and message saved', async () => {
        const result = await call({ path: 'chat', method: 'POST', env, body: { message: 'Research and test an Over 2 strategy on R_100.' }, openai_fetch: chatFetch });
        expect(result.status).toBe(200);
        expect(result.payload.message.model).toBe('gpt-6.3-astra');
        expect(result.payload.message.content).toMatch(/Verdict: approved_candidate/);
        expect(result.payload.message.tool_trace.map(item => item.name)).toEqual(['save_strategy', 'run_backtest']);
        expect(result.payload.message.tool_trace.every(item => item.ok)).toBe(true);
        expect(result.payload.message.usage).toEqual({ input_tokens: 300, output_tokens: 120, cached_tokens: 0 });
        expect(chatFetch).toHaveBeenCalledTimes(3);
        const first_body = JSON.parse(chatFetch.mock.calls[0][1].body);
        expect(first_body.model).toBe('gpt-6.3-astra');
        expect(first_body.tools.map(tool => tool.name)).toEqual(
            expect.arrayContaining(['get_deriv_symbols', 'get_market_study', 'get_historical_ticks', 'save_strategy', 'run_backtest', 'propose_signal'].filter(name => name !== 'get_historical_ticks'))
        );

        const strategies = await call({ path: 'strategies', env });
        expect(strategies.payload.strategies).toHaveLength(1);
        expect(strategies.payload.strategies[0]).toMatchObject({ status: 'approved', version: '1.0.0', market: 'R_100', contract_type: 'DIGITOVER' });
        expect(strategies.payload.strategies[0].validation_results.verdict).toBe('approved_candidate');

        const backtests = await call({ path: 'backtests', env });
        expect(backtests.payload.backtests).toHaveLength(1);
        expect(backtests.payload.backtests[0]).toMatchObject({ verdict: 'approved_candidate', symbol: 'R_100' });
        expect(backtests.payload.backtests[0].data_source.payout_source).toBe('deriv_proposal');
        expect(backtests.payload.backtests[0].data_source.payout_request.multiplier).toBe(1.9);
        expect(backtests.payload.backtests[0].data_source.contracts_verified).toBe(true);
        expect(backtests.payload.backtests[0].validation.win_rate).toBe(1);
        expect(backtests.payload.backtests[0].validation.trades).toBeGreaterThan(30);

        const conversation = await call({ path: `conversations/${result.payload.conversation_id}`, env });
        expect(conversation.payload.messages.map(item => item.role)).toEqual(['user', 'assistant']);
        expect(conversation.payload.messages[1].model).toBe('gpt-6.3-astra');

        const usage = await call({ path: 'usage', env });
        expect(usage.payload.totals.requests).toBe(3);
        expect(usage.payload.totals.input_tokens).toBe(300);
        expect(usage.payload.totals.estimated_cost_usd).toBeGreaterThan(0);
        const audit = db.db.prepare("SELECT action FROM astra_audit_logs ORDER BY created_at").all().map(row => row.action);
        expect(audit).toEqual(expect.arrayContaining(['ai_chat', 'strategy_created', 'backtest_run']));
    });

    it('isolates every account and never exposes another account’s rows', async () => {
        await call({ path: 'chat', method: 'POST', env, body: { message: 'Research Over 2.' }, openai_fetch: chatFetch });
        const other = await call({ path: 'strategies', env, token: 'token-123', account: 'CR100' });
        expect(other.payload.strategies).toEqual([]);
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

        const trade_list = await call({ path: 'trades', env, account: 'VRTC1' });
        expect(trade_list.payload.trades).toHaveLength(1);
        expect(trade_list.payload.trades[0].profit).toBe(0.9);
        expect(trade_list.payload.summary.realized_pnl).toBe(0.9);
        expect(trade_list.payload.summary.today_realized_pnl).toBe(0.9);
        expect(trade_list.payload.summary.currency).toBe('USD');
    });

    it('independently authorizes a purchase and rejects stale signals, wrong currency and bad markets', async () => {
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
            expires_at: Date.now() + 5000,
            real_authorized: false,
            strategy_id: 'str_1',
            signal_id: 'sig_1',
            execution_mode: 'super',
        };
        const ok = await call({ path: 'trade/authorize', method: 'POST', env, body: valid });
        expect(ok.status).toBe(200);
        expect(ok.payload.authorized).toBe(true);
        expect(ok.payload.checks.map(item => item.code)).toEqual(
            expect.arrayContaining(['DERIV_AUTH', 'ACCOUNT_MATCH', 'CURRENCY', 'ACCOUNT_MODE', 'MARKET', 'CONTRACT', 'STAKE', 'SIGNAL_FRESHNESS', 'BALANCE_AND_EXPOSURE', 'RISK_LIMITS'])
        );

        const stale = await call({ path: 'trade/authorize', method: 'POST', env, body: { ...valid, expires_at: Date.now() - 1 } });
        expect(stale.status).toBe(422);
        expect(stale.payload.code).toBe('STALE_SIGNAL');

        const currency = await call({ path: 'trade/authorize', method: 'POST', env, body: { ...valid, currency: 'KES' } });
        expect(currency.status).toBe(422);
        expect(currency.payload.code).toBe('CURRENCY_MISMATCH');

        const real = await call({ path: 'trade/authorize', method: 'POST', env, account: 'CR100', body: { ...valid, account_id: 'CR100', real_authorized: false } });
        expect(real.status).toBe(422);
        expect(real.payload.code).toBe('REAL_AUTHORIZATION_REQUIRED');

        const closed = await call({ path: 'trade/authorize', method: 'POST', env, body: { ...valid, symbol: 'R_75' } });
        expect(closed.status).toBe(422);
        expect(closed.payload.code).toBe('CONTRACT_UNAVAILABLE');

        const events = db.db.prepare('SELECT kind, detail_json FROM astra_risk_events').all();
        expect(events.length).toBeGreaterThanOrEqual(4);
    });

    it('lists real Deriv symbols and validates trading configuration', async () => {
        const symbols = await call({ path: 'symbols', env });
        expect(symbols.payload.symbols.map(item => item.symbol)).toEqual(expect.arrayContaining(['R_100', 'R_75']));
        const bad = await call({ path: 'trading-config/validate', method: 'POST', env, body: { initial_stake: 5, max_stake: 1 } });
        expect(bad.status).toBe(422);
        expect(bad.payload.valid).toBe(false);
    });
});
