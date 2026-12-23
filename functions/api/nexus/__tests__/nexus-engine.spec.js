/** @jest-environment node */
import { baselineWinProbability, extractDigitsAndPrices, marketStudy, MIN_BACKTEST_TICKS, runBacktest } from '../backtest.js';
import { derivRequest, pickDerivAccount, verifyDerivToken } from '../deriv.js';
import {
    analyseTicks,
    describeContractStudy,
    ENGINE_INFO,
    findStrongestContract,
    generateStrategy,
    interpretCommand,
    parseContractPhrase,
    parseMarket,
    rankAnalyses,
    SUPPORTED_COMMANDS,
    validateContract,
} from '../nexus-engine.js';
import { defaultEntryCondition, entryConditionMatches, validateStrategy, validateTradingConfig } from '../strategy.js';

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

describe('NEXUS AI engine identity and command interpretation', () => {
    it('declares no external AI provider and lists supported commands', () => {
        expect(ENGINE_INFO).toMatchObject({ provider: 'NEXUS AI', provider_id: 'nexus-inbuilt', external_ai: false });
        expect(SUPPORTED_COMMANDS.length).toBeGreaterThanOrEqual(8);
    });

    it('parses markets and contract phrases from natural language', () => {
        expect(parseMarket('Analyse Volatility 75 and find the strongest Over strategy')).toMatchObject({ symbol: 'R_75' });
        expect(parseMarket('Compare Volatility 100 (1s) and Jump 25')).toMatchObject({ symbol: '1HZ100V' });
        expect(parseMarket('jump 100')).toMatchObject({ symbol: 'JD100' });
        expect(parseContractPhrase('Over 2')).toEqual({ contract_type: 'DIGITOVER', barrier: 2 });
        expect(parseContractPhrase('under 7')).toEqual({ contract_type: 'DIGITUNDER', barrier: 7 });
        expect(parseContractPhrase('Even')).toEqual({ contract_type: 'DIGITEVEN', barrier: null });
        expect(parseContractPhrase('Matches 5')).toEqual({ contract_type: 'DIGITMATCH', barrier: 5 });
        expect(parseContractPhrase('rise')).toEqual({ contract_type: 'CALL', barrier: null });
    });

    it('interprets each supported example into a structured task', () => {
        const analyse = interpretCommand('Analyse Volatility 75 and find the strongest Over strategy.');
        expect(analyse).toMatchObject({ supported: true, intent: 'analyse_markets' });
        expect(analyse.task).toMatchObject({ action: 'analyse_markets', market: 'R_75', contract: { contract_type: 'DIGITOVER', barrier: null, open_barrier: true } });

        const best = interpretCommand('Find the best market for Under 7.');
        expect(best).toMatchObject({ supported: true, intent: 'analyse_markets' });
        expect(best.task).toMatchObject({ contract: { contract_type: 'DIGITUNDER', barrier: 7 } });

        const backtest = interpretCommand('Backtest an Even strategy using 10,000 ticks.');
        expect(backtest).toMatchObject({ supported: true, intent: 'backtest' });
        expect(backtest.task).toMatchObject({ market: 'R_100', contract: { contract_type: 'DIGITEVEN', barrier: null }, tick_count: 10000 });

        const compare = interpretCommand('Compare all available synthetic markets and rank the strongest opportunities.');
        expect(compare).toMatchObject({ supported: true, intent: 'analyse_markets' });
        expect(compare.task).toMatchObject({ compare: true, contract: null });

        const create = interpretCommand('Create a strategy that trades Over 2 and recovers with Under 7 after a loss.');
        expect(create).toMatchObject({ supported: true, intent: 'create_strategy' });
        expect(create.task.contract).toEqual({ contract_type: 'DIGITOVER', barrier: 2 });
        expect(create.task.recovery).toMatchObject({ contract_type: 'DIGITUNDER', barrier: 7, enabled: true });

        const start = interpretCommand('Start autonomous demo trading with a maximum stake of $1 and a session loss limit of $10.');
        expect(start).toMatchObject({ supported: true, intent: 'start_session', requires_confirmation: true });
        expect(start.task).toMatchObject({ action: 'start_session', account_mode: 'demo', max_stake: 1, stop_loss: 10 });

        const real = interpretCommand('Start real trading with a stake of 5.');
        expect(real).toMatchObject({ supported: true, intent: 'start_session', requires_confirmation: true });
        expect(real.task.account_mode).toBe('real');
        expect(real.explanation).toMatch(/cannot start real-money trading from a sentence/i);

        expect(interpretCommand('Stop trading immediately.')).toMatchObject({ supported: true, intent: 'stop_session', task: { action: 'stop' } });
        expect(interpretCommand('Pause the current session.')).toMatchObject({ supported: true, intent: 'pause_session' });
        expect(interpretCommand('Resume the session.')).toMatchObject({ supported: true, intent: 'resume_session' });
        expect(interpretCommand("Show me today's performance.")).toMatchObject({ supported: true, intent: 'performance' });
        expect(interpretCommand('Explain why you selected this strategy.')).toMatchObject({ supported: true, intent: 'explain_selection' });
    });

    it('never invents an AI answer for unsupported or incomplete instructions', () => {
        const general = interpretCommand('Write me a poem about the moon.');
        expect(general.supported).toBe(false);
        expect(general.intent).toBe('unsupported');
        expect(general.explanation).toMatch(/not a general chatbot/i);

        const missing = interpretCommand('Backtest a strategy using 10,000 ticks.');
        expect(missing.supported).toBe(false);
        expect(missing.missing.join(' ')).toMatch(/contract/i);

        const create_missing = interpretCommand('Create a strategy with recovery.');
        expect(create_missing.supported).toBe(false);
        expect(create_missing.missing.join(' ')).toMatch(/contract/i);

        expect(interpretCommand('').supported).toBe(false);
    });
});

