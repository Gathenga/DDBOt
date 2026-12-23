/**
 * NEXUS AI historical backtesting engine.
 *
 * It only uses ticks supplied by the caller (which the API fetches from the
 * real Deriv API). Each trade enters on tick i using data available at i and
 * settles on tick i + duration_ticks, so future data never leaks into an entry
 * decision. The first 70% of ticks is the training window and the last 30% is
 * an unseen validation window. Payouts must come from a real Deriv proposal
 * unless a caller explicitly supplies a multiplier.
 */
import { defaultEntryCondition, entryConditionMatches } from './strategy.js';

export const MIN_BACKTEST_TICKS = 200;

export const extractDigitsAndPrices = (ticks, pip_size = 0.01) => {
    const safe_pip = Number(pip_size) > 0 ? Number(pip_size) : 0.01;
    const digits = [];
    const prices = [];
    const epochs = [];
    for (const tick of ticks || []) {
        const quote = Number(tick?.quote ?? tick?.price);
        if (!Number.isFinite(quote)) continue;
        prices.push(quote);
        digits.push(((Math.round(quote / safe_pip) % 10) + 10) % 10);
        const epoch = Number(tick?.epoch ?? tick?.time);
        epochs.push(Number.isFinite(epoch) ? epoch : null);
    }
    return { digits, prices, epochs };
};

export const wilsonInterval = (wins, sample, z = 1.96) => {
    if (!Number.isFinite(wins) || !Number.isFinite(sample) || sample <= 0) return { lower: 0, upper: 0 };
    const p = Math.max(0, Math.min(1, wins / sample));
    const z2 = z * z;
    const denominator = 1 + z2 / sample;
    const centre = (p + z2 / (2 * sample)) / denominator;
    const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * sample)) / sample)) / denominator;
    return { lower: Math.max(0, centre - margin), upper: Math.min(1, centre + margin) };
};

export const baselineWinProbability = (contract_type, barrier) => {
    const b = Number(barrier);
    switch (contract_type) {
        case 'DIGITOVER':
            return Number.isInteger(b) && b >= 0 && b <= 9 ? (9 - b) / 10 : 0;
        case 'DIGITUNDER':
            return Number.isInteger(b) && b >= 0 && b <= 9 ? b / 10 : 0;
        case 'DIGITMATCH':
            return 0.1;
        case 'DIGITDIFF':
            return 0.9;
        case 'DIGITEVEN':
        case 'DIGITODD':
            return 0.5;
        case 'CALL':
        case 'PUT':
            return 0.5;
        default:
            return 0.5;
    }
};

/** Settlement rule for the contract on entry tick i and exit tick j. */
export const contractWins = ({ contract_type, barrier, digits, prices, entry_index, exit_index }) => {
    if (exit_index >= digits.length) return false;
    const entry_digit = digits[entry_index];
    const exit_digit = digits[exit_index];
    switch (contract_type) {
        case 'DIGITOVER':
            return exit_digit > barrier;
        case 'DIGITUNDER':
            return exit_digit < barrier;
        case 'DIGITMATCH':
            return exit_digit === barrier;
        case 'DIGITDIFF':
            return exit_digit !== barrier;
        case 'DIGITEVEN':
            return exit_digit % 2 === 0;
        case 'DIGITODD':
            return exit_digit % 2 === 1;
        case 'CALL':
            return prices[exit_index] > prices[entry_index];
        case 'PUT':
            return prices[exit_index] < prices[entry_index];
        default:
            void entry_digit;
            return false;
    }
};

const round = (value, places = 2) => {
    if (!Number.isFinite(value)) return null;
    const factor = 10 ** places;
    return Math.round((value + Number.EPSILON) * factor) / factor;
};

