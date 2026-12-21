/** @jest-environment node */
import { baselineWinProbability, extractDigitsAndPrices, marketStudy, MIN_BACKTEST_TICKS,runBacktest } from '../backtest.js';
import { derivRequest, pickDerivAccount, verifyDerivToken } from '../deriv.js';
import { checkOpenAIModel, createResponse, estimateCostUsd, extractFunctionCalls, extractOutputText, OpenAIError } from '../openai.js';
import { defaultEntryCondition,entryConditionMatches, validateStrategy, validateTradingConfig } from '../strategy.js';

const makeTicks = (digits, start_epoch = 1700000000, pip = 0.01) =>
    digits.map((digit, index) => ({ epoch: start_epoch + index, quote: Math.round((100 + digit * pip) * 100) / 100 }));

const biased_digits = Array.from({ length: 600 }, (_, index) => [7, 8, 9, 7, 8, 9, 7, 8, 9, 2][index % 10]);

const over_strategy = validateStrategy({
    name: 'Over 2 momentum test',
    description: 'Enters DIGITOVER 2 only when the previous tick digit is above 2.',
    market: 'R_100',
    contract_type: 'DIGITOVER',
    barrier: 2,
    entry_conditions: { kind: 'digit_over', barrier: 2 },
    exit_conditions: { duration_ticks: 1 },
    stake_config: { initial_stake: 1, max_stake: 5 },
    recovery_rules: { enabled: false },
    risk_limits: { max_consecutive_losses: 5, max_trades_per_session: 50, max_open_contracts: 1 },
}).strategy;