describe('NEXUS market intelligence statistics', () => {
    it('computes digit distribution, uniformity, change detection and volatility from real ticks', () => {
        const analysis = analyseTicks({ ticks: makeTicks(biased_digits), pip_size: 0.01 });
        expect(analysis.sample_size).toBe(600);
        expect(analysis.digit_counts.reduce((sum, count) => sum + count, 0)).toBe(600);
        expect(analysis.digit_frequency[7]).toBeCloseTo(0.3, 4);
        expect(analysis.digit_frequency[8]).toBeCloseTo(0.3, 4);
        expect(analysis.digit_frequency[9]).toBeCloseTo(0.3, 4);
        expect(analysis.uniformity.deviates_from_uniform).toBe(true);
        expect(analysis.uniformity.note).toMatch(/not a prediction/i);
        expect(analysis.change_detection.recent_window).toBe(200);
        expect(analysis.volatility.mean_abs_change).toBeGreaterThan(0);
        expect(analysis.baseline_note).toMatch(/does not prove/);
        expect(analysis.contract_study).toBeNull();
    });

    it('compares a contract with its random baseline, payout and expected value honestly', () => {
        const study = analyseTicks({
            ticks: makeTicks(biased_digits),
            pip_size: 0.01,
            contract_type: 'DIGITOVER',
            barrier: 2,
            payout_multiplier: 1.9,
        });
        expect(study.contract_study.entries).toBeGreaterThan(400);
        expect(study.contract_study.empirical_win_probability).toBeGreaterThan(0.8);
        expect(study.contract_study.random_baseline_win_probability).toBeCloseTo(0.7, 4);
        expect(study.contract_study.breakeven_probability).toBeCloseTo(0.5263, 4);
        expect(study.contract_study.expected_value_per_trade).toBeGreaterThan(0);
        expect(study.contract_study.evidence).toBe('supported');
        expect(study.contract_study.caveat).toMatch(/not predictions/i);
        expect(describeContractStudy(study.contract_study)).toMatch(/historical evidence only, not a guarantee/i);
    });

    it('marks a fair market as no edge with no positive expected value at a 1.9 payout', () => {
        let seed = 2463534242;
        const fair_digits = Array.from({ length: 2000 }, () => {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            return Math.floor((seed / 4294967296) * 10);
        });
        const study = analyseTicks({ ticks: makeTicks(fair_digits), pip_size: 0.01, contract_type: 'DIGITEVEN', barrier: null, payout_multiplier: 1.9 });
        expect(study.contract_study.empirical_win_probability).toBeGreaterThan(0.42);
        expect(study.contract_study.empirical_win_probability).toBeLessThan(0.58);
        expect(study.contract_study.expected_value_per_trade).toBeLessThan(0);
        expect(study.contract_study.evidence).toBe('no_edge');
        expect(study.risk.level).toBe('high');
    });

    it('requires a real payout before making any profitability statement', () => {
        const study = analyseTicks({ ticks: makeTicks(biased_digits), pip_size: 0.01, contract_type: 'DIGITOVER', barrier: 2, payout_multiplier: null });
        expect(study.contract_study.evidence).toBe('payout_unavailable');
        expect(study.contract_study.expected_value_per_trade).toBeNull();
        expect(study.risk.level).toBe('unknown');
    });

    it('screens the strongest contract and ranks only supported candidates', () => {
        const ticks = makeTicks(biased_digits);
        const strongest = findStrongestContract({ ticks, pip_size: 0.01, supported: ['DIGITOVER', 'DIGITEVEN', 'DIGITMATCH'] });
        expect(strongest.contract.contract_type).toBe('DIGITOVER');
        expect(strongest.edge_vs_baseline).toBeGreaterThan(0);

        const good = { symbol: 'R_100', analysis: analyseTicks({ ticks, pip_size: 0.01, contract_type: 'DIGITOVER', barrier: 2, payout_multiplier: 1.9 }) };
        const fair = makeTicks(Array.from({ length: 1000 }, (_, index) => index % 10));
        const bad = { symbol: 'R_75', analysis: analyseTicks({ ticks: fair, pip_size: 0.01, contract_type: 'DIGITEVEN', barrier: null, payout_multiplier: 1.9 }) };
        const ranked = rankAnalyses([bad, good]);
        expect(ranked.ranked[0].symbol).toBe('R_100');
        expect(ranked.has_justified_opportunity).toBe(true);
        expect(rankAnalyses([bad]).has_justified_opportunity).toBe(false);
    });

    it('validates contract and strategy input', () => {
        expect(validateContract({ contract_type: 'DIGITOVER', barrier: 2 })).toBe(true);
        expect(validateContract({ contract_type: 'DIGITOVER', barrier: 12 })).toBe(false);
        expect(validateContract({ contract_type: 'DIGITEVEN', barrier: null })).toBe(true);
        expect(validateContract(null)).toBe(false);
    });
});