const windowStats = (segment, state) => {
    const { digits, prices, condition, contract_type, barrier, duration_ticks, stake_config, recovery_rules, payout_multiplier } = state;
    const start = segment.start;
    const end = segment.end;
    const result = { start_index: start, end_index: end, ticks: end - start, trades: 0, wins: 0, losses: 0, win_rate: 0, net_profit: 0, expected_value_per_trade: null, max_drawdown: 0, max_losing_streak: 0, current_losing_streak: 0, condition_matches: 0, recovery_switches: 0, profit_factor: null };
    let equity = 0;
    let peak = 0;
    let gross_profit = 0;
    let gross_loss = 0;
    let stake = stake_config.initial_stake;
    let recovery_step = 0;
    const recovery_switches = recovery_rules.enabled === true && Boolean(recovery_rules.contract_type);
    let active_contract = contract_type;
    let active_barrier = barrier;
    let active_condition = condition;
    const reset_recovery = () => {
        recovery_step = 0;
        stake = stake_config.initial_stake;
        active_contract = contract_type;
        active_barrier = barrier;
        active_condition = condition;
    };
    for (let i = start; i < end; i += 1) {
        if (i + duration_ticks >= digits.length) break;
        const observation = { digit: digits[i], price: prices[i], prev_price: i > start ? prices[i - 1] : undefined };
        if (!entryConditionMatches(active_condition, observation)) continue;
        result.condition_matches += 1;
        const effective_stake = Math.min(stake, stake_config.max_stake);
        const win = contractWins({ contract_type: active_contract, barrier: active_barrier, digits, prices, entry_index: i, exit_index: i + duration_ticks });
        const profit = win ? effective_stake * (payout_multiplier - 1) : -effective_stake;
        result.trades += 1;
        if (win) {
            result.wins += 1;
            gross_profit += profit;
            result.current_losing_streak = 0;
            if (recovery_rules.enabled && recovery_rules.max_steps > 0) {
                reset_recovery();
            }
        } else {
            result.losses += 1;
            gross_loss += Math.abs(profit);
            result.current_losing_streak += 1;
            result.max_losing_streak = Math.max(result.max_losing_streak, result.current_losing_streak);
            if (recovery_rules.enabled && recovery_rules.max_steps > 0 && recovery_step < recovery_rules.max_steps) {
                recovery_step += 1;
                stake = Math.min(stake_config.max_stake, stake_config.initial_stake * recovery_rules.multiplier ** recovery_step);
                if (recovery_switches) {
                    active_contract = recovery_rules.contract_type;
                    active_barrier = recovery_rules.barrier === null || recovery_rules.barrier === undefined ? null : Number(recovery_rules.barrier);
                    const derived = defaultEntryCondition(active_contract, active_barrier);
                    active_condition = recovery_rules.entry_conditions && recovery_rules.entry_conditions.kind ? recovery_rules.entry_conditions : derived;
                    result.recovery_switches += 1;
                }
            } else {
                reset_recovery();
            }
        }
        equity += profit;
        peak = Math.max(peak, equity);
        result.max_drawdown = Math.max(result.max_drawdown, peak - equity);
    }
    result.net_profit = round(equity);
    result.win_rate = result.trades ? result.wins / result.trades : 0;
    result.expected_value_per_trade = result.trades ? round(equity / result.trades, 4) : null;
    result.max_drawdown = round(result.max_drawdown);
    result.profit_factor = gross_loss > 0 ? round(gross_profit / gross_loss, 3) : gross_profit > 0 ? null : 0;
    return result;
};

/**
 * Run a full backtest. Returns train and validation results and a verdict.
 * `strategy` follows the format produced by validateStrategy().
 * `payout_multiplier` is payout / stake from a real Deriv proposal.
 */