describe('ASTRA strategy validation', () => {
    it('accepts a complete strategy and derives default entry conditions', () => {
        const checked = validateStrategy({
            name: 'Even study',
            description: 'Trades Even on Volatility 100 after validation.',
            market: 'R_100',
            contract_type: 'DIGITEVEN',
            stake_config: { initial_stake: 1, max_stake: 4 },
        });
        expect(checked.errors).toEqual([]);
        expect(checked.strategy.entry_conditions).toEqual({ kind: 'digit_even' });
        expect(checked.strategy.exit_conditions.duration_ticks).toBe(1);
        expect(checked.strategy.version).toBe('1.0.0');
        expect(checked.strategy.risk_limits.max_consecutive_losses).toBe(5);
    });

    it('rejects missing fields, unsupported contract types and bad barriers', () => {
        expect(validateStrategy({}).errors.length).toBeGreaterThan(3);
        const bad = validateStrategy({
            name: 'Bad contract',
            description: 'This strategy description is long enough.',
            market: 'bad symbol!',
            contract_type: 'NOT_A_CONTRACT',
        });
        expect(bad.errors.join(' ')).toMatch(/valid Deriv symbol/);
        expect(bad.errors.join(' ')).toMatch(/contract type/);
        const barrier = validateStrategy({
            name: 'Bad barrier',
            description: 'This strategy description is long enough.',
            market: 'R_100',
            contract_type: 'DIGITOVER',
            barrier: 12,
        });
        expect(barrier.errors.join(' ')).toMatch(/barrier or prediction from 0 to 9/);
        expect(validateStrategy({ name: 'Over', description: 'Long enough description here', market: 'R_100', contract_type: 'DIGITOVER' }).errors.join(' ')).toMatch(/barrier/);
    });

    it('evaluates every entry condition kind against the tick observation only', () => {
        expect(entryConditionMatches(defaultEntryCondition('DIGITOVER', 2), { digit: 3, price: 1 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('DIGITOVER', 2), { digit: 2, price: 1 })).toBe(false);
        expect(entryConditionMatches(defaultEntryCondition('DIGITUNDER', 7), { digit: 6, price: 1 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('DIGITMATCH', 5), { digit: 5, price: 1 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('DIGITDIFF', 5), { digit: 4, price: 1 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('CALL', null), { digit: 1, price: 101, prev_price: 100 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('PUT', null), { digit: 1, price: 100, prev_price: 100 })).toBe(false);
        expect(entryConditionMatches(defaultEntryCondition('DIGITEVEN', null), { digit: 4, price: 1 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('DIGITODD', null), { digit: 4, price: 1 })).toBe(false);
    });

    it('validates trading configuration bounds and mode names', () => {
        const ok = validateTradingConfig({
            initial_stake: 1,
            max_stake: 10,
            take_profit: 20,
            stop_loss: 20,
            max_consecutive_losses: 5,
            max_trades: 20,
            max_open_contracts: 3,
            max_daily_loss: 50,
            execution_mode: 'super',
        });
        expect(ok.errors).toEqual([]);
        expect(ok.config.execution_mode).toBe('super');
        const bad = validateTradingConfig({ initial_stake: 10, max_stake: 5, max_open_contracts: 99, execution_mode: 'warp' });
        expect(bad.errors.length).toBeGreaterThan(0);
        expect(bad.config.execution_mode).toBe('standard');
    });
});

describe('ASTRA backtesting engine', () => {
    beforeEach(() => {
        jest.spyOn(Math, 'random').mockReturnValue(0.42);
    });
    afterEach(() => jest.restoreAllMocks());

    it('extracts last digits from real pip size without floating point drift', () => {
        const { digits, prices } = extractDigitsAndPrices(
            [
                { epoch: 1, quote: 1234.56 },
                { epoch: 2, quote: 1234.5 },
                { epoch: 3, quote: 1234.07 },
            ],
            0.01
        );
        expect(digits).toEqual([6, 0, 7]);
        expect(prices).toEqual([1234.56, 1234.5, 1234.07]);
    });

    it('refuses to label a strategy without a real payout or enough ticks', () => {
        const no_payout = runBacktest({ ticks: makeTicks(biased_digits), strategy: over_strategy, pip_size: 0.01 });
        expect(no_payout.verdict).toBe('not_tested');
        expect(no_payout.verdict_reason).toMatch(/payout multiplier/);
        const few = runBacktest({ ticks: makeTicks(biased_digits.slice(0, MIN_BACKTEST_TICKS - 1)), strategy: over_strategy, pip_size: 0.01, payout_multiplier: 1.9 });
        expect(few.verdict).toBe('insufficient_data');
        expect(few.verdict_reason).toMatch(/At least 200/);
    });

    it('rejects a fair even/odd strategy because the real payout breaks even above 50%', () => {
        const even_digits = Array.from({ length: 600 }, (_, index) => (index % 10 < 5 ? 8 : 3));
        const even = validateStrategy({
            name: 'Even baseline',
            description: 'Buys DIGITEVEN on every tick to test the baseline.',
            market: 'R_100',
            contract_type: 'DIGITEVEN',
            entry_conditions: { kind: 'every_tick' },
            stake_config: { initial_stake: 1, max_stake: 1 },
        }).strategy;
        const result = runBacktest({ ticks: makeTicks(even_digits), strategy: even, pip_size: 0.01, payout_multiplier: 1.9 });
        expect(result.validation.win_rate).toBeGreaterThan(0.45);
        expect(result.validation.win_rate).toBeLessThan(0.55);
        expect(result.validation.net_profit).toBeLessThan(0);
        expect(result.verdict).toBe('rejected');
        expect(result.verdict_reason).toMatch(/Break-even|break-even/);
        expect(result.validation.trades).toBeGreaterThan(30);
    });

    it('separates train and unseen validation windows and prevents future-data leakage', () => {
        const result = runBacktest({ ticks: makeTicks(biased_digits), strategy: over_strategy, pip_size: 0.01, payout_multiplier: 1.9 });
        expect(result.sample_size).toBe(600);
        expect(result.train.ticks + result.validation.ticks).toBe(600);
        expect(result.train.end_index).toBe(result.validation.start_index);
        // Entry condition digit_over 2 is evaluated on the entry tick. Digits
        // 7, 8 and 9 trigger it; the next digit wins 8 times out of 9 and the
        // digit 2 after 9 loses once, so the win rate is 8/9.
        expect(result.validation.win_rate).toBeCloseTo(8 / 9, 4);
        expect(result.validation.trades).toBeGreaterThan(30);
        expect(result.validation.net_profit).toBeGreaterThan(0);
        expect(result.verdict).toBe('approved_candidate');
        expect(result.train.max_drawdown).toBeGreaterThanOrEqual(0);
        expect(result.validation.max_losing_streak).toBeGreaterThanOrEqual(1);
        expect(result.validation.expected_value_per_trade).not.toBeNull();
        // Ticks before validation never enter the validation result.
        expect(result.validation.start_index).toBe(Math.floor(600 * 0.7));
    });

    it('caps recovery stakes at max_stake and reports drawdown and losing streak', () => {
        const losing_digits = Array.from({ length: 600 }, (_, index) => (index % 10 === 0 ? 9 : 2));
        const strategy = validateStrategy({
            name: 'Losing over two',
            description: 'DIGITOVER 2 with recovery to show capped losses and drawdown.',
            market: 'R_100',
            contract_type: 'DIGITOVER',
            barrier: 2,
            entry_conditions: { kind: 'every_tick' },
            stake_config: { initial_stake: 1, max_stake: 3 },
            recovery_rules: { enabled: true, multiplier: 2, max_steps: 3 },
        }).strategy;
        const result = runBacktest({ ticks: makeTicks(losing_digits), strategy, pip_size: 0.01, payout_multiplier: 1.9 });
        expect(result.verdict).toBe('rejected');
        expect(result.validation.net_profit).toBeLessThan(0);
        expect(result.validation.max_drawdown).toBeGreaterThan(0);
        expect(result.validation.max_losing_streak).toBeGreaterThan(3);
        // Maximum loss per trade can never exceed the max_stake of 3.
        expect(Math.abs(result.validation.net_profit)).toBeLessThanOrEqual(result.validation.trades * 3);
    });

    it('computes baseline probabilities and caveats market frequency study', () => {
        expect(baselineWinProbability('DIGITOVER', 2)).toBeCloseTo(0.7);
        expect(baselineWinProbability('DIGITUNDER', 7)).toBeCloseTo(0.7);
        expect(baselineWinProbability('DIGITMATCH', 5)).toBe(0.1);
        expect(baselineWinProbability('DIGITDIFF', 5)).toBe(0.9);
        expect(baselineWinProbability('DIGITEVEN', null)).toBe(0.5);
        const study = marketStudy({ ticks: makeTicks(biased_digits), pip_size: 0.01, contract_type: 'DIGITOVER', barrier: 2 });
        expect(study.sample_size).toBe(600);
        expect(study.digit_frequency_all[9]).toBeCloseTo(0.3);
        expect(study.contract_study.entries).toBeGreaterThan(400);
        expect(study.contract_study.empirical_win_rate).toBeGreaterThan(0.8);
        expect(study.baseline_note).toMatch(/does not prove/);
        expect(study.contract_study.caveat).toMatch(/historical frequency/i);
    });

    it('is deterministic when Math.random is unavailable or fixed', () => {
        const first = runBacktest({ ticks: makeTicks(biased_digits), strategy: over_strategy, pip_size: 0.01, payout_multiplier: 1.9 });
        const second = runBacktest({ ticks: makeTicks(biased_digits), strategy: over_strategy, pip_size: 0.01, payout_multiplier: 1.9 });
        expect(second.validation).toEqual(first.validation);
        expect(second.verdict).toBe(first.verdict);
    });
});

describe('OpenAI Responses API helpers', () => {
    const model_response = payload => ({ ok: true, status: 200, json: async () => payload, headers: { get: () => null } });
    const error_response = (status, body) => ({ ok: false, status, json: async () => body, headers: { get: () => null } });

    it('shows AUTHENTICATION_REQUIRED when OPENAI_API_KEY is missing and never fakes CONNECTED', async () => {
        const result = await checkOpenAIModel({ OPENAI_MODEL: 'gpt-6.3-astra' }, { fetchImpl: jest.fn() });
        expect(result.status).toBe('AUTHENTICATION_REQUIRED');
        expect(result.configured_model_id).toBe('gpt-6.3-astra');
        expect(result.returned_model_id).toBeNull();
        expect(result.error).toMatch(/OPENAI_API_KEY/);
    });

    it('verifies the configured model id and surfaces the real model-unavailable error', async () => {
        const ok = await checkOpenAIModel(
            { OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'gpt-6.3-astra' },
            { fetchImpl: jest.fn().mockResolvedValue(model_response({ id: 'gpt-6.3-astra', owned_by: 'openai' })) }
        );
        expect(ok.status).toBe('CONNECTED');
        expect(ok.returned_model_id).toBe('gpt-6.3-astra');
        expect(ok.model_name).toBe('GPT-6.3 Astra');

        const missing = await checkOpenAIModel(
            { OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'gpt-6.3-astra' },
            { fetchImpl: jest.fn().mockResolvedValue(error_response(404, { error: { message: 'The model gpt-6.3-astra does not exist or you do not have access to it.', code: 'model_not_found' } })) }
        );
        expect(missing.status).toBe('MODEL_UNAVAILABLE');
        expect(missing.http_status).toBe(404);
        expect(missing.error).toMatch(/does not exist or you do not have access/);
        expect(missing.returned_model_id).toBeNull();
    });

    it('never silently substitutes a different returned model and exposes API errors', async () => {
        const fetchImpl = jest.fn().mockResolvedValue(model_response({ id: 'gpt-6.2-sol', model: 'gpt-6.2-sol' }));
        await expect(createResponse({ OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'gpt-6.3-astra' }, { input: 'hi' }, { fetchImpl })).rejects.toMatchObject({
            code: 'MODEL_MISMATCH',
        });
        const unauth = jest.fn().mockResolvedValue(error_response(401, { error: { message: 'Incorrect API key provided.', code: 'invalid_api_key' } }));
        await expect(createResponse({ OPENAI_API_KEY: 'sk-bad', OPENAI_MODEL: 'gpt-6.3-astra' }, { input: 'hi' }, { fetchImpl: unauth })).rejects.toMatchObject({
            code: 'AUTHENTICATION_REQUIRED',
            status: 401,
            message: 'Incorrect API key provided.',
        });
        await expect(createResponse({}, { input: 'hi' }, { fetchImpl: jest.fn() })).rejects.toBeInstanceOf(OpenAIError);
    });

    it('extracts structured text, function calls and usage cost correctly', async () => {
        const fetchImpl = jest.fn().mockResolvedValue(
            model_response({
                id: 'resp_1',
                model: 'gpt-6.3-astra',
                output: [
                    { type: 'function_call', name: 'get_market_study', arguments: '{"symbol":"R_100"}', call_id: 'call_1' },
                    { type: 'message', content: [{ type: 'output_text', text: 'Final text' }] },
                ],
                usage: { input_tokens: 1000, output_tokens: 500, input_tokens_details: { cached_tokens: 200 } },
            })
        );
        const result = await createResponse({ OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'gpt-6.3-astra' }, { input: 'hi', tools: [] }, { fetchImpl });
        expect(result.returned_model).toBe('gpt-6.3-astra');
        expect(result.response_id).toBe('resp_1');
        expect(extractFunctionCalls(result.data)).toEqual([{ name: 'get_market_study', arguments: '{"symbol":"R_100"}', call_id: 'call_1' }]);
        expect(extractOutputText(result.data)).toBe('Final text');
        // 800 uncached input * $8/M + 200 cached * $0.40/M + 500 output * $40/M = 0.0064 + 0.00008 + 0.02
        expect(estimateCostUsd({ input_tokens: 1000, output_tokens: 500, cached_tokens: 200 })).toBeCloseTo(0.02648, 6);
        expect(result.usage).toEqual({ input_tokens: 1000, output_tokens: 500, cached_tokens: 200 });
        expect(result.cost_usd).toBeCloseTo(0.02648, 6);
    });
});

describe('Deriv server helpers', () => {
    it('speaks the official WebSocket API, correlates req_id and reports API errors', async () => {
        const makeSocket = responder => {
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
                        const reply = responder(request);
                        (listeners.message || []).forEach(fn => fn({ data: JSON.stringify(reply) }));
                        (listeners.close || []).forEach(fn => fn({}));
                    }, 0);
                },
                close() {},
            };
        };
        const socket_factory = jest.fn(() => makeSocket(request => ({ req_id: request.req_id, active_symbols: [{ symbol: 'R_100', display_name: 'Volatility 100 Index', pip: 0.01, exchange_is_open: 1 }] })));
        const symbols = await derivRequest({ active_symbols: 'brief' }, { socket_factory, force: true });
        expect(socket_factory.mock.calls[0][0]).toContain('wss://api.derivws.com/trading/v1/options/ws/public?app_id=1089');
        expect(symbols.active_symbols[0].symbol).toBe('R_100');

        const error_socket = jest.fn(() => makeSocket(request => ({ req_id: request.req_id, error: { code: 'InvalidSymbol', message: 'Symbol is not valid.' } })));
        await expect(derivRequest({ ticks_history: 'BAD' }, { socket_factory: error_socket })).rejects.toMatchObject({
            code: 'InvalidSymbol',
            message: 'Symbol is not valid.',
        });

        const timed_out = jest.fn(() => ({ readyState: 1, addEventListener() {}, send() {}, close() {} }));
        await expect(derivRequest({ ticks_history: 'R_100' }, { socket_factory: timed_out, timeout_ms: 20 })).rejects.toMatchObject({ code: 'DERIV_TIMEOUT' });
    });

    it('verifies the Deriv OAuth token through the REST accounts endpoint', async () => {
        const fetchImpl = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [{ account_id: 'VRTC1', currency: 'USD', balance: 1000, account_type: 'demo' }] }) });
        const result = await verifyDerivToken('token-123', fetchImpl);
        expect(result.ok).toBe(true);
        expect(fetchImpl.mock.calls[0][0]).toBe('https://api.derivws.com/trading/v1/options/accounts');
        expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer token-123');
        fetchImpl.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
        expect(await verifyDerivToken('bad', fetchImpl)).toMatchObject({ ok: false, status: 401 });
        expect(pickDerivAccount([{ account_id: 'CR1', currency: 'USD' }, { account_id: 'VRTC1', currency: 'USD', account_type: 'demo' }], '')).toMatchObject({ account_id: 'VRTC1' });
    });
});

void makeTicks;
