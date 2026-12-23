/**
 * NEXUS AI strategy schema and validation.
 * Shared rules live in one place so the command interpreter, the strategy
 * laboratory, the API and the execution engine agree on a valid strategy.
 */

export const CONTRACT_TYPES = [
    'DIGITOVER',
    'DIGITUNDER',
    'DIGITMATCH',
    'DIGITDIFF',
    'DIGITEVEN',
    'DIGITODD',
    'CALL',
    'PUT',
];

export const ENTRY_CONDITION_KINDS = [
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

export const BARRIER_CONTRACTS = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'];

const SYMBOL_PATTERN = /^[A-Z0-9_]{2,24}$/;
const CONTRACT_TYPE_SET = new Set(CONTRACT_TYPES);
const ENTRY_KIND_SET = new Set(ENTRY_CONDITION_KINDS);

const cleanText = (value, max = 2000) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const finiteNumber = value => {
    if (value === '' || value === null || value === undefined) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};
const clampInt = (value, fallback, min, max) => {
    const number = finiteNumber(value);
    if (number === null) return fallback;
    return Math.min(max, Math.max(min, Math.round(number)));
};

export const defaultEntryCondition = (contract_type, barrier) => {
    const barrier_number = Number(barrier);
    switch (contract_type) {
        case 'DIGITOVER':
            return { kind: 'digit_over', barrier: Number.isInteger(barrier_number) ? barrier_number : 2 };
        case 'DIGITUNDER':
            return { kind: 'digit_under', barrier: Number.isInteger(barrier_number) ? barrier_number : 7 };
        case 'DIGITMATCH':
            return { kind: 'digit_matches', barrier: Number.isInteger(barrier_number) ? barrier_number : 5 };
        case 'DIGITDIFF':
            return { kind: 'digit_differs', barrier: Number.isInteger(barrier_number) ? barrier_number : 5 };
        case 'DIGITEVEN':
            return { kind: 'digit_even' };
        case 'DIGITODD':
            return { kind: 'digit_odd' };
        case 'CALL':
            return { kind: 'rise' };
        case 'PUT':
            return { kind: 'fall' };
        default:
            return { kind: 'every_tick' };
    }
};

/**
 * Validate and normalise an AI or user supplied strategy.
 * The returned strategy always has the full structured format:
 * name, description, market, contract type, entry/exit conditions, barrier,
 * stake configuration, recovery rules, risk limits, version and validation.
 */
export const validateStrategy = (input = {}) => {
    const errors = [];
    const raw = input && typeof input === 'object' ? input : {};
    const name = cleanText(raw.name, 80);
    const description = cleanText(raw.description, 2000);
    const market = cleanText(raw.market || raw.symbol, 24).toUpperCase();
    const contract_type = cleanText(raw.contract_type, 24).toUpperCase();

    if (name.length < 3) errors.push('The strategy name must have at least 3 characters.');
    if (description.length < 20) errors.push('The strategy description must have at least 20 characters.');
    if (!SYMBOL_PATTERN.test(market)) errors.push('The market must be a valid Deriv symbol such as R_100.');
    if (!CONTRACT_TYPE_SET.has(contract_type)) {
        errors.push(`The contract type must be one of: ${CONTRACT_TYPES.join(', ')}.`);
    }

    const raw_barrier = raw.barrier ?? raw.prediction;
    let barrier = null;
    if (BARRIER_CONTRACTS.includes(contract_type)) {
        const number = finiteNumber(raw_barrier);
        if (number === null || !Number.isInteger(number) || number < 0 || number > 9) {
            errors.push(`${contract_type} needs a whole-number barrier or prediction from 0 to 9.`);
        } else {
            barrier = number;
        }
    } else if (raw_barrier !== undefined && raw_barrier !== null && raw_barrier !== '') {
        barrier = raw_barrier;
    }

    const entry_raw = raw.entry_conditions && typeof raw.entry_conditions === 'object' ? raw.entry_conditions : {};
    const entry_kind = cleanText(entry_raw.kind || entry_raw.type, 30).toLowerCase() || defaultEntryCondition(contract_type, barrier).kind;
    if (!ENTRY_KIND_SET.has(entry_kind)) {
        errors.push(`The entry condition kind must be one of: ${ENTRY_CONDITION_KINDS.join(', ')}.`);
    }
    const derived = defaultEntryCondition(contract_type, barrier);
    const entry_condition = { kind: entry_kind };
    if (['digit_over', 'digit_under', 'digit_matches', 'digit_differs'].includes(entry_kind)) {
        const condition_barrier = finiteNumber(entry_raw.barrier ?? barrier ?? derived.barrier);
        if (condition_barrier === null || !Number.isInteger(condition_barrier) || condition_barrier < 0 || condition_barrier > 9) {
            errors.push('This entry condition needs a whole-number barrier from 0 to 9.');
        } else {
            entry_condition.barrier = condition_barrier;
        }
    }

    const stake_input = raw.stake_config && typeof raw.stake_config === 'object' ? raw.stake_config : {};
    const initial_stake = finiteNumber(stake_input.initial_stake ?? raw.initial_stake ?? raw.stake) ?? 1;
    const max_stake = finiteNumber(stake_input.max_stake ?? raw.max_stake) ?? Math.max(initial_stake, initial_stake * 4);
    if (!(initial_stake > 0)) errors.push('The initial stake must be greater than 0.');
    if (!(max_stake > 0)) errors.push('The maximum stake must be greater than 0.');
    if (max_stake < initial_stake) errors.push('The maximum stake cannot be smaller than the initial stake.');

    const recovery_input = raw.recovery_rules && typeof raw.recovery_rules === 'object' ? raw.recovery_rules : {};
    const recovery_enabled = recovery_input.enabled === true || raw.martingale === true;
    const recovery_multiplier = finiteNumber(recovery_input.multiplier) ?? 2;
    const recovery_max_steps = clampInt(recovery_input.max_steps, 0, 0, 5);
    if (recovery_enabled && recovery_max_steps > 0 && recovery_multiplier <= 1) {
        errors.push('A recovery multiplier must be greater than 1 when recovery is enabled.');
    }
    // Optional recovery contract: after a loss the next trade can switch to a
    // different contract (for example recover Under 7 after a losing Over 2).
    const recovery_contract_type = cleanText(recovery_input.contract_type, 24).toUpperCase();
    let recovery_contract = null;
    if (recovery_contract_type) {
        if (!CONTRACT_TYPE_SET.has(recovery_contract_type)) {
            errors.push(`The recovery contract type must be one of: ${CONTRACT_TYPES.join(', ')}.`);
        } else {
            const recovery_barrier_input = recovery_input.barrier ?? recovery_input.prediction ?? recovery_input.entry_conditions?.barrier;
            let recovery_barrier = null;
            if (BARRIER_CONTRACTS.includes(recovery_contract_type)) {
                const number = finiteNumber(recovery_barrier_input);
                if (number === null || !Number.isInteger(number) || number < 0 || number > 9) {
                    errors.push(`${recovery_contract_type} recovery needs a whole-number barrier or prediction from 0 to 9.`);
                } else {
                    recovery_barrier = number;
                }
            }
            const recovery_condition = defaultEntryCondition(recovery_contract_type, recovery_barrier);
            recovery_contract = {
                contract_type: recovery_contract_type,
                barrier: recovery_barrier,
                entry_conditions: recovery_condition,
            };
        }
    }
    const recovery_rules = {
        enabled: recovery_enabled,
        multiplier: recovery_multiplier,
        max_steps: recovery_max_steps,
        ...(recovery_enabled && recovery_contract
            ? {
                  contract_type: recovery_contract.contract_type,
                  barrier: recovery_contract.barrier,
                  entry_conditions: recovery_contract.entry_conditions,
              }
            : {}),
    };

    const risk_input = raw.risk_limits && typeof raw.risk_limits === 'object' ? raw.risk_limits : {};
    const risk_limits = {
        max_consecutive_losses: clampInt(risk_input.max_consecutive_losses ?? raw.max_consecutive_losses, 5, 1, 100),
        max_trades_per_session: clampInt(risk_input.max_trades_per_session ?? raw.max_trades, 20, 1, 500),
        max_open_contracts: clampInt(risk_input.max_open_contracts ?? raw.max_open_contracts, 1, 1, 10),
        take_profit: Math.max(0, finiteNumber(risk_input.take_profit) ?? 0),
        stop_loss: Math.max(0, finiteNumber(risk_input.stop_loss) ?? 0),
        max_daily_loss: Math.max(0, finiteNumber(risk_input.max_daily_loss) ?? 0),
    };

    const exit_input = raw.exit_conditions && typeof raw.exit_conditions === 'object' ? raw.exit_conditions : {};
    const exit_conditions = {
        duration_ticks: clampInt(exit_input.duration_ticks ?? raw.duration_ticks ?? raw.duration, 1, 1, 20),
        duration_unit: 't',
        allow_early_exit: false,
    };

    const version_input = cleanText(raw.version, 20);
    const version = /^[0-9]+\.[0-9]+\.[0-9]+$/.test(version_input) ? version_input : '1.0.0';

    return {
        errors: [...new Set(errors)],
        strategy: {
            strategy_id: cleanText(raw.strategy_id, 80) || null,
            name,
            description,
            market,
            contract_type,
            entry_conditions: entry_condition,
            exit_conditions,
            barrier,
            stake_config: { initial_stake: Math.round(initial_stake * 100) / 100, max_stake: Math.round(max_stake * 100) / 100 },
            recovery_rules,
            risk_limits,
            version,
            validation_results: raw.validation_results ?? null,
            evidence: raw.evidence && typeof raw.evidence === 'object' ? raw.evidence : {},
        },
    };
};

/** Validate a trade/risk configuration supplied to the trading controller. */
export const validateTradingConfig = (input = {}) => {
    const errors = [];
    const raw = input && typeof input === 'object' ? input : {};
    const number_field = (key, label, min, max) => {
        const value = finiteNumber(raw[key]);
        if (value === null) errors.push(`${label} must be a number.`);
        else if (value < min || value > max) errors.push(`${label} must be between ${min} and ${max}.`);
        return value ?? min;
    };
    const config = {
        initial_stake: number_field('initial_stake', 'Initial stake', 0.01, 100000),
        max_stake: number_field('max_stake', 'Maximum stake', 0.01, 100000),
        take_profit: number_field('take_profit', 'Take profit', 0, 1000000),
        stop_loss: number_field('stop_loss', 'Stop loss', 0, 1000000),
        max_consecutive_losses: Math.round(number_field('max_consecutive_losses', 'Maximum consecutive losses', 1, 100)),
        max_trades: Math.round(number_field('max_trades', 'Maximum trades per session', 1, 500)),
        max_open_contracts: Math.round(number_field('max_open_contracts', 'Maximum open contracts', 1, 10)),
        max_daily_loss: number_field('max_daily_loss', 'Maximum daily loss', 0, 1000000),
        execution_mode: ['standard', 'fast', 'super'].includes(String(raw.execution_mode)) ? raw.execution_mode : 'standard',
        allow_recovery: raw.allow_recovery === true,
    };
    if (config.max_stake < config.initial_stake) errors.push('Maximum stake cannot be smaller than the initial stake.');
    return { errors, config };
};

/** Evaluate a strategy entry condition on one tick observation. */
export const entryConditionMatches = (condition, observation) => {
    if (!condition || typeof condition !== 'object' || !observation) return false;
    const digit = observation.digit;
    const barrier = Number(condition.barrier);
    switch (condition.kind) {
        case 'every_tick':
            return true;
        case 'digit_over':
            return Number.isInteger(digit) && digit > barrier;
        case 'digit_under':
            return Number.isInteger(digit) && digit < barrier;
        case 'digit_even':
            return Number.isInteger(digit) && digit % 2 === 0;
        case 'digit_odd':
            return Number.isInteger(digit) && digit % 2 === 1;
        case 'digit_matches':
            return Number.isInteger(digit) && digit === barrier;
        case 'digit_differs':
            return Number.isInteger(digit) && digit !== barrier;
        case 'rise':
            return typeof observation.prev_price === 'number' && observation.price > observation.prev_price;
        case 'fall':
            return typeof observation.prev_price === 'number' && observation.price < observation.prev_price;
        default:
            return false;
    }
};