export const runBacktest = ({
    ticks,
    strategy,
    pip_size = 0.01,
    payout_multiplier,
    train_share = 0.7,
}) => {
    const { digits, prices } = extractDigitsAndPrices(ticks, pip_size);
    const contract_type = strategy.contract_type;
    const barrier = strategy.barrier === null || strategy.barrier === undefined ? null : Number(strategy.barrier);
    const entry_conditions = strategy.entry_conditions || defaultEntryCondition(contract_type, barrier);
    const duration_ticks = Math.max(1, Math.round(Number(strategy.exit_conditions?.duration_ticks) || 1));
    const stake_config = {
        initial_stake: Number(strategy.stake_config?.initial_stake) || 1,
        max_stake: Number(strategy.stake_config?.max_stake) || Number(strategy.stake_config?.initial_stake) || 1,
    };
    const recovery_rules = {
        enabled: strategy.recovery_rules?.enabled === true,
        multiplier: Number(strategy.recovery_rules?.multiplier) || 2,
        max_steps: Math.max(0, Math.round(Number(strategy.recovery_rules?.max_steps) || 0)),
        contract_type: strategy.recovery_rules?.contract_type || null,
        barrier: strategy.recovery_rules?.barrier === undefined ? null : strategy.recovery_rules?.barrier,
        entry_conditions: strategy.recovery_rules?.entry_conditions || null,
    };
    const baseline_probability = baselineWinProbability(contract_type, barrier);
    const stake = stake_config.initial_stake;
    let multiplier = Number(payout_multiplier);

    const base = {
        sample_size: digits.length,
        pip_size: Number(pip_size) || 0.01,
        symbol: strategy.market,
        contract_type,
        barrier,
        entry_conditions,
        duration_ticks,
        stake_config,
        recovery_rules,
        baseline_win_probability: baseline_probability,
        payout_multiplier: Number.isFinite(multiplier) && multiplier > 1 ? round(multiplier, 4) : null,
        breakeven_probability: Number.isFinite(multiplier) && multiplier > 1 ? round(1 / multiplier, 4) : null,
        baseline_ev_per_trade: Number.isFinite(multiplier) && multiplier > 1 ? round(baseline_probability * stake * (multiplier - 1) - (1 - baseline_probability) * stake, 4) : null,
    };

    if (!Number.isFinite(multiplier) || multiplier <= 1) {
        return {
            ...base,
            train: null,
            validation: null,
            verdict: 'not_tested',
            verdict_reason: 'A real payout multiplier from a Deriv proposal is required. No profitability claim can be made without it.',
        };
    }
    if (digits.length < MIN_BACKTEST_TICKS) {
        return {
            ...base,
            train: null,
            validation: null,
            verdict: 'insufficient_data',
            verdict_reason: `Only ${digits.length} real ticks were available. At least ${MIN_BACKTEST_TICKS} are needed for a train and unseen validation split.`,
        };
    }

    const split = Math.max(1, Math.min(digits.length - 1, Math.floor(digits.length * train_share)));
    const state = { digits, prices, condition: entry_conditions, contract_type, barrier, duration_ticks, stake_config, recovery_rules, payout_multiplier: multiplier };
    const train = windowStats({ start: 0, end: split }, state);
    const validation = windowStats({ start: split, end: digits.length }, state);
    const breakeven = 1 / multiplier;
    const interval = wilsonInterval(validation.wins, validation.trades);
    const min_validation_trades = 30;
    const edge_vs_baseline = validation.win_rate - baseline_probability;

    let verdict = 'rejected';
    let verdict_reason = '';
    if (validation.trades < min_validation_trades) {
        verdict = 'insufficient_data';
        verdict_reason = `Only ${validation.trades} validation trades were possible. At least ${min_validation_trades} are needed to judge the strategy.`;
    } else if (validation.net_profit <= 0 || validation.win_rate <= breakeven) {
        verdict_reason = `The validation window lost ${Math.abs(validation.net_profit ?? 0).toFixed(2)} at a ${(validation.win_rate * 100).toFixed(1)}% win rate. Break-even needs more than ${(breakeven * 100).toFixed(1)}%.`;
    } else if (interval.lower <= breakeven) {
        verdict_reason = `The win rate was positive but the 95% lower bound (${(interval.lower * 100).toFixed(1)}%) is not above the break-even rate (${(breakeven * 100).toFixed(1)}%). The result could be random variation.`;
    } else if (edge_vs_baseline <= 0.02) {
        verdict_reason = `The validation win rate (${(validation.win_rate * 100).toFixed(1)}%) does not clearly beat the random baseline (${(baseline_probability * 100).toFixed(1)}%).`;
    } else {
        verdict = 'approved_candidate';
        verdict_reason = `Validation was profitable with a ${(validation.win_rate * 100).toFixed(1)}% win rate over ${validation.trades} trades; its 95% lower bound (${(interval.lower * 100).toFixed(1)}%) is above break-even (${(breakeven * 100).toFixed(1)}%). This is historical evidence only, not a guarantee.`;
    }

    return {
        ...base,
        train,
        validation: {
            ...validation,
            win_rate_ci_lower: round(interval.lower, 4),
            win_rate_ci_upper: round(interval.upper, 4),
            edge_vs_baseline: round(edge_vs_baseline, 4),
            profit_factor: validation.profit_factor === null ? null : validation.profit_factor,
        },
        verdict,
        verdict_reason,
    };
};