describe('NEXUS strategy generator and validation', () => {
    it('generates a complete editable strategy with optional recovery contract', () => {
        const strategy = generateStrategy({
            market: 'R_100',
            contract: { contract_type: 'DIGITOVER', barrier: 2 },
            recovery: { contract_type: 'DIGITUNDER', barrier: 7 },
        });
        const checked = validateStrategy(strategy);
        expect(checked.errors).toEqual([]);
        expect(checked.strategy.entry_conditions).toEqual({ kind: 'digit_over', barrier: 2 });
        expect(checked.strategy.recovery_rules).toMatchObject({ enabled: true, contract_type: 'DIGITUNDER', barrier: 7, max_steps: 3 });
        expect(checked.strategy.evidence.generated_by).toBe('nexus-statistical-v1');
        expect(checked.strategy.evidence.warning).toMatch(/not a promise of profit/i);
    });

    it('validates strategy fields, barriers and recovery contracts', () => {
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
        expect(checked.strategy.risk_limits.max_consecutive_losses).toBe(5);
        expect(validateStrategy({}).errors.length).toBeGreaterThan(3);
        const bad_recovery = validateStrategy({
            name: 'Bad recovery',
            description: 'This strategy description is long enough.',
            market: 'R_100',
            contract_type: 'DIGITOVER',
            barrier: 2,
            recovery_rules: { enabled: true, multiplier: 2, max_steps: 2, contract_type: 'DIGITUNDER', barrier: 20 },
        });
        expect(bad_recovery.errors.join(' ')).toMatch(/recovery needs a whole-number barrier/);
    });

    it('evaluates every entry condition kind against the tick observation only', () => {
        expect(entryConditionMatches(defaultEntryCondition('DIGITOVER', 2), { digit: 3, price: 1 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('DIGITOVER', 2), { digit: 2, price: 1 })).toBe(false);
        expect(entryConditionMatches(defaultEntryCondition('DIGITUNDER', 7), { digit: 6, price: 1 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('DIGITMATCH', 5), { digit: 5, price: 1 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('DIGITDIFF', 5), { digit: 4, price: 1 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('CALL', null), { digit: 1, price: 101, prev_price: 100 })).toBe(true);
        expect(entryConditionMatches(defaultEntryCondition('DIGITEVEN', null), { digit: 4, price: 1 })).toBe(true);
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

describe('NEXUS backtesting engine', () => {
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
        expect(result.validation.net_profit).toBeLessThan(0);
        expect(result.verdict).toBe('rejected');
        expect(result.verdict_reason).toMatch(/break-even/i);
        expect(result.validation.trades).toBeGreaterThan(30);
    });

    it('separates train and unseen validation windows and prevents future-data leakage', () => {
        const result = runBacktest({ ticks: makeTicks(biased_digits), strategy: over_strategy, pip_size: 0.01, payout_multiplier: 1.9 });
        expect(result.sample_size).toBe(600);
        expect(result.train.ticks + result.validation.ticks).toBe(600);
        expect(result.train.end_index).toBe(result.validation.start_index);
        expect(result.validation.win_rate).toBeCloseTo(8 / 9, 4);
        expect(result.validation.trades).toBeGreaterThan(30);
        expect(result.validation.net_profit).toBeGreaterThan(0);
        expect(result.verdict).toBe('approved_candidate');
        expect(result.validation.expected_value_per_trade).not.toBeNull();
        expect(result.validation.start_index).toBe(Math.floor(600 * 0.7));
    });

    it('switches to the recovery contract after a loss and returns to the primary contract', () => {
        // Every 4th tick is 9 (over 2 loses when the next digit is low).
        const digits = Array.from({ length: 600 }, (_, index) => [2, 2, 2, 9, 2, 2, 2, 9][index % 8]);
        const strategy = validateStrategy({
            name: 'Over two recover under seven',
            description: 'Trades Over 2 and recovers with Under 7 after a loss.',
            market: 'R_100',
            contract_type: 'DIGITOVER',
            barrier: 2,
            entry_conditions: { kind: 'every_tick' },
            stake_config: { initial_stake: 1, max_stake: 5 },
            recovery_rules: { enabled: true, multiplier: 2, max_steps: 2, contract_type: 'DIGITUNDER', barrier: 7 },
        }).strategy;
        const result = runBacktest({ ticks: makeTicks(digits), strategy, pip_size: 0.01, payout_multiplier: 1.9 });
        expect(result.train.recovery_switches + result.validation.recovery_switches).toBeGreaterThan(0);
        expect(Math.abs(result.validation.net_profit)).toBeLessThanOrEqual(result.validation.trades * 5);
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
        expect(Math.abs(result.validation.net_profit)).toBeLessThanOrEqual(result.validation.trades * 3);
    });

    it('computes baseline probabilities and caveats market frequency study', () => {
        expect(baselineWinProbability('DIGITOVER', 2)).toBeCloseTo(0.7);
        expect(baselineWinProbability('DIGITUNDER', 7)).toBeCloseTo(0.7);
        expect(baselineWinProbability('DIGITMATCH', 5)).toBe(0.1);
        expect(baselineWinProbability('DIGITEVEN', null)).toBe(0.5);
        const study = marketStudy({ ticks: makeTicks(biased_digits), pip_size: 0.01, contract_type: 'DIGITOVER', barrier: 2 });
        expect(study.sample_size).toBe(600);
        expect(study.digit_frequency_all[9]).toBeCloseTo(0.3);
        expect(study.contract_study.empirical_win_rate).toBeGreaterThan(0.8);
        expect(study.contract_study.caveat).toMatch(/historical frequency/i);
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
        expect(socket_factory.mock.calls[0][0]).toBe('wss://api.derivws.com/trading/v1/options/ws/public');
        expect(symbols.active_symbols[0].symbol).toBe('R_100');

        const error_socket = jest.fn(() => makeSocket(request => ({ req_id: request.req_id, error: { code: 'InvalidSymbol', message: 'Symbol is not valid.' } })));
        await expect(derivRequest({ ticks_history: 'BAD' }, { socket_factory: error_socket })).rejects.toMatchObject({ code: 'InvalidSymbol' });

        const timed_out = jest.fn(() => ({ readyState: 1, addEventListener() {}, send() {}, close() {} }));
        await expect(derivRequest({ ticks_history: 'R_100' }, { socket_factory: timed_out, timeout_ms: 20 })).rejects.toMatchObject({ code: 'DERIV_TIMEOUT' });
    });

    it('verifies the Deriv OAuth token through the REST accounts endpoint', async () => {
        const fetchImpl = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ data: [{ account_id: 'VRTC1', currency: 'USD', balance: 1000, account_type: 'demo' }] }) });
        const result = await verifyDerivToken('token-123', fetchImpl);
        expect(result.ok).toBe(true);
        expect(fetchImpl.mock.calls[0][0]).toBe('https://api.derivws.com/trading/v1/options/accounts');
        fetchImpl.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
        expect(await verifyDerivToken('bad', fetchImpl)).toMatchObject({ ok: false, status: 401 });
        expect(pickDerivAccount([{ account_id: 'CR1', currency: 'USD' }, { account_id: 'VRTC1', currency: 'USD', account_type: 'demo' }], '')).toMatchObject({ account_id: 'VRTC1' });
    });
});