/** Compact statistics over real ticks for the NEXUS market study. */
export const marketStudy = ({ ticks, pip_size = 0.01, contract_type, barrier }) => {
    const { digits, prices, epochs } = extractDigitsAndPrices(ticks, pip_size);
    const n = digits.length;
    const counts = new Array(10).fill(0);
    for (const digit of digits) counts[digit] += 1;
    const last_100 = digits.slice(-100);
    const last_100_counts = new Array(10).fill(0);
    for (const digit of last_100) last_100_counts[digit] += 1;
    let current_streak_digit = null;
    let current_streak = 0;
    let max_same_digit_run = 0;
    for (const digit of digits) {
        if (digit === current_streak_digit) current_streak += 1;
        else {
            current_streak_digit = digit;
            current_streak = 1;
        }
        max_same_digit_run = Math.max(max_same_digit_run, current_streak);
    }
    const even = digits.filter(d => d % 2 === 0).length;
    const summary = {
        sample_size: n,
        pip_size: Number(pip_size) || 0.01,
        first_epoch: epochs.find(value => value !== null) ?? null,
        last_epoch: [...epochs].reverse().find(value => value !== null) ?? null,
        digit_counts_all: counts,
        digit_frequency_all: counts.map(c => (n ? round(c / n, 4) : 0)),
        digit_counts_last_100: last_100_counts,
        digit_frequency_last_100: last_100_counts.map(c => (last_100.length ? round(c / last_100.length, 4) : 0)),
        even_fraction: n ? round(even / n, 4) : 0,
        largest_same_digit_run: max_same_digit_run,
        recent_digits: digits.slice(-30),
        recent_prices: prices.slice(-30),
        baseline_note: 'On a fair 10-digit market each digit has a 10% frequency. Historical frequency does not prove the next tick will follow it.',
    };
    if (contract_type) {
        const baseline = baselineWinProbability(contract_type, Number(barrier));
        const condition = { kind: defaultEntryCondition(contract_type, barrier).kind, barrier: Number(barrier) };
        let matches = 0;
        let wins = 0;
        for (let i = 0; i < n - 1; i += 1) {
            const observation = { digit: digits[i], price: prices[i], prev_price: i > 0 ? prices[i - 1] : undefined };
            if (!entryConditionMatches(condition, observation)) continue;
            matches += 1;
            const win = contractWins({ contract_type, barrier: Number(barrier), digits, prices, entry_index: i, exit_index: i + 1 });
            if (win) wins += 1;
        }
        summary.contract_study = {
            contract_type,
            barrier: Number(barrier),
            entry_condition: condition,
            entries: matches,
            wins,
            empirical_win_rate: matches ? round(wins / matches, 4) : null,
            random_baseline_win_probability: round(baseline, 4),
            caveat: 'This is historical frequency. Use the backtester with an unseen validation window and a real payout before treating it as evidence.',
        };
    }
    return summary;
};
